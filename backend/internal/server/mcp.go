package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const mcpDefaultProtocolVersion = "2025-06-18"

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type mcpTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
	Handler     func(ctx context.Context, args map[string]any) (any, error)
}

type mcpClientState struct {
	Name     string    `json:"name"`
	Version  string    `json:"version"`
	LastSeen time.Time `json:"lastSeen"`
}

type mcpStatsState struct {
	requests      int64
	lastMethod    string
	lastRequestAt time.Time
	initialized   bool
	clients       map[string]*mcpClientState
}

type mcpStatusPayload struct {
	Enabled        bool             `json:"enabled"`
	Endpoint       string           `json:"endpoint"`
	Transport      string           `json:"transport"`
	DiscoveryFile  string           `json:"discoveryFile"`
	DiscoveryReady bool             `json:"discoveryReady"`
	BinaryPath     string           `json:"binaryPath"`
	ToolCount      int              `json:"toolCount"`
	RequestCount   int64            `json:"requestCount"`
	Initialized    bool             `json:"initialized"`
	Clients        []mcpClientState `json:"clients"`
	LastMethod     string           `json:"lastMethod,omitempty"`
	LastRequestAt  *time.Time       `json:"lastRequestAt,omitempty"`
}

func (s *Server) recordMCPRequest(req rpcRequest) {
	s.mcpMu.Lock()
	defer s.mcpMu.Unlock()
	if s.mcpStats.clients == nil {
		s.mcpStats.clients = make(map[string]*mcpClientState)
	}
	now := time.Now().UTC()
	s.mcpStats.requests++
	s.mcpStats.lastMethod = req.Method
	s.mcpStats.lastRequestAt = now
	if req.Method == "initialize" {
		s.mcpStats.initialized = true
		var params struct {
			ClientInfo struct {
				Name    string `json:"name"`
				Version string `json:"version"`
			} `json:"clientInfo"`
		}
		if json.Unmarshal(req.Params, &params) == nil && strings.TrimSpace(params.ClientInfo.Name) != "" {
			name := strings.TrimSpace(params.ClientInfo.Name)
			key := name + "@" + params.ClientInfo.Version
			s.mcpStats.clients[key] = &mcpClientState{
				Name:     name,
				Version:  params.ClientInfo.Version,
				LastSeen: now,
			}
		}
	}
}

func (s *Server) mcpStatus() mcpStatusPayload {
	s.mcpMu.Lock()
	requests := s.mcpStats.requests
	initialized := s.mcpStats.initialized
	lastMethod := s.mcpStats.lastMethod
	var lastAt *time.Time
	if !s.mcpStats.lastRequestAt.IsZero() {
		t := s.mcpStats.lastRequestAt
		lastAt = &t
	}
	clients := make([]mcpClientState, 0, len(s.mcpStats.clients))
	for _, c := range s.mcpStats.clients {
		clients = append(clients, *c)
	}
	s.mcpMu.Unlock()
	sort.Slice(clients, func(i, j int) bool {
		return clients[i].LastSeen.After(clients[j].LastSeen)
	})

	endpoint := s.mcpURL
	if endpoint == "" {
		endpoint = "/mcp"
	}
	discovery := s.store.DiscoveryPath()
	ready := false
	if _, err := os.Stat(discovery); err == nil {
		ready = true
	}
	binaryPath := ""
	if exe, err := os.Executable(); err == nil {
		binaryPath = exe
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			binaryPath = resolved
		}
	}
	return mcpStatusPayload{
		Enabled:        true,
		Endpoint:       endpoint,
		Transport:      "streamable-http",
		DiscoveryFile:  discovery,
		DiscoveryReady: ready,
		BinaryPath:     binaryPath,
		ToolCount:      len(s.buildMCPTools()),
		RequestCount:   requests,
		Initialized:    initialized,
		Clients:        clients,
		LastMethod:     lastMethod,
		LastRequestAt:  lastAt,
	}
}

func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, `{"error":"use POST for MCP Streamable HTTP"}`, http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		http.Error(w, `{"error":"read body failed"}`, http.StatusBadRequest)
		return
	}
	var req rpcRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeMCPResponse(w, rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: -32700, Message: "parse error"}})
		return
	}
	s.recordMCPRequest(req)
	// Notifications carry no id and expect no JSON-RPC response.
	if len(req.ID) == 0 && strings.HasPrefix(req.Method, "notifications/") {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	resp := rpcResponse{JSONRPC: "2.0", ID: req.ID}
	result, rpcErr := s.dispatchMCP(r, req)
	if rpcErr != nil {
		resp.Error = rpcErr
	} else {
		resp.Result = result
	}
	if len(req.ID) == 0 && rpcErr == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	writeMCPResponse(w, resp)
}

