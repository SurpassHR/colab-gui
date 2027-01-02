package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/xmsthc/colab-gui/backend/internal/browserimport"
	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/deploy"
	"github.com/xmsthc/colab-gui/backend/internal/drivemount"
	"github.com/xmsthc/colab-gui/backend/internal/files"
	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"github.com/xmsthc/colab-gui/backend/internal/telemetry"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"github.com/xmsthc/colab-gui/backend/internal/terminal"
)

type Options struct {
	Store  *config.Store
	Token  string
	MCPURL string
}

type Server struct {
	store        *config.Store
	token        string
	hub          *EventHub
	runner       *colab.Runner
	oauth        *colab.OAuthManager
	mounts       *drivemount.Manager
	sshBus       *sshbus.Bus
	terminals    *terminal.Manager
	ports        *ports.Manager
	templates    *templates.Store
	templatesErr error
	deploys      *deploy.Manager
	files        *files.Service
	telemetry    *telemetry.Collector
	handler      http.Handler
	mcpURL       string
	mcpMu        sync.Mutex
	mcpStats     mcpStatsState
	disconnectMu sync.Mutex
	disconnect   map[string]*pendingDisconnect
}

type pendingDisconnect struct {
	epoch int
	timer *time.Timer
}

func New(opts Options) *Server {
	hub := NewEventHub()
	runner := colab.NewRunner(opts.Store)
	oauth := colab.NewOAuthManager(opts.Store, runner.ColabBinary)
	tplStore, tplErr := templates.NewStore(opts.Store.TemplatesDir())
	if tplErr != nil {
		fmt.Fprintf(os.Stderr, "[templates] init store failed: %v\n", tplErr)
	}
	var deploys *deploy.Manager
	mounts := drivemount.NewManager(runner, opts.Store, func(e drivemount.Event) {
		if m, ok := e.Data.(map[string]string); ok && deploys != nil {
			deploys.HandleDriveEvent(e.Type, m)
		}
		hub.Publish(Event{Type: e.Type, Data: e.Data})
	})
	bus := sshbus.NewBus(runner, opts.Store)
	termMgr := terminal.NewManager(bus, opts.Store)
	portsMgr := ports.NewManager(bus, opts.Store, func(evtType string, data any) {
		hub.Publish(Event{Type: evtType, Data: data})
	})
	deploys = deploy.NewManager(tplStore, bus, mounts, portsMgr, func(evtType string, data any) {
		hub.Publish(Event{Type: evtType, Data: data})
	})
	deploys.SetStateFile(filepath.Join(opts.Store.RootDir(), "deployments.json"))
	deploys.LoadState()
	filesSvc := files.NewService(opts.Store, runner, bus)
	mounts.SetVerifier(func(ctx context.Context, accountID, sessionName, mountPath string) error {
		target := strings.TrimRight(mountPath, "/")
		if target == "" {
			target = "/content/drive"
		}
		if strings.HasSuffix(target, "/drive") {
			target += "/MyDrive"
		}
		_, err := filesSvc.ListDir(ctx, accountID, sessionName, target)
		return err
	})
	telCol := telemetry.NewCollector(opts.Store, runner, bus, portsMgr)

	s := &Server{
		store:        opts.Store,
		token:        opts.Token,
		hub:          hub,
		runner:       runner,
		oauth:        oauth,
		mounts:       mounts,
		sshBus:       bus,
		terminals:    termMgr,
		ports:        portsMgr,
		templates:    tplStore,
		templatesErr: tplErr,
		deploys:      deploys,
		files:        filesSvc,
		telemetry:    telCol,
		mcpURL:       opts.MCPURL,
	}
	bus.OnDisconnect(func(accountID, sessionName string) {
		s.scheduleDisconnect(accountID, sessionName)
	})
	s.handler = WithTokenAuth(opts.Token, s.routes())
	return s
}

func (s *Server) Handler() http.Handler { return s.handler }

