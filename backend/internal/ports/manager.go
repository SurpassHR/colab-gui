package ports

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

var ErrPortInUse = errors.New("requested local port is already in use")

type DetectedPort struct {
	Port     int    `json:"port"`
	Process  string `json:"process"`
	Protocol string `json:"protocol"`
	Source   string `json:"source"`
}

type ForwardRule struct {
	ID          string `json:"id"`
	AccountID   string `json:"accountId"`
	SessionName string `json:"sessionName"`
	RemotePort  int    `json:"remotePort"`
	LocalPort   int    `json:"localPort"`
	BindAddress string `json:"bindAddress"`
	Label       string `json:"label"`
	Status      string `json:"status"`
}

type ForwardReq struct {
	RemotePort    int    `json:"remotePort"`
	LocalPort     int    `json:"localPort"`
	BindAddress   string `json:"bindAddress"`
	Label         string `json:"label"`
	ReuseExisting bool   `json:"reuseExisting,omitempty"`
}

type SessionPorts struct {
	Forwards []ForwardRule  `json:"forwards"`
	Detected []DetectedPort `json:"detected"`
}

type activeForward struct {
	rule     ForwardRule
	listener net.Listener
	cancel   context.CancelFunc
}

type Manager struct {
	bus      *sshbus.Bus
	store    *config.Store
	publish  func(eventType string, data any)
	mu       sync.Mutex
	forwards map[string]*activeForward
	detected map[string][]DetectedPort
}

func NewManager(bus *sshbus.Bus, store *config.Store, publish func(string, any)) *Manager {
	if publish == nil {
		publish = func(string, any) {}
	}
	return &Manager{
		bus:      bus,
		store:    store,
		publish:  publish,
		forwards: make(map[string]*activeForward),
		detected: make(map[string][]DetectedPort),
	}
}

func sessionKey(accountID, sessionName string) string {
	return accountID + "::" + sessionName
}

func (m *Manager) List(accountID, sessionName string) SessionPorts {
	m.mu.Lock()
	defer m.mu.Unlock()
	rules := make([]ForwardRule, 0)
	for _, f := range m.forwards {
		if accountID == "" || (f.rule.AccountID == accountID && f.rule.SessionName == sessionName) {
			rules = append(rules, f.rule)
		}
	}
	det := append([]DetectedPort(nil), m.detected[sessionKey(accountID, sessionName)]...)
	if det == nil {
		det = []DetectedPort{}
	}
	return SessionPorts{Forwards: rules, Detected: det}
}

func (m *Manager) UpdateDetected(accountID, sessionName string, detected []DetectedPort) {
	k := sessionKey(accountID, sessionName)
	m.mu.Lock()
	m.detected[k] = append([]DetectedPort(nil), detected...)
	forwarded := make(map[int]bool)
	for _, f := range m.forwards {
		if f.rule.AccountID == accountID && f.rule.SessionName == sessionName {
			forwarded[f.rule.RemotePort] = true
		}
	}
	m.mu.Unlock()

	if m.store != nil {
		if settings, err := m.store.LoadSettings(); err == nil && settings.AutoForwardPorts {
			for _, dp := range detected {
				if !forwarded[dp.Port] {
					_, _ = m.Forward(context.Background(), accountID, sessionName, ForwardReq{
						RemotePort: dp.Port,
						Label:      dp.Process,
					})
				}
			}
		}
	}
	m.publish("ports_updated", map[string]any{
		"accountId":   accountID,
		"sessionName": sessionName,
		"detected":    detected,
	})
}

