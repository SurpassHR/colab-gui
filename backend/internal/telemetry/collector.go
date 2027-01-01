package telemetry

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

type Snapshot struct {
	CPUPercent           int                  `json:"cpuPercent"`
	MemUsedGB            float64              `json:"memUsedGB"`
	MemTotalGB           float64              `json:"memTotalGB"`
	GPUAvailable         bool                 `json:"gpuAvailable"`
	GPUName              string               `json:"gpuName"`
	GPUCount             int                  `json:"gpuCount"`
	CUDAVersion          string               `json:"cudaVersion"`
	GPUUtilPercent       int                  `json:"gpuUtilPercent"`
	GPUMemUsedMB         int                  `json:"gpuMemUsedMB"`
	GPUMemTotalMB        int                  `json:"gpuMemTotalMB"`
	TPUAvailable         bool                 `json:"tpuAvailable"`
	TPUName              string               `json:"tpuName"`
	Hostname             string               `json:"hostname"`
	PythonVersion        string               `json:"pythonVersion"`
	DiskUsedGB           float64              `json:"diskUsedGB"`
	DiskTotalGB          float64              `json:"diskTotalGB"`
	ColabTxKBps          float64              `json:"colabTxKBps"`
	ColabRxKBps          float64              `json:"colabRxKBps"`
	ColabOnline          bool                 `json:"colabOnline"`
	ColabLatencyMs       int64                `json:"colabLatencyMs"`
	ProxyActive          bool                 `json:"proxyActive"`
	RequestedAccelerator string               `json:"requestedAccelerator,omitempty"`
	AcceleratorMatch     bool                 `json:"acceleratorMatch"`
	DetectedPorts        []ports.DetectedPort `json:"detectedPorts"`
	NetRxBytes           uint64               `json:"-"`
	NetTxBytes           uint64               `json:"-"`
}

const vmProbeScript = `
echo "===CPU==="
head -n1 /proc/stat
echo "===MEM==="
cat /proc/meminfo | grep -E '^(MemTotal|MemAvailable):'
echo "===DISK==="
df -B1 /content | tail -n1
echo "===GPU==="
command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits || true
echo "===PORTS==="
ss -tlnp 2>/dev/null || true
echo "===NET==="
cat /proc/net/dev 2>/dev/null || true
echo "===INFO==="
echo "HOSTNAME=$(hostname 2>/dev/null)"
echo "PYTHON=$(python3 --version 2>&1 | head -n1)"
echo "CUDA=$(nvidia-smi 2>/dev/null | sed -n 's/.*CUDA Version: *\([^ ]*\).*/\1/p' | head -n1)"
echo "GPU_COUNT=$(nvidia-smi --list-gpus 2>/dev/null | wc -l | tr -d ' ')"
echo "TPU_NAME=${TPU_ACCELERATOR_TYPE:-${COLAB_TPU_ADDR:-}}"
`

const vmLatencyProbeScript = `
echo "===LATENCY==="
if command -v curl >/dev/null 2>&1; then
  curl -sS -o /dev/null --max-time 5 -w '%{http_code} %{time_total}\n' https://colab.research.google.com 2>/dev/null || echo "000 0"
else
  echo "000 0"
fi
`

var (
	reSSPort = regexp.MustCompile(`(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]|\*|\[::1\]):(\d+)`)
	reProc   = regexp.MustCompile(`users:\(\("([^"]+)"`)
)