func (s *Server) Shutdown() {
	s.disconnectMu.Lock()
	for key, pd := range s.disconnect {
		if pd.timer != nil {
			pd.timer.Stop()
		}
		delete(s.disconnect, key)
	}
	s.disconnectMu.Unlock()
	s.sshBus.CloseAll()
}

const sshDisconnectGrace = 2 * time.Second

func (s *Server) scheduleDisconnect(accountID, sessionName string) {
	key := accountID + "::" + sessionName
	s.disconnectMu.Lock()
	if s.disconnect == nil {
		s.disconnect = make(map[string]*pendingDisconnect)
	}
	epoch := 1
	if prev := s.disconnect[key]; prev != nil {
		if prev.timer != nil {
			prev.timer.Stop()
		}
		epoch = prev.epoch + 1
	}
	pd := &pendingDisconnect{epoch: epoch}
	pd.timer = time.AfterFunc(sshDisconnectGrace, func() {
		s.resolveDisconnect(accountID, sessionName, epoch)
	})
	s.disconnect[key] = pd
	s.disconnectMu.Unlock()
	s.hub.Publish(Event{Type: "ssh_reconnecting", Data: map[string]string{
		"accountId":   accountID,
		"sessionName": sessionName,
	}})
}

func (s *Server) resolveDisconnect(accountID, sessionName string, epoch int) {
	key := accountID + "::" + sessionName
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	cl, err := s.sshBus.GetClient(ctx, accountID, sessionName)
	cancel()
	if err == nil && cl != nil {
		select {
		case <-cl.Done():
			err = errors.New("ssh reconnect client is closed")
		default:
		}
	}

	s.disconnectMu.Lock()
	pd := s.disconnect[key]
	if pd == nil || pd.epoch != epoch {
		s.disconnectMu.Unlock()
		return
	}
	delete(s.disconnect, key)
	s.disconnectMu.Unlock()

	if err == nil {
		s.hub.Publish(Event{Type: "ssh_reconnected", Data: map[string]string{
			"accountId":   accountID,
			"sessionName": sessionName,
		}})
		return
	}
	s.deploys.HandleSessionDisconnect(accountID, sessionName)
	s.ports.CleanupSession(accountID, sessionName)
	s.hub.Publish(Event{Type: "ssh_disconnected", Data: map[string]string{
		"accountId":   accountID,
		"sessionName": sessionName,
	}})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		bin, err := s.runner.ColabBinary()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"colabBinary": bin,
			"colabFound":  err == nil,
		})
	})
	mux.Handle("GET /api/events", s.hub)

	// Settings
	mux.HandleFunc("GET /api/settings", func(w http.ResponseWriter, r *http.Request) {
		cfg, err := s.store.LoadSettings()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, cfg)
	})
	mux.HandleFunc("PUT /api/settings", func(w http.ResponseWriter, r *http.Request) {
		var cfg config.Settings
		if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := s.store.SaveSettings(cfg); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, cfg)
	})

	// Accounts & OAuth
	mux.HandleFunc("GET /api/accounts", s.handleListAccounts)
	mux.HandleFunc("DELETE /api/accounts/{id}", s.handleDeleteAccount)
	mux.HandleFunc("POST /api/accounts/auth/start", s.handleAuthStart)
	mux.HandleFunc("POST /api/accounts/auth/complete", s.handleAuthComplete)
	mux.HandleFunc("GET /api/accounts/{id}/usage", s.handleGetUsage)

	// Sessions
	mux.HandleFunc("GET /api/accounts/{id}/sessions", s.handleListSessions)
	mux.HandleFunc("POST /api/accounts/{id}/sessions", s.handleCreateSession)
	mux.HandleFunc("DELETE /api/accounts/{id}/sessions/{name}", s.handleStopSession)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/restart", s.handleRestartSession)
	mux.HandleFunc("GET /api/accounts/{id}/sessions/{name}/url", s.handleSessionURL)

	// Session adoption (remote assignment requested outside the app)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/adopt", s.handleAdoptSession)

	// Drive Mount
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/drivemount", s.handleStartMount)
	mux.HandleFunc("POST /api/mounts/{jobId}/confirm", s.handleConfirmMount)
	mux.HandleFunc("DELETE /api/mounts/{jobId}", s.handleCancelMount)

	// Persistent SSH Terminals
	mux.HandleFunc("GET /api/terminals", s.handleListTerminals)
	mux.HandleFunc("POST /api/terminals", s.handleCreateTerminal)
	mux.HandleFunc("DELETE /api/terminals/{terminalId}", s.handleDeleteTerminal)
	mux.HandleFunc("GET /api/ws/terminals/{terminalId}", s.handleTerminalWS)

	// Port Forwarding
	mux.HandleFunc("GET /api/accounts/{id}/sessions/{name}/ports", s.handleListPorts)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/ports/forward", s.handleForwardPort)
	mux.HandleFunc("POST /api/ports/{forwardId}/toggle-bind", s.handleTogglePortBind)
	mux.HandleFunc("DELETE /api/accounts/{id}/sessions/{name}/ports/{forwardId}", s.handleUnforwardPort)

	// Remote Files
	mux.HandleFunc("GET /api/accounts/{id}/sessions/{name}/files", s.handleListFiles)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/files/upload", s.handleUploadFile)
	mux.HandleFunc("GET /api/accounts/{id}/sessions/{name}/files/download", s.handleDownloadFile)
	mux.HandleFunc("DELETE /api/accounts/{id}/sessions/{name}/files", s.handleDeleteFile)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/files/mkdir", s.handleMkdir)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/files/move", s.handleMoveFile)

	// Templates & Deployments
	mux.HandleFunc("GET /api/templates/schema", s.handleGetTemplateSchema)
	mux.HandleFunc("GET /api/templates", s.handleListTemplates)
	mux.HandleFunc("GET /api/templates/{id}", s.handleGetTemplate)
	mux.HandleFunc("PUT /api/templates/{id}", s.handleUpsertTemplate)
	mux.HandleFunc("DELETE /api/templates/{id}", s.handleDeleteTemplate)
	mux.HandleFunc("GET /api/deployments", s.handleListDeployments)
	mux.HandleFunc("POST /api/accounts/{id}/sessions/{name}/deploy", s.handleDeployTemplate)
	mux.HandleFunc("GET /api/deployments/{deployId}", s.handleGetDeployment)
	mux.HandleFunc("POST /api/deployments/{deployId}/cancel", s.handleCancelDeployment)
	mux.HandleFunc("POST /api/deployments/{deployId}/snapshot", s.handleSaveDeploymentSnapshot)
	mux.HandleFunc("GET /api/ws/deployments/{deployId}", s.handleDeploymentWS)

	// Telemetry WS
	mux.HandleFunc("GET /api/ws/telemetry", s.handleTelemetryWS)

	// MCP (Streamable HTTP)
	mux.HandleFunc("POST /mcp", s.handleMCP)
	mux.HandleFunc("GET /mcp", s.handleMCP) // method guard inside handler
	mux.HandleFunc("GET /api/mcp/status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, s.mcpStatus())
	})

	// Browser Cookie Import
	mux.HandleFunc("GET /api/browser-import/profiles", s.handleListBrowserProfiles)
	mux.HandleFunc("POST /api/browser-import/extract", s.handleExtractBrowserCookies)

	return mux
}

