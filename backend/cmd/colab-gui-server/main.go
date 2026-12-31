package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/server"
)

func main() {
	host := flag.String("host", "127.0.0.1", "listen host")
	port := flag.Int("port", 18765, "listen port (0 for ephemeral)")
	token := flag.String("token", "", "auth token required for /api/* (except /api/health)")
	configDir := flag.String("config-dir", "", "config directory override")
	flag.Parse()

	store, err := config.NewStore(*configDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "init config store: %v\n", err)
		os.Exit(1)
	}

	addr := fmt.Sprintf("%s:%d", *host, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen %s: %v\n", addr, err)
		os.Exit(1)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port

	srv := server.New(server.Options{
		Store: store,
		Token: *token,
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

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
		srv.Shutdown()
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "server error: %v\n", err)
		os.Exit(1)
	}
}