func writeMCPResponse(w http.ResponseWriter, resp rpcResponse) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) dispatchMCP(r *http.Request, req rpcRequest) (any, *rpcError) {
	ctx := r.Context()
	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		version := strings.TrimSpace(params.ProtocolVersion)
		if version == "" {
			version = mcpDefaultProtocolVersion
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities": map[string]any{
				"tools": map[string]any{"listChanged": false},
			},
			"serverInfo": map[string]any{
				"name":    "colab-gui",
				"version": ServerVersion,
			},
			"instructions": "Control Colab sessions managed by colab-gui. Pass accountId and sessionName explicitly. Use colab_list_accounts and colab_list_sessions first. For declarative app templates and deployments, inspect colab_get_template_schema, colab_list_templates, and colab_get_template, create or update specs with colab_upsert_template, and launch them with colab_deploy_template.",
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		tools := s.mcpToolList()
		out := make([]map[string]any, 0, len(tools))
		for _, t := range tools {
			item := map[string]any{
				"name":        t.Name,
				"description": t.Description,
				"inputSchema": t.InputSchema,
			}
			if len(t.Annotations) > 0 {
				item["annotations"] = t.Annotations
			}
			out = append(out, item)
		}
		return map[string]any{"tools": out}, nil
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, &rpcError{Code: -32602, Message: "invalid params: " + err.Error()}
		}
		tools := s.mcpToolMap()
		tool, ok := tools[params.Name]
		if !ok {
			return nil, &rpcError{Code: -32602, Message: "unknown tool: " + params.Name}
		}
		if params.Arguments == nil {
			params.Arguments = map[string]any{}
		}
		res, err := tool.Handler(ctx, params.Arguments)
		if err != nil {
			return map[string]any{
				"content": []map[string]any{{"type": "text", "text": err.Error()}},
				"isError": true,
			}, nil
		}
		text := ""
		if b, err := json.Marshal(res); err == nil {
			text = string(b)
		}
		return map[string]any{
			"content":           []map[string]any{{"type": "text", "text": text}},
			"structuredContent": res,
			"isError":           false,
		}, nil
	case "resources/list":
		return map[string]any{"resources": []any{}}, nil
	case "resources/read":
		return nil, &rpcError{Code: -32602, Message: "no resources are exposed; use tools instead"}
	default:
		return nil, &rpcError{Code: -32601, Message: "method not found: " + req.Method}
	}
}

// ServerVersion is set by main via ldflags or defaults to dev.
var ServerVersion = "dev"

func (s *Server) mcpToolList() []mcpTool {
	return s.buildMCPTools()
}

func (s *Server) mcpToolMap() map[string]mcpTool {
	tools := s.buildMCPTools()
	out := make(map[string]mcpTool, len(tools))
	for _, t := range tools {
		out[t.Name] = t
	}
	return out
}

func schemaObject(props map[string]any, required ...string) map[string]any {
	s := map[string]any{
		"type":       "object",
		"properties": props,
	}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func propString(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}

func propInt(desc string) map[string]any {
	return map[string]any{"type": "integer", "description": desc}
}

func propBool(desc string) map[string]any {
	return map[string]any{"type": "boolean", "description": desc}
}

func argString(args map[string]any, key string, required bool) (string, error) {
	v, ok := args[key]
	if !ok || v == nil {
		if required {
			return "", fmt.Errorf("missing required argument %q", key)
		}
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		return "", fmt.Errorf("argument %q must be a string", key)
	}
	if required && strings.TrimSpace(s) == "" {
		return "", fmt.Errorf("argument %q must not be empty", key)
	}
	return s, nil
}

func argInt(args map[string]any, key string, def int) (int, error) {
	v, ok := args[key]
	if !ok || v == nil {
		return def, nil
	}
	switch n := v.(type) {
	case float64:
		return int(n), nil
	case int:
		return n, nil
	case json.Number:
		i, err := n.Int64()
		return int(i), err
	default:
		return 0, fmt.Errorf("argument %q must be an integer", key)
	}
}

func argBool(args map[string]any, key string, def bool) (bool, error) {
	v, ok := args[key]
	if !ok || v == nil {
		return def, nil
	}
	b, ok := v.(bool)
	if !ok {
		return false, fmt.Errorf("argument %q must be a boolean", key)
	}
	return b, nil
}

func requireConfirm(args map[string]any) error {
	ok, err := argBool(args, "confirm", false)
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("destructive operation requires confirm=true")
	}
	return nil
}