func (s *Server) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	accts, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, accts)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteAccount(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.runner.InvalidateUsage(id)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAuthStart(w http.ResponseWriter, r *http.Request) {
	draftID, authURL, err := s.oauth.StartAuth()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"draftId": draftID,
		"authUrl": authURL,
	})
}

func (s *Server) handleAuthComplete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DraftID                 string `json:"draftId"`
		Code                    string `json:"code"`
		Browser                 string `json:"browser"`
		BrowserProfileDirectory string `json:"browserProfileDirectory"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, err := s.oauth.CompleteAuth(r.Context(), req.DraftID, req.Code, colab.AuthBinding{
		Browser:                 req.Browser,
		BrowserProfileDirectory: req.BrowserProfileDirectory,
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, acct)
}

func (s *Server) handleGetUsage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	force := r.URL.Query().Get("refresh") == "1"
	usage, err := s.runner.GetUsage(r.Context(), id, force)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, usage)
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sessions, err := s.runner.ListSessions(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	var wg sync.WaitGroup
	for i := range sessions {
		if sessions[i].DriveMounted || sessions[i].RemoteOnly || sessions[i].Status != "running" {
			continue
		}
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			mountPath := sessions[idx].MountPath
			if mountPath == "" {
				mountPath = "/content/drive"
			}
			probeCtx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
			_, probeErr := s.files.ListDir(probeCtx, id, sessions[idx].Name, mountPath)
			cancel()
			if probeErr == nil {
				sessions[idx].DriveMounted = true
				sessions[idx].MountPath = mountPath
				s.runner.MarkDriveMounted(id, sessions[idx].Name, mountPath)
			}
		}(i)
	}
	wg.Wait()
	writeJSON(w, http.StatusOK, sessions)
}

func (s *Server) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req colab.CreateSessionReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sess, err := s.runner.CreateSession(r.Context(), id, req)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, sess)
}

func (s *Server) handleStopSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	name := r.PathValue("name")
	s.deploys.CleanupSession(id, name)
	s.ports.CleanupSession(id, name)
	_ = s.sshBus.CloseSession(id, name)
	if err := s.runner.StopSession(r.Context(), id, name); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleRestartSession(w http.ResponseWriter, r *http.Request) {
	if err := s.runner.RestartKernel(r.Context(), r.PathValue("id"), r.PathValue("name")); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAdoptSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Endpoint string `json:"endpoint"`
		Name     string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		req.Name = strings.TrimSpace(req.Endpoint)
	}
	res, err := s.runner.AdoptSession(r.Context(), r.PathValue("id"), req.Endpoint, req.Name)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSessionURL(w http.ResponseWriter, r *http.Request) {
	u, err := s.runner.SessionWebURL(r.Context(), r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"url": u})
}

func (s *Server) handleStartMount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MountPath string `json:"mountPath"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	jobID, err := s.mounts.StartMount(r.Context(), r.PathValue("id"), r.PathValue("name"), req.MountPath)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"mountJobId": jobID})
}

