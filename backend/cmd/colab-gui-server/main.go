package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/server"
)

var Version = "dev"

func main() {
	host := flag.String("host", "127.0.0.1", "listen host")
	port := flag.Int("port", 18765, "listen port (0 for ephemeral)")
	token := flag.String("token", "", "auth token required for /api/* and /mcp")
	configDir := flag.String("config-dir", "", "config directory override")
	mcpStdio := flag.Bool("mcp-stdio", false, "run as an MCP stdio bridge to a running colab-gui backend")
	watchStdin := flag.Bool("watch-stdin", false, "shut down when stdin closes (used when spawned by the desktop app)")
	flag.Parse()

	store, err := config.NewStore(*configDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "init config store: %v\n", err)
		os.Exit(1)
	}
	server.ServerVersion = Version

	if *mcpStdio {
		if err := runMCPStdioBridge(store.DiscoveryPath()); err != nil {
			fmt.Fprintf(os.Stderr, "mcp stdio bridge: %v\n", err)
			os.Exit(1)
		}
		return
	}

	addr := fmt.Sprintf("%s:%d", *host, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen %s: %v\n", addr, err)
		os.Exit(1)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port

	publicHost := *host
	if publicHost == "" || publicHost == "0.0.0.0" || publicHost == "::" {
		publicHost = "127.0.0.1"
	}
	mcpURL := fmt.Sprintf("http://%s:%d/mcp", publicHost, actualPort)
	srv := server.New(server.Options{
		Store:  store,
		Token:  *token,
		MCPURL: mcpURL,
	})
	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ready, _ := json.Marshal(map[string]any{
		"status": "ready",
		"host":   *host,
		"port":   actualPort,
	})
	fmt.Println(string(ready))

	discovery := map[string]any{
		"url":     mcpURL,
		"apiBase": fmt.Sprintf("http://%s:%d", publicHost, actualPort),
		"token":   *token,
		"pid":     os.Getpid(),
		"version": Version,
	}
	if data, err := json.MarshalIndent(discovery, "", "  "); err == nil {
		if err := config.WriteFilePrivate(store.DiscoveryPath(), data); err != nil {
			fmt.Fprintf(os.Stderr, "write discovery file: %v\n", err)
		}
		defer removeDiscoveryIfOwned(store.DiscoveryPath(), os.Getpid())
	}

	var shutdownOnce sync.Once
	shutdown := func() {
		shutdownOnce.Do(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = httpSrv.Shutdown(ctx)
			srv.Shutdown()
		})
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		shutdown()
	}()
	if *watchStdin {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			shutdown()
		}()
	}

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "server error: %v\n", err)
		os.Exit(1)
	}
}