func ParseVMProbe(output string) (Snapshot, []ports.DetectedPort) {
	snap := Snapshot{}
	detected := make([]ports.DetectedPort, 0)
	seenPorts := map[int]bool{}

	sections := map[string]string{}
	cur := ""
	for _, line := range strings.Split(output, "\n") {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "===") && strings.HasSuffix(trim, "===") {
			cur = strings.Trim(trim, "=")
			continue
		}
		if cur != "" {
			sections[cur] += line + "\n"
		}
	}

	// CPU
	if cpuLine := strings.TrimSpace(sections["CPU"]); cpuLine != "" {
		fields := strings.Fields(cpuLine)
		if len(fields) >= 5 {
			var total, idle uint64
			for i := 1; i < len(fields); i++ {
				v, _ := strconv.ParseUint(fields[i], 10, 64)
				total += v
				if i == 4 || i == 5 {
					idle += v
				}
			}
			if total > 0 {
				snap.CPUPercent = int(((total - idle) * 100) / total)
			}
		}
	}

	// Memory
	var memTotalKB, memAvailKB float64
	for _, line := range strings.Split(sections["MEM"], "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		v, _ := strconv.ParseFloat(fields[1], 64)
		if strings.HasPrefix(fields[0], "MemTotal") {
			memTotalKB = v
		} else if strings.HasPrefix(fields[0], "MemAvailable") {
			memAvailKB = v
		}
	}
	if memTotalKB > 0 {
		snap.MemTotalGB = round1(memTotalKB / (1024 * 1024))
		snap.MemUsedGB = round1((memTotalKB - memAvailKB) / (1024 * 1024))
	}

	// Disk
	if diskLine := strings.TrimSpace(sections["DISK"]); diskLine != "" {
		fields := strings.Fields(diskLine)
		if len(fields) >= 4 {
			totalB, _ := strconv.ParseFloat(fields[1], 64)
			usedB, _ := strconv.ParseFloat(fields[2], 64)
			snap.DiskTotalGB = round1(totalB / (1024 * 1024 * 1024))
			snap.DiskUsedGB = round1(usedB / (1024 * 1024 * 1024))
		}
	}

	// GPU
	for _, line := range strings.Split(sections["GPU"], "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) >= 4 {
			if !snap.GPUAvailable {
				snap.GPUAvailable = true
				snap.GPUName = strings.TrimSpace(parts[0])
				util, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
				used, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
				total, _ := strconv.Atoi(strings.TrimSpace(parts[3]))
				snap.GPUUtilPercent = util
				snap.GPUMemUsedMB = used
				snap.GPUMemTotalMB = total
			}
			snap.GPUCount++
		}
	}

	// Extra host/runtime info
	for _, line := range strings.Split(sections["INFO"], "\n") {
		line = strings.TrimSpace(line)
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch k {
		case "HOSTNAME":
			snap.Hostname = v
		case "PYTHON":
			snap.PythonVersion = strings.TrimPrefix(v, "Python ")
		case "CUDA":
			snap.CUDAVersion = v
		case "GPU_COUNT":
			if n, err := strconv.Atoi(v); err == nil && n > snap.GPUCount {
				snap.GPUCount = n
			}
		case "TPU_NAME":
			if v != "" {
				snap.TPUAvailable = true
				snap.TPUName = v
			}
		}
	}

	// Ports (filter SSH & Colab/Jupyter internal defaults)
	reserved := map[int]bool{22: true, 8080: true, 9000: true, 3453: true}
	for _, line := range strings.Split(sections["PORTS"], "\n") {
		if !strings.Contains(line, "LISTEN") {
			continue
		}
		pm := reSSPort.FindStringSubmatch(line)
		if len(pm) < 2 {
			continue
		}
		portNum, err := strconv.Atoi(pm[1])
		if err != nil || portNum <= 0 || reserved[portNum] || seenPorts[portNum] {
			continue
		}
		proc := "unknown"
		if m := reProc.FindStringSubmatch(line); len(m) >= 2 {
			proc = m[1]
		}
		if strings.Contains(strings.ToLower(proc), "sshd") || strings.Contains(strings.ToLower(proc), "jupyter") {
			continue
		}
		seenPorts[portNum] = true
		detected = append(detected, ports.DetectedPort{
			Port:     portNum,
			Process:  proc,
			Protocol: "tcp",
			Source:   "ss -tlnp",
		})
	}
	// Network counters (sum all non-loopback interfaces in the Colab VM)
	for _, line := range strings.Split(sections["NET"], "\n") {
		idx := strings.Index(line, ":")
		if idx < 0 {
			continue
		}
		iface := strings.TrimSpace(line[:idx])
		if iface == "" || iface == "lo" {
			continue
		}
		fields := strings.Fields(line[idx+1:])
		if len(fields) < 16 {
			continue
		}
		rx, errRx := strconv.ParseUint(fields[0], 10, 64)
		tx, errTx := strconv.ParseUint(fields[8], 10, 64)
		if errRx == nil && errTx == nil {
			snap.NetRxBytes += rx
			snap.NetTxBytes += tx
		}
	}

	// Latency probe from inside the Colab VM
	if latLine := strings.TrimSpace(sections["LATENCY"]); latLine != "" {
		fields := strings.Fields(latLine)
		if len(fields) >= 2 && fields[0] != "000" {
			if secs, err := strconv.ParseFloat(fields[1], 64); err == nil {
				if secs > 0 {
					snap.ColabOnline = true
					snap.ColabLatencyMs = int64(secs * 1000)
				}
			}
		}
	}

	snap.DetectedPorts = detected
	return snap, detected
}