func (s *Server) handleConfirmMount(w http.ResponseWriter, r *http.Request) {
	if err := s.mounts.Confirm(r.PathValue("jobId")); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleCancelMount(w http.ResponseWriter, r *http.Request) {
	_ = s.mounts.Cancel(r.PathValue("jobId"))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListTerminals(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.terminals.List())
}

func (s *Server) handleCreateTerminal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AccountID   string `json:"accountId"`
		SessionName string `json:"sessionName"`
		Cols        int    `json:"cols"`
		Rows        int    `json:"rows"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := s.terminals.Create(r.Context(), req.AccountID, req.SessionName, req.Cols, req.Rows)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

func (s *Server) handleDeleteTerminal(w http.ResponseWriter, r *http.Request) {
	if err := s.terminals.Terminate(r.PathValue("terminalId")); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	termID := r.PathValue("terminalId")
	replay, out, writeFn, resizeFn, detach, err := s.terminals.Attach(termID)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[terminal-ws] attach %s failed: %v\n", termID, err)
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	defer detach()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[terminal-ws] accept %s failed: %v\n", termID, err)
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if len(replay) > 0 {
		if err := conn.Write(ctx, websocket.MessageBinary, replay); err != nil {
			fmt.Fprintf(os.Stderr, "[terminal-ws] replay %s failed: %v\n", termID, err)
			return
		}
	}

	errCh := make(chan error, 2)
	go func() {
		for {
			select {
			case <-ctx.Done():
				errCh <- ctx.Err()
				return
			case chunk, ok := <-out:
				if !ok {
					errCh <- nil
					return
				}
				if err := conn.Write(ctx, websocket.MessageBinary, chunk); err != nil {
					errCh <- err
					return
				}
			}
		}
	}()

	go func() {
		for {
			msgType, data, err := conn.Read(ctx)
			if err != nil {
				errCh <- err
				return
			}
			if msgType == websocket.MessageText {
				var ctrl struct {
					Type string `json:"type"`
					Cols int    `json:"cols"`
					Rows int    `json:"rows"`
				}
				if json.Unmarshal(data, &ctrl) == nil && ctrl.Type == "resize" {
					_ = resizeFn(ctrl.Cols, ctrl.Rows)
					continue
				}
			}
			if err := writeFn(data); err != nil {
				errCh <- err
				return
			}
		}
	}()
	closeErr := <-errCh
	cancel()
	if closeErr != nil && !errors.Is(closeErr, context.Canceled) && websocket.CloseStatus(closeErr) != websocket.StatusNormalClosure && websocket.CloseStatus(closeErr) != websocket.StatusGoingAway {
		fmt.Fprintf(os.Stderr, "[terminal-ws] session %s closed: %v\n", termID, closeErr)
	}
}

func (s *Server) handleListPorts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.ports.List(r.PathValue("id"), r.PathValue("name")))
}

func (s *Server) handleForwardPort(w http.ResponseWriter, r *http.Request) {
	var req ports.ForwardReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	rule, err := s.ports.Forward(r.Context(), r.PathValue("id"), r.PathValue("name"), req)
	if err != nil {
		if errors.Is(err, ports.ErrPortInUse) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, rule)
}

func (s *Server) handleTogglePortBind(w http.ResponseWriter, r *http.Request) {
	rule, err := s.ports.ToggleBind(r.Context(), r.PathValue("forwardId"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rule)
}

func (s *Server) handleUnforwardPort(w http.ResponseWriter, r *http.Request) {
	_ = s.ports.Unforward(r.PathValue("forwardId"))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListFiles(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	entries, err := s.files.ListDir(r.Context(), r.PathValue("id"), r.PathValue("name"), p)
	if err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

func (s *Server) handleUploadFile(w http.ResponseWriter, r *http.Request) {
	targetDir := r.URL.Query().Get("path")
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	defer file.Close()
	if err := s.files.UploadStream(r.Context(), r.PathValue("id"), r.PathValue("name"), targetDir, header.Filename, file); err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]bool{"ok": true})
}

var previewContentTypes = map[string]string{
	".txt":   "text/plain; charset=utf-8",
	".log":   "text/plain; charset=utf-8",
	".md":    "text/markdown; charset=utf-8",
	".csv":   "text/csv; charset=utf-8",
	".tsv":   "text/tab-separated-values; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".jsonl": "application/json; charset=utf-8",
	".yaml":  "text/yaml; charset=utf-8",
	".yml":   "text/yaml; charset=utf-8",
	".xml":   "application/xml; charset=utf-8",
	".html":  "text/html; charset=utf-8",
	".htm":   "text/html; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".jsx":   "text/javascript; charset=utf-8",
	".ts":    "text/plain; charset=utf-8",
	".tsx":   "text/plain; charset=utf-8",
	".py":    "text/plain; charset=utf-8",
	".ipynb": "application/json; charset=utf-8",
	".go":    "text/plain; charset=utf-8",
	".rs":    "text/plain; charset=utf-8",
	".c":     "text/plain; charset=utf-8",
	".cc":    "text/plain; charset=utf-8",
	".cpp":   "text/plain; charset=utf-8",
	".h":     "text/plain; charset=utf-8",
	".hpp":   "text/plain; charset=utf-8",
	".java":  "text/plain; charset=utf-8",
	".rb":    "text/plain; charset=utf-8",
	".sh":    "text/plain; charset=utf-8",
	".bash":  "text/plain; charset=utf-8",
	".zsh":   "text/plain; charset=utf-8",
	".sql":   "text/plain; charset=utf-8",
	".ini":   "text/plain; charset=utf-8",
	".cfg":   "text/plain; charset=utf-8",
	".conf":  "text/plain; charset=utf-8",
	".toml":  "text/plain; charset=utf-8",
	".env":   "text/plain; charset=utf-8",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".gif":   "image/gif",
	".webp":  "image/webp",
	".bmp":   "image/bmp",
	".svg":   "image/svg+xml",
	".ico":   "image/x-icon",
	".avif":  "image/avif",
	".tif":   "image/tiff",
	".tiff":  "image/tiff",
	".mp3":   "audio/mpeg",
	".wav":   "audio/wav",
	".ogg":   "audio/ogg",
	".oga":   "audio/ogg",
	".m4a":   "audio/mp4",
	".aac":   "audio/aac",
	".flac":  "audio/flac",
	".opus":  "audio/ogg",
	".weba":  "audio/webm",
	".mp4":   "video/mp4",
	".webm":  "video/webm",
	".ogv":   "video/ogg",
	".mov":   "video/quicktime",
	".m4v":   "video/x-m4v",
	".mkv":   "video/x-matroska",
	".avi":   "video/x-msvideo",
	".pdf":   "application/pdf",
}

func previewContentType(name string) string {
	ext := strings.ToLower(path.Ext(name))
	if ct, ok := previewContentTypes[ext]; ok {
		return ct
	}
	if ct := mime.TypeByExtension(ext); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

func (s *Server) handleDownloadFile(w http.ResponseWriter, r *http.Request) {
	remotePath := r.URL.Query().Get("path")
	inline := r.URL.Query().Get("inline") == "1"
	filename := path.Base(remotePath)
	contentType := "application/octet-stream"
	if inline {
		contentType = previewContentType(filename)
	}
	w.Header().Set("Content-Type", contentType)
	disposition := "attachment"
	if inline {
		disposition = "inline"
	}
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": filename}))
	_, err := s.files.DownloadStream(r.Context(), r.PathValue("id"), r.PathValue("name"), remotePath, w)
	if err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
}

func (s *Server) handleDeleteFile(w http.ResponseWriter, r *http.Request) {
	remotePath := r.URL.Query().Get("path")
	if err := s.files.Delete(r.Context(), r.PathValue("id"), r.PathValue("name"), remotePath); err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleMkdir(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.files.Mkdir(r.Context(), r.PathValue("id"), r.PathValue("name"), req.Path); err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]bool{"ok": true})
}

func (s *Server) handleMoveFile(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path      string `json:"path"`
		TargetDir string `json:"targetDir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	target, err := s.files.Move(r.Context(), r.PathValue("id"), r.PathValue("name"), req.Path, req.TargetDir)
	if err != nil {
		if errors.Is(err, files.ErrInvalidPath) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"path": target})
}

