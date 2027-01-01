package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"unicode/utf8"

	"github.com/coder/websocket"
	"github.com/xmsthc/colab-gui/backend/internal/deploy"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"github.com/xmsthc/colab-gui/backend/internal/terminal"
)

const defaultDeployLogBytes = 64 * 1024

func (s *Server) templateStoreErr() error {
	if s.templates != nil {
		return nil
	}
	if s.templatesErr != nil {
		return fmt.Errorf("template store unavailable: %w", s.templatesErr)
	}
	return errors.New("template store unavailable")
}

func (s *Server) ensureTemplateStore(w http.ResponseWriter) bool {
	if err := s.templateStoreErr(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	return true
}

func truncateDeployLogs(data []byte, next uint64, maxBytes int) ([]byte, uint64, bool) {
	if len(data) <= maxBytes {
		return data, next, false
	}
	origLen := len(data)
	cut := maxBytes
	for cut > 0 && cut < origLen && !utf8.RuneStart(data[cut]) {
		cut--
	}
	if cut == 0 {
		cut = maxBytes
	}
	return data[:cut], next - uint64(origLen-cut), true
}

func (s *Server) handleGetTemplateSchema(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, templates.SchemaSpec())
}

func (s *Server) handleListTemplates(w http.ResponseWriter, r *http.Request) {
	if !s.ensureTemplateStore(w) {
		return
	}
	list, err := s.templates.List()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleGetTemplate(w http.ResponseWriter, r *http.Request) {
	if !s.ensureTemplateStore(w) {
		return
	}
	tpl, err := s.templates.Get(r.PathValue("id"))
	if err != nil {
		switch {
		case errors.Is(err, templates.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, templates.ErrInvalidTemplate):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, tpl)
}

func (s *Server) handleUpsertTemplate(w http.ResponseWriter, r *http.Request) {
	if !s.ensureTemplateStore(w) {
		return
	}
	pathID := r.PathValue("id")
	var tpl templates.Template
	if err := json.NewDecoder(r.Body).Decode(&tpl); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if tpl.ID != "" && tpl.ID != pathID {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("template id %q does not match path id %q", tpl.ID, pathID))
		return
	}
	tpl.ID = pathID
	saved, err := s.templates.Upsert(tpl)
	if err != nil {
		if errors.Is(err, templates.ErrInvalidTemplate) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleDeleteTemplate(w http.ResponseWriter, r *http.Request) {
	if !s.ensureTemplateStore(w) {
		return
	}
	if err := s.templates.Delete(r.PathValue("id")); err != nil {
		switch {
		case errors.Is(err, templates.ErrBuiltinTemplate), errors.Is(err, templates.ErrInvalidTemplate):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, templates.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListDeployments(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	writeJSON(w, http.StatusOK, s.deploys.List(q.Get("accountId"), q.Get("sessionName")))
}

func (s *Server) handleDeployTemplate(w http.ResponseWriter, r *http.Request) {
	if !s.ensureTemplateStore(w) {
		return
	}
	var req deploy.DeployReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	dep, err := s.deploys.Start(r.Context(), r.PathValue("id"), r.PathValue("name"), req)
	if err != nil {
		switch {
		case errors.Is(err, deploy.ErrSessionBusy):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, deploy.ErrInvalidParams), errors.Is(err, templates.ErrInvalidTemplate):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, deploy.ErrNotFound), errors.Is(err, templates.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusAccepted, dep)
}

func (s *Server) handleGetDeployment(w http.ResponseWriter, r *http.Request) {
	deployID := r.PathValue("deployId")
	dep, ok := s.deploys.Get(deployID)
	if !ok {
		writeError(w, http.StatusNotFound, deploy.ErrNotFound.Error())
		return
	}

	q := r.URL.Query()
	hasOffset := q.Has("logOffset")
	hasMaxBytes := q.Has("maxLogBytes")
	if !hasOffset && !hasMaxBytes {
		writeJSON(w, http.StatusOK, dep)
		return
	}

	var offset uint64
	if hasOffset {
		parsed, err := strconv.ParseUint(q.Get("logOffset"), 10, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid logOffset")
			return
		}
		offset = parsed
	}
	maxBytes := defaultDeployLogBytes
	if hasMaxBytes {
		parsed, err := strconv.Atoi(q.Get("maxLogBytes"))
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "invalid maxLogBytes")
			return
		}
		if parsed > terminal.DefaultRingBufferSize {
			parsed = terminal.DefaultRingBufferSize
		}
		maxBytes = parsed
	}

	data, next, _, err := s.deploys.ReadLogs(deployID, offset)
	if err != nil {
		if errors.Is(err, deploy.ErrNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var truncated bool
	data, next, truncated = truncateDeployLogs(data, next, maxBytes)

	logsStr := string(data)
	writeJSON(w, http.StatusOK, struct {
		deploy.Deployment
		Logs          *string `json:"logs,omitempty"`
		NextLogOffset *uint64 `json:"nextLogOffset,omitempty"`
		LogTruncated  *bool   `json:"logTruncated,omitempty"`
	}{
		Deployment:    dep,
		Logs:          &logsStr,
		NextLogOffset: &next,
		LogTruncated:  &truncated,
	})
}

func (s *Server) handleCancelDeployment(w http.ResponseWriter, r *http.Request) {
	if err := s.deploys.Cancel(r.Context(), r.PathValue("deployId")); err != nil {
		if errors.Is(err, deploy.ErrNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSaveDeploymentSnapshot(w http.ResponseWriter, r *http.Request) {
	dep, err := s.deploys.SaveSnapshot(r.Context(), r.PathValue("deployId"))
	if err != nil {
		switch {
		case errors.Is(err, deploy.ErrNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, deploy.ErrSnapshotBusy):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, deploy.ErrInvalidParams):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusBadGateway, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, dep)
}

func (s *Server) handleDeploymentWS(w http.ResponseWriter, r *http.Request) {
	deployID := r.PathValue("deployId")
	replay, out, detach, err := s.deploys.Attach(deployID)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[deploy-ws] attach %s failed: %v\n", deployID, err)
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	defer detach()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[deploy-ws] accept %s failed: %v\n", deployID, err)
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	readCtx := conn.CloseRead(ctx)

	if len(replay) > 0 {
		if err := conn.Write(readCtx, websocket.MessageBinary, replay); err != nil {
			fmt.Fprintf(os.Stderr, "[deploy-ws] replay %s failed: %v\n", deployID, err)
			return
		}
	}

	for {
		select {
		case <-readCtx.Done():
			return
		case chunk, ok := <-out:
			if !ok {
				return
			}
			if err := conn.Write(readCtx, websocket.MessageBinary, chunk); err != nil {
				if readCtx.Err() == nil && !errors.Is(err, context.Canceled) && websocket.CloseStatus(err) != websocket.StatusNormalClosure && websocket.CloseStatus(err) != websocket.StatusGoingAway {
					fmt.Fprintf(os.Stderr, "[deploy-ws] write %s failed: %v\n", deployID, err)
				}
				return
			}
		}
	}
}
