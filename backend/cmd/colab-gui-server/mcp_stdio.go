package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
)

type discoveryInfo struct {
	URL   string `json:"url"`
	Token string `json:"token"`
	PID   int    `json:"pid"`
}

func runMCPStdioBridge(discoveryPath string) error {
	data, err := os.ReadFile(discoveryPath)
	if err != nil {
		return fmt.Errorf("read discovery file %s: %w (is the colab-gui app running?)", discoveryPath, err)
	}
	var info discoveryInfo
	if err := json.Unmarshal(data, &info); err != nil {
		return fmt.Errorf("parse discovery file: %w", err)
	}
	if info.URL == "" {
		return fmt.Errorf("discovery file has no MCP url")
	}

	client := &http.Client{}
	reader := bufio.NewReaderSize(os.Stdin, 4<<20)
	writer := bufio.NewWriter(os.Stdout)
	for {
		line, err := reader.ReadBytes('\n')
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			respBody, fwdErr := forwardMCPMessage(client, info, trimmed)
			if fwdErr != nil {
				out := jsonRPCErrorFor(trimmed, fwdErr)
				if out != nil {
					_, _ = writer.Write(out)
					_ = writer.WriteByte('\n')
					_ = writer.Flush()
				}
				fmt.Fprintf(os.Stderr, "[mcp-stdio] %v\n", fwdErr)
			} else if len(respBody) > 0 {
				_, _ = writer.Write(bytes.TrimSpace(respBody))
				_ = writer.WriteByte('\n')
				_ = writer.Flush()
			}
		}
		if err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
	}
}

func forwardMCPMessage(client *http.Client, info discoveryInfo, payload []byte) ([]byte, error) {
	req, err := http.NewRequest(http.MethodPost, info.URL, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(info.Token) != "" {
		req.Header.Set("Authorization", "Bearer "+info.Token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("backend HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return body, nil
}

func jsonRPCErrorFor(request []byte, err error) []byte {
	var req struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
	}
	if json.Unmarshal(request, &req) != nil || len(req.ID) == 0 || strings.HasPrefix(req.Method, "notifications/") {
		return nil
	}
	out, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      req.ID,
		"error":   map[string]any{"code": -32000, "message": err.Error()},
	})
	return out
}

func removeDiscoveryIfOwned(path string, pid int) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var info discoveryInfo
	if json.Unmarshal(data, &info) != nil || info.PID != pid {
		return
	}
	_ = os.Remove(path)
}
