package telemetry

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	gnet "github.com/shirou/gopsutil/v4/net"
	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

type Snapshot struct {
	CPUPercent     int                  `json:"cpuPercent"`
	MemUsedGB      float64              `json:"memUsedGB"`
	MemTotalGB     float64              `json:"memTotalGB"`
	GPUAvailable   bool                 `json:"gpuAvailable"`
	GPUName        string               `json:"gpuName"`
	GPUUtilPercent int                  `json:"gpuUtilPercent"`
	GPUMemUsedMB   int                  `json:"gpuMemUsedMB"`
	GPUMemTotalMB  int                  `json:"gpuMemTotalMB"`
	DiskUsedGB     float64              `json:"diskUsedGB"`
	DiskTotalGB    float64              `json:"diskTotalGB"`
	LocalTxKBps    float64              `json:"localTxKBps"`
	LocalRxKBps    float64              `json:"localRxKBps"`
	ColabOnline    bool                 `json:"colabOnline"`
	ColabLatencyMs int64                `json:"colabLatencyMs"`
	ProxyActive    bool                 `json:"proxyActive"`
	DetectedPorts  []ports.DetectedPort `json:"detectedPorts"`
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
			snap.GPUAvailable = true
			snap.GPUName = strings.TrimSpace(parts[0])
			util, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
			used, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
			total, _ := strconv.Atoi(strings.TrimSpace(parts[3]))
			snap.GPUUtilPercent = util
			snap.GPUMemUsedMB = used
			snap.GPUMemTotalMB = total
			break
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
	snap.DetectedPorts = detected
	return snap, detected
}

func round1(v float64) float64 {
	return float64(int(v*10+0.5)) / 10
}

type Collector struct {
	store     *config.Store
	runner    *colab.Runner
	bus       *sshbus.Bus
	portsMgr  *ports.Manager
	mu        sync.Mutex
	lastSent  uint64
	lastRecv  uint64
	lastAt    time.Time
	lastProbe time.Time
	online    bool
	latencyMs int64
}

func NewCollector(store *config.Store, runner *colab.Runner, bus *sshbus.Bus, portsMgr *ports.Manager) *Collector {
	return &Collector{store: store, runner: runner, bus: bus, portsMgr: portsMgr}
}

func (c *Collector) SampleLocalNet(ctx context.Context) (txKBps, rxKBps float64, online bool, latencyMs int64, proxyActive bool) {
	settings, _ := c.store.LoadSettings()
	proxyActive = config.HasActiveProxy(nil, settings.ProxyURL)

	c.mu.Lock()
	now := time.Now()
	if counters, err := gnet.IOCounters(false); err == nil && len(counters) > 0 {
		sent, recv := counters[0].BytesSent, counters[0].BytesRecv
		if !c.lastAt.IsZero() {
			dt := now.Sub(c.lastAt).Seconds()
			if dt > 0.2 {
				if sent >= c.lastSent {
					txKBps = float64(sent-c.lastSent) / 1024.0 / dt
				}
				if recv >= c.lastRecv {
					rxKBps = float64(recv-c.lastRecv) / 1024.0 / dt
				}
			}
		}
		c.lastSent, c.lastRecv, c.lastAt = sent, recv, now
	}
	needProbe := c.lastProbe.IsZero() || now.Sub(c.lastProbe) >= 10*time.Second
	online, latencyMs = c.online, c.latencyMs
	c.mu.Unlock()

	if needProbe {
		client := config.BuildHTTPClient(settings.ProxyURL, 5*time.Second)
		start := time.Now()
		req, _ := http.NewRequestWithContext(ctx, http.MethodHead, "https://colab.research.google.com", nil)
		resp, err := client.Do(req)
		rtt := time.Since(start).Milliseconds()
		if err == nil {
			_ = resp.Body.Close()
			online = true
			latencyMs = rtt
		} else {
			online = false
		}
		c.mu.Lock()
		c.lastProbe = now
		c.online = online
		c.latencyMs = latencyMs
		c.mu.Unlock()
	}
	return round1(txKBps), round1(rxKBps), online, latencyMs, proxyActive
}

func (c *Collector) Snapshot(ctx context.Context, accountID, sessionName string) Snapshot {
	snap := Snapshot{}
	hasLocalSession := true
	if c.runner != nil && accountID != "" && sessionName != "" {
		if _, err := c.runner.ReadSessionState(accountID, sessionName); err != nil {
			hasLocalSession = false
		}
	}
	if hasLocalSession && accountID != "" && sessionName != "" && c.bus != nil {
		pctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		client, err := c.bus.GetClient(pctx, accountID, sessionName)
		if err == nil {
			if sess, err := client.NewSession(); err == nil {
				out, err := sess.CombinedOutput(vmProbeScript)
				_ = sess.Close()
				if err == nil {
					parsed, det := ParseVMProbe(string(out))
					snap = parsed
					if c.portsMgr != nil {
						c.portsMgr.UpdateDetected(accountID, sessionName, det)
					}
				}
			}
		}
		cancel()
	}
	tx, rx, online, rtt, proxy := c.SampleLocalNet(ctx)
	snap.LocalTxKBps = tx
	snap.LocalRxKBps = rx
	snap.ColabOnline = online
	snap.ColabLatencyMs = rtt
	snap.ProxyActive = proxy
	if snap.DetectedPorts == nil {
		snap.DetectedPorts = []ports.DetectedPort{}
	}
	return snap
}
