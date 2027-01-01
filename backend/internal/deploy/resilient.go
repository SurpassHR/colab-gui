package deploy

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"golang.org/x/crypto/ssh"
)

var retryBackoffs = []time.Duration{300 * time.Millisecond, 800 * time.Millisecond, 1500 * time.Millisecond, 2500 * time.Millisecond}

func isConnectionError(err error) bool {
	if err == nil {
		return false
	}
	var exitMissing *ssh.ExitMissingError
	if errors.As(err, &exitMissing) {
		return true
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) {
		return true
	}
	lower := strings.ToLower(err.Error())
	for _, needle := range []string{
		"connection was lost",
		"connection lost",
		"connection reset",
		"connection timed out",
		"connection refused",
		"broken pipe",
		"use of closed",
		"client is closed",
		"session closed",
		"unexpected eof",
		"eof",
		"i/o timeout",
		"network is unreachable",
		"temporarily unavailable",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

type resilientClient struct {
	ctx         context.Context
	ssh         SSHProvider
	accountID   string
	sessionName string
	mu          sync.Mutex
	cur         sshbus.Client
	done        chan struct{}
	doneOnce    sync.Once
}

func newResilientClient(ctx context.Context, provider SSHProvider, accountID, sessionName string, initial sshbus.Client) *resilientClient {
	c := &resilientClient{
		ctx:         ctx,
		ssh:         provider,
		accountID:   accountID,
		sessionName: sessionName,
		cur:         initial,
		done:        make(chan struct{}),
	}
	go func() {
		<-ctx.Done()
		c.doneOnce.Do(func() { close(c.done) })
	}()
	return c
}

func (c *resilientClient) invalidate(cl sshbus.Client) {
	c.mu.Lock()
	if c.cur == cl {
		c.cur = nil
	}
	c.mu.Unlock()
}

func (c *resilientClient) getClient() (sshbus.Client, error) {
	c.mu.Lock()
	cur := c.cur
	c.mu.Unlock()
	if cur != nil {
		select {
		case <-cur.Done():
			c.invalidate(cur)
		default:
			return cur, nil
		}
	}
	fresh, err := c.ssh.GetClient(c.ctx, c.accountID, c.sessionName)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	c.cur = fresh
	c.mu.Unlock()
	return fresh, nil
}

func (c *resilientClient) waitRetry(attempt int) error {
	if attempt >= len(retryBackoffs) {
		return nil
	}
	timer := time.NewTimer(retryBackoffs[attempt])
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-c.ctx.Done():
		return c.ctx.Err()
	}
}

func (c *resilientClient) NewSession() (sshbus.Session, error) {
	var lastErr error
	for attempt := 0; ; attempt++ {
		cl, err := c.getClient()
		if err == nil {
			var sess sshbus.Session
			sess, err = cl.NewSession()
			if err == nil {
				return sess, nil
			}
			c.invalidate(cl)
		}
		lastErr = err
		if c.ctx.Err() != nil {
			return nil, c.ctx.Err()
		}
		if attempt >= len(retryBackoffs) {
			return nil, lastErr
		}
		if waitErr := c.waitRetry(attempt); waitErr != nil {
			return nil, waitErr
		}
	}
}

func (c *resilientClient) Dial(network, addr string) (net.Conn, error) {
	var lastErr error
	for attempt := 0; ; attempt++ {
		cl, err := c.getClient()
		if err == nil {
			var conn net.Conn
			conn, err = cl.Dial(network, addr)
			if err == nil {
				return conn, nil
			}
			c.invalidate(cl)
		}
		lastErr = err
		if c.ctx.Err() != nil {
			return nil, c.ctx.Err()
		}
		if attempt >= len(retryBackoffs) {
			return nil, lastErr
		}
		if waitErr := c.waitRetry(attempt); waitErr != nil {
			return nil, waitErr
		}
	}
}

func (c *resilientClient) Close() error {
	c.mu.Lock()
	cur := c.cur
	c.cur = nil
	c.mu.Unlock()
	c.doneOnce.Do(func() { close(c.done) })
	if cur != nil {
		return cur.Close()
	}
	return nil
}

func (c *resilientClient) Done() <-chan struct{} {
	return c.done
}