func (s *Server) handleTelemetryWS(w http.ResponseWriter, r *http.Request) {
	accountID := r.URL.Query().Get("accountId")
	sessionName := r.URL.Query().Get("session")
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	readCtx := conn.CloseRead(ctx)

	send := func() error {
		snap := s.telemetry.Snapshot(readCtx, accountID, sessionName)
		frame := struct {
			telemetry.Snapshot
			MCP mcpStatusPayload `json:"mcp"`
		}{Snapshot: snap, MCP: s.mcpStatus()}
		b, err := json.Marshal(frame)
		if err != nil {
			return err
		}
		return conn.Write(readCtx, websocket.MessageText, b)
	}
	if err := send(); err != nil {
		return
	}
	ticker := time.NewTicker(2500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-readCtx.Done():
			return
		case <-ticker.C:
			if err := send(); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleListBrowserProfiles(w http.ResponseWriter, r *http.Request) {
	profiles, err := browserimport.ScanProfiles()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if profiles == nil {
		profiles = []browserimport.BrowserProfile{}
	}
	writeJSON(w, http.StatusOK, profiles)
}

func (s *Server) handleExtractBrowserCookies(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProfileID string `json:"profileId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	profiles, err := browserimport.ScanProfiles()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, p := range profiles {
		if p.ID == req.ProfileID {
			cookies, err := browserimport.ExtractGoogleCookies(p)
			if err != nil {
				writeError(w, http.StatusBadGateway, err.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"profile": p,
				"cookies": cookies,
				"count":   len(cookies),
			})
			return
		}
	}
	writeError(w, http.StatusNotFound, "browser profile not found")
}
