package telemetry

import "testing"

func TestParseVMProbeWithGPUAndListeningPorts(t *testing.T) {
	raw := `===CPU===
cpu  1000 0 500 2500 0 0 0 0
===MEM===
MemTotal:       83886080 kB
MemAvailable:   58720256 kB
===DISK===
/dev/sda1 179000000000 51754356736 127245643264 29% /content
===GPU===
NVIDIA A100-SXM4-40GB, 72, 26840, 40960
===PORTS===
State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0      128    0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=10,fd=3))
LISTEN 0      128    0.0.0.0:7860       0.0.0.0:*    users:(("python3",pid=42,fd=5))
LISTEN 0      128    127.0.0.1:6006     0.0.0.0:*    users:(("tensorboard",pid=55,fd=4))
LISTEN 0      128    0.0.0.0:8080       0.0.0.0:*    users:(("jupyter-server",pid=9,fd=3))
`
	snap, det := ParseVMProbe(raw)
	if !snap.GPUAvailable || snap.GPUName != "NVIDIA A100-SXM4-40GB" || snap.GPUUtilPercent != 72 || snap.GPUMemUsedMB != 26840 {
		t.Fatalf("unexpected GPU metrics: %+v", snap)
	}
	if snap.CPUPercent != 37 {
		t.Fatalf("expected CPU 37%%, got %d%%", snap.CPUPercent)
	}
	if len(det) != 2 || det[0].Port != 7860 || det[1].Port != 6006 {
		t.Fatalf("expected filtered ports [7860, 6006], got %+v", det)
	}
}

func TestParseVMProbeCPURuntimeGracefulGPUFallback(t *testing.T) {
	raw := `===CPU===
cpu  200 0 100 700 0 0 0 0
===MEM===
MemTotal:       13316915 kB
MemAvailable:   8388608 kB
===GPU===
===PORTS===
`
	snap, _ := ParseVMProbe(raw)
	if snap.GPUAvailable || snap.GPUName != "" {
		t.Fatalf("expected no GPU on CPU runtime: %+v", snap)
	}
	if snap.CPUPercent != 30 {
		t.Fatalf("expected CPU 30%%, got %d%%", snap.CPUPercent)
	}
}