func normSpec(s string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(s) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func MatchesAccelerator(want string, snap Snapshot) bool {
	want = strings.ToUpper(strings.TrimSpace(want))
	if want == "" {
		return true
	}
	if want == "CPU" {
		return !snap.GPUAvailable && !snap.TPUAvailable
	}
	if want == "V5E1" || want == "V6E1" {
		if !snap.TPUAvailable {
			return false
		}
		have := normSpec(snap.TPUName)
		if want == "V5E1" {
			return strings.Contains(have, "V5")
		}
		return strings.Contains(have, "V6")
	}
	have := normSpec(snap.GPUName)
	if want == "G4" {
		return strings.Contains(have, "G4") || strings.Contains(have, "RTXPRO6000") || strings.Contains(have, "BLACKWELL")
	}
	return strings.Contains(have, normSpec(want))
}

func round1(v float64) float64 {
	return float64(int(v*10+0.5)) / 10
}

type sessionNetState struct {
	lastSent  uint64
	lastRecv  uint64
	lastAt    time.Time
	lastProbe time.Time
	online    bool
	latencyMs int64
}

type Collector struct {
	store    *config.Store
	runner   *colab.Runner
	bus      *sshbus.Bus
	portsMgr *ports.Manager
	mu       sync.Mutex
	states   map[string]*sessionNetState
}

func NewCollector(store *config.Store, runner *colab.Runner, bus *sshbus.Bus, portsMgr *ports.Manager) *Collector {
	return &Collector{
		store:    store,
		runner:   runner,
		bus:      bus,
		portsMgr: portsMgr,
		states:   make(map[string]*sessionNetState),
	}
}

func (c *Collector) sessionState(key string) *sessionNetState {
	st, ok := c.states[key]
	if !ok {
		st = &sessionNetState{}
		c.states[key] = st
	}
	return st
}

func (c *Collector) Snapshot(ctx context.Context, accountID, sessionName string) Snapshot {
	snap := Snapshot{}
	hasLocalSession := true
	if c.runner != nil && accountID != "" && sessionName != "" {
		if _, err := c.runner.ReadSessionState(accountID, sessionName); err != nil {
			hasLocalSession = false
		}
	}
	key := accountID + "\x00" + sessionName
	settings, _ := c.store.LoadSettings()
	proxyActive := config.HasActiveProxy(nil, settings.ProxyURL)

	needProbe := false
	cachedOnline := false
	var cachedLatency int64
	if accountID != "" && sessionName != "" {
		c.mu.Lock()
		st := c.sessionState(key)
		needProbe = st.lastProbe.IsZero() || time.Since(st.lastProbe) >= 10*time.Second
		cachedOnline, cachedLatency = st.online, st.latencyMs
		c.mu.Unlock()
	}

	if hasLocalSession && accountID != "" && sessionName != "" && c.bus != nil {
		pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		client, err := c.bus.GetClient(pctx, accountID, sessionName)
		if err == nil {
			if sess, err := client.NewSession(); err == nil {
				script := vmProbeScript
				if needProbe {
					script += vmLatencyProbeScript
				}
				out, err := sess.CombinedOutput(script)
				_ = sess.Close()
				if err == nil {
					parsed, det := ParseVMProbe(string(out))
					snap = parsed
					if st, err := c.runner.ReadSessionState(accountID, sessionName); err == nil {
						requested := strings.ToUpper(strings.TrimSpace(st.Accelerator))
						if requested == "" || requested == "NONE" {
							requested = "CPU"
						}
						snap.RequestedAccelerator = requested
						snap.AcceleratorMatch = MatchesAccelerator(requested, snap)
					} else {
						snap.AcceleratorMatch = true
					}
					if c.portsMgr != nil {
						c.portsMgr.UpdateDetected(accountID, sessionName, det)
					}
					now := time.Now()
					c.mu.Lock()
					st := c.sessionState(key)
					if !st.lastAt.IsZero() {
						dt := now.Sub(st.lastAt).Seconds()
						if dt > 0.2 {
							if parsed.NetTxBytes >= st.lastSent {
								snap.ColabTxKBps = float64(parsed.NetTxBytes-st.lastSent) / 1024.0 / dt
							}
							if parsed.NetRxBytes >= st.lastRecv {
								snap.ColabRxKBps = float64(parsed.NetRxBytes-st.lastRecv) / 1024.0 / dt
							}
						}
					}
					snap.ColabTxKBps = round1(snap.ColabTxKBps)
					snap.ColabRxKBps = round1(snap.ColabRxKBps)
					st.lastSent, st.lastRecv, st.lastAt = parsed.NetTxBytes, parsed.NetRxBytes, now
					if needProbe {
						st.lastProbe = now
						st.online = parsed.ColabOnline
						st.latencyMs = parsed.ColabLatencyMs
					} else {
						snap.ColabOnline = cachedOnline
						snap.ColabLatencyMs = cachedLatency
					}
					c.mu.Unlock()
				}
			}
		}
		cancel()
	}
	if !needProbe {
		snap.ColabOnline = cachedOnline
		snap.ColabLatencyMs = cachedLatency
	}
	snap.ProxyActive = proxyActive
	if snap.DetectedPorts == nil {
		snap.DetectedPorts = []ports.DetectedPort{}
	}
	return snap
}
