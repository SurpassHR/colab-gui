package deploy

import (
	"context"
	"encoding/json"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/terminal"
)

type persistedDeployment struct {
	Deployment
	Logs string `json:"logs,omitempty"`
}

type persistedDeployState struct {
	Deployments []persistedDeployment `json:"deployments"`
}

func (m *Manager) SetStateFile(path string) {
	m.mu.Lock()
	m.stateFile = path
	m.mu.Unlock()
}

func (m *Manager) persist() {
	m.persistMu.Lock()
	defer m.persistMu.Unlock()

	m.mu.Lock()
	file := m.stateFile
	deps := make([]*deployment, 0, len(m.deployments))
	for _, d := range m.deployments {
		deps = append(deps, d)
	}
	m.mu.Unlock()
	if file == "" {
		return
	}

	list := make([]persistedDeployment, 0, len(deps))
	for _, d := range deps {
		d.mu.Lock()
		snap := d.snapshotLocked()
		logs := d.logs.Bytes()
		d.mu.Unlock()
		list = append(list, persistedDeployment{Deployment: snap, Logs: string(logs)})
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].UpdatedAt < list[j].UpdatedAt
	})
	data, err := json.MarshalIndent(persistedDeployState{Deployments: list}, "", "  ")
	if err != nil {
		return
	}
	_ = config.WriteFilePrivate(file, data)
}

func (m *Manager) LoadState() {
	m.mu.Lock()
	file := m.stateFile
	m.mu.Unlock()
	if file == "" {
		return
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return
	}
	var state persistedDeployState
	if err := json.Unmarshal(data, &state); err != nil {
		return
	}
	for _, saved := range state.Deployments {
		if saved.DeployID == "" || saved.AccountID == "" || saved.SessionName == "" || saved.TemplateID == "" {
			continue
		}
		if m.tpls == nil {
			continue
		}
		tpl, err := m.tpls.Get(saved.TemplateID)
		if err != nil {
			continue
		}
		if tpl.Lifecycle.RunMode == "" {
			tpl.Lifecycle.RunMode = "service"
		}
		if tpl.Lifecycle.Workdir == "" {
			tpl.Lifecycle.Workdir = "/content"
		}
		resolved, err := resolveParams(tpl, saved.Params)
		if err != nil {
			continue
		}
		mountPath := strings.TrimSpace(tpl.Runtime.MountPath)
		if mountPath == "" {
			mountPath = defaultMountPath
		}
		mountPath = strings.TrimRight(mountPath, "/")
		vars := renderVars{
			mountPath:    mountPath,
			driveRoot:    mountPath + "/MyDrive",
			sessionName:  saved.SessionName,
			accountID:    saved.AccountID,
			templateID:   tpl.ID,
			publicParams: resolved.publicStrings,
			secretKeys:   resolved.secretKeys,
		}

		phase, status := saved.Phase, saved.Status
		if !isTerminalStatus(status) {
			phase, status = "stopped", "stopped"
		} else if phase == "saving_snapshot" {
			phase = status
		}
		updatedAt := time.Now().UTC()
		if parsed, err := time.Parse(time.RFC3339, saved.UpdatedAt); err == nil {
			updatedAt = parsed
		}
		dctx, cancel := context.WithCancel(context.Background())
		d := &deployment{
			deployID:            saved.DeployID,
			accountID:           saved.AccountID,
			sessionName:         saved.SessionName,
			tpl:                 tpl,
			vars:                vars,
			phase:               phase,
			status:              status,
			errMsg:              saved.Error,
			warnings:            append([]string(nil), saved.Warnings...),
			portErrors:          append([]PortError(nil), saved.PortErrors...),
			snapshotUsed:        saved.SnapshotUsed,
			snapshotFingerprint: saved.SnapshotFingerprint,
			snapshotPath:        saved.SnapshotPath,
			mountJobID:          saved.MountJobID,
			publicParams:        resolved.publicParams,
			updatedAt:           updatedAt,
			restored:            true,
			runExited:           true,
			redactor:            newSecretRedactor(nil),
			logs:                terminal.NewRingBuffer(terminal.DefaultRingBufferSize),
			subs:                make(map[chan []byte]struct{}),
			ctx:                 dctx,
			cancel:              cancel,
			done:                make(chan struct{}),
		}
		close(d.done)
		if saved.Logs != "" {
			d.logs.Write([]byte(saved.Logs))
		}
		d.appendLine("[deploy] restored deployment record after app restart; snapshot can still be updated while the session is active")
		m.mu.Lock()
		if _, exists := m.deployments[d.deployID]; !exists {
			m.deployments[d.deployID] = d
		}
		m.mu.Unlock()
	}
}