func (m *Manager) Forward(ctx context.Context, accountID, sessionName string, req ForwardReq) (ForwardRule, error) {
	if req.RemotePort < 1 || req.RemotePort > 65535 {
		return ForwardRule{}, fmt.Errorf("invalid remotePort %d", req.RemotePort)
	}
	bind := req.BindAddress
	if bind != "0.0.0.0" {
		bind = "127.0.0.1"
	}

	if req.ReuseExisting {
		m.mu.Lock()
		for _, af := range m.forwards {
			r := af.rule
			if r.AccountID == accountID &&
				r.SessionName == sessionName &&
				r.RemotePort == req.RemotePort &&
				r.BindAddress == bind &&
				(req.LocalPort == 0 || r.LocalPort == req.LocalPort) {
				m.mu.Unlock()
				return r, nil
			}
		}
		m.mu.Unlock()
	}

	var ln net.Listener
	var localPort int
	var err error
	if req.LocalPort > 0 {
		addr := fmt.Sprintf("%s:%d", bind, req.LocalPort)
		ln, err = net.Listen("tcp", addr)
		if err != nil {
			return ForwardRule{}, fmt.Errorf("%w: %s", ErrPortInUse, addr)
		}
		localPort = req.LocalPort
	} else {
		candidate := req.RemotePort
		for attempts := 0; attempts < 50; attempts++ {
			addr := fmt.Sprintf("%s:%d", bind, candidate)
			ln, err = net.Listen("tcp", addr)
			if err == nil {
				localPort = candidate
				break
			}
			candidate++
			if candidate > 65535 {
				break
			}
		}
		if ln == nil {
			ln, err = net.Listen("tcp", fmt.Sprintf("%s:0", bind))
			if err != nil {
				return ForwardRule{}, err
			}
			localPort = ln.Addr().(*net.TCPAddr).Port
		}
	}

	if _, err := m.bus.GetClient(ctx, accountID, sessionName); err != nil {
		_ = ln.Close()
		return ForwardRule{}, err
	}

	b := make([]byte, 5)
	_, _ = rand.Read(b)
	id := "fwd-" + hex.EncodeToString(b)
	label := req.Label
	if label == "" {
		label = fmt.Sprintf("port-%d", req.RemotePort)
	}

	fctx, cancel := context.WithCancel(context.Background())
	rule := ForwardRule{
		ID:          id,
		AccountID:   accountID,
		SessionName: sessionName,
		RemotePort:  req.RemotePort,
		LocalPort:   localPort,
		BindAddress: bind,
		Label:       label,
		Status:      "active",
	}

	m.mu.Lock()
	m.forwards[id] = &activeForward{rule: rule, listener: ln, cancel: cancel}
	m.mu.Unlock()

	go m.serveForwardBus(fctx, accountID, sessionName, ln, req.RemotePort)
	return rule, nil
}

func (m *Manager) serveForward(ctx context.Context, client sshbus.Client, ln net.Listener, remotePort int) {
	m.serveForwardWithDialer(ctx, ln, remotePort, client.Dial)
}

func (m *Manager) serveForwardBus(ctx context.Context, accountID, sessionName string, ln net.Listener, remotePort int) {
	m.serveForwardWithDialer(ctx, ln, remotePort, func(network, addr string) (net.Conn, error) {
		client, err := m.bus.GetClient(ctx, accountID, sessionName)
		if err != nil {
			return nil, err
		}
		return client.Dial(network, addr)
	})
}

func (m *Manager) serveForwardWithDialer(ctx context.Context, ln net.Listener, remotePort int, dial func(network, addr string) (net.Conn, error)) {
	remoteAddr := fmt.Sprintf("127.0.0.1:%d", remotePort)
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func(local net.Conn) {
			defer local.Close()
			if ctx.Err() != nil {
				return
			}
			remote, err := dial("tcp", remoteAddr)
			if err != nil {
				return
			}
			defer remote.Close()
			done := make(chan struct{}, 2)
			go func() {
				_, _ = io.Copy(remote, local)
				done <- struct{}{}
			}()
			go func() {
				_, _ = io.Copy(local, remote)
				done <- struct{}{}
			}()
			<-done
		}(conn)
	}
}

func (m *Manager) ToggleBind(ctx context.Context, forwardID string) (ForwardRule, error) {
	m.mu.Lock()
	af, ok := m.forwards[forwardID]
	m.mu.Unlock()
	if !ok {
		return ForwardRule{}, fmt.Errorf("forward %q not found", forwardID)
	}
	nextBind := "0.0.0.0"
	if af.rule.BindAddress == "0.0.0.0" {
		nextBind = "127.0.0.1"
	}
	req := ForwardReq{
		RemotePort:  af.rule.RemotePort,
		LocalPort:   af.rule.LocalPort,
		BindAddress: nextBind,
		Label:       af.rule.Label,
	}
	_ = m.Unforward(forwardID)
	return m.Forward(ctx, af.rule.AccountID, af.rule.SessionName, req)
}

func (m *Manager) Unforward(forwardID string) error {
	m.mu.Lock()
	af, ok := m.forwards[forwardID]
	delete(m.forwards, forwardID)
	m.mu.Unlock()
	if !ok {
		return nil
	}
	af.cancel()
	return af.listener.Close()
}

func (m *Manager) CleanupSession(accountID, sessionName string) {
	m.mu.Lock()
	var toClose []*activeForward
	for id, af := range m.forwards {
		if af.rule.AccountID == accountID && af.rule.SessionName == sessionName {
			toClose = append(toClose, af)
			delete(m.forwards, id)
		}
	}
	delete(m.detected, sessionKey(accountID, sessionName))
	m.mu.Unlock()
	for _, af := range toClose {
		af.cancel()
		_ = af.listener.Close()
	}
}
