package terminal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"sync"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"golang.org/x/crypto/ssh"
)

type Info struct {
	ID             string `json:"id"`
	AccountID      string `json:"accountId"`
	SessionName    string `json:"sessionName"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	Origin         string `json:"origin,omitempty"`
	BufferBytes    int    `json:"bufferBytes"`
	MaxBufferBytes int    `json:"maxBufferBytes"`
}

type termSession struct {
	id          string
	accountID   string
	sessionName string
	title       string
	origin      string
	sshSess     sshbus.Session
	stdin       io.WriteCloser
	ring        *RingBuffer
	mu          sync.Mutex
	status      string
	subs        map[int]chan []byte
	nextSubID   int
}

type Manager struct {
	store    *config.Store
	bus      *sshbus.Bus
	mu       sync.Mutex
	sessions map[string]*termSession
}

func NewManager(bus *sshbus.Bus, store *config.Store) *Manager {
	return &Manager{
		store:    store,
		bus:      bus,
		sessions: make(map[string]*termSession),
	}
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

func buildZshFeatureScript(settings config.Settings) string {
	var pluginInstalls, pluginNames strings.Builder
	if settings.TerminalZshAutosuggestions {
		pluginInstalls.WriteString(`  if [ ! -d "$HOME/.oh-my-zsh/custom/plugins/zsh-autosuggestions" ] && command -v git >/dev/null 2>&1; then
    timeout 90 git clone --depth=1 https://github.com/zsh-users/zsh-autosuggestions.git "$HOME/.oh-my-zsh/custom/plugins/zsh-autosuggestions" >/dev/null 2>&1 || true
  fi
`)
		pluginNames.WriteString(" zsh-autosuggestions")
	}
	if settings.TerminalZshSyntaxHighlight {
		pluginInstalls.WriteString(`  if [ ! -d "$HOME/.oh-my-zsh/custom/plugins/zsh-syntax-highlighting" ] && command -v git >/dev/null 2>&1; then
    timeout 90 git clone --depth=1 https://github.com/zsh-users/zsh-syntax-highlighting.git "$HOME/.oh-my-zsh/custom/plugins/zsh-syntax-highlighting" >/dev/null 2>&1 || true
  fi
`)
		pluginNames.WriteString(" zsh-syntax-highlighting")
	}
	pluginList := strings.TrimSpace(pluginNames.String())
	theme := "False"
	if settings.TerminalZshRobbyrussell {
		theme = "True"
	}
	script := `  if [ -d "$HOME/.oh-my-zsh" ]; then
    mkdir -p "$HOME/.oh-my-zsh/custom/plugins"
` + pluginInstalls.String() + `    if command -v python3 >/dev/null 2>&1; then
      python3 - <<'PY'
import os, re
theme = ` + theme + `
plugins = "` + pluginList + `".split()
home = os.path.expanduser("~")
omz = os.path.join(home, ".oh-my-zsh")
zshrc = os.path.join(home, ".zshrc")
if not os.path.isdir(omz):
    raise SystemExit(0)
if os.path.isfile(zshrc):
    with open(zshrc, "r", encoding="utf-8", errors="ignore") as f:
        content = f.read()
else:
    content = 'export ZSH="$HOME/.oh-my-zsh"\nZSH_THEME="robbyrussell"\nplugins=(git)\nsource $ZSH/oh-my-zsh.sh\n'
start = "# >>> colab-gui zsh config >>>"
end = "# <<< colab-gui zsh config <<<"
content = re.sub(r"\n?" + re.escape(start) + r".*?" + re.escape(end) + r"\n?", "\n", content, flags=re.S)
block_lines = []
if theme:
    block_lines.append('ZSH_THEME="robbyrussell"')
if plugins:
    block_lines.append("plugins+=(" + " ".join(plugins) + ")")
if block_lines:
    block = start + "\n" + "\n".join(block_lines) + "\n" + end + "\n"
    match = re.search(r"(?m)^[ \t]*source[ \t]+[^\n]*oh-my-zsh\.sh[^\n]*$", content)
    if match:
        content = content[:match.start()] + block + content[match.start():]
    else:
        content = content.rstrip("\n") + "\n" + block
with open(zshrc, "w", encoding="utf-8") as f:
    f.write(content)
PY
    fi
  fi
`
	return script
}

func buildStartShell(settings config.Settings) string {
	var b strings.Builder
	b.WriteString("cd /content 2>/dev/null\n")
	locale := settings.TerminalLocale
	if locale == "" {
		locale = "C.UTF-8"
	}
	b.WriteString("export LANG=" + shellQuote(locale) + " LC_ALL=" + shellQuote(locale) + "\n")
	if settings.TerminalShell == "bash" {
		b.WriteString("exec bash -l\n")
		return b.String()
	}
	if settings.TerminalAutoInstallZsh {
		b.WriteString(`if ! command -v zsh >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  if [ "$(id -u)" = 0 ]; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq zsh >/dev/null 2>&1
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1
    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq zsh >/dev/null 2>&1
  fi
fi
`)
	}
	b.WriteString("if command -v zsh >/dev/null 2>&1; then\n")
	if settings.TerminalAutoInstallOhMyZsh {
		b.WriteString(`  if [ ! -d "$HOME/.oh-my-zsh" ] && command -v curl >/dev/null 2>&1; then
    timeout 120 env RUNZSH=no CHSH=no KEEP_ZSHRC=yes sh -c "$(curl -fsSL --max-time 30 https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)" "" --unattended >/dev/null 2>&1
  fi
`)
	}
	b.WriteString(buildZshFeatureScript(settings))
	b.WriteString("  export SHELL=\"$(command -v zsh)\"\n  exec zsh -l -o NO_PROMPT_SP\nelse\n  exec ${SHELL:-/bin/bash} -l\nfi\n")
	return b.String()
}

func buildExecStartShell(settings config.Settings, token, command, cwd string) string {
	displayCwd := strings.TrimSpace(cwd)
	if displayCwd == "" {
		displayCwd = "/content"
	}
	var b strings.Builder
	b.WriteString("cd /content 2>/dev/null\n")
	locale := settings.TerminalLocale
	if locale == "" {
		locale = "C.UTF-8"
	}
	b.WriteString("export LANG=" + shellQuote(locale) + " LC_ALL=" + shellQuote(locale) + "\n")
	b.WriteString("printf '\\033[1;32m➜\\033[0m  \\033[36m%s\\033[0m %s\\n' " +
		shellQuote(displayCwd) + " " + shellQuote(command) + "\n")
	b.WriteString("printf '\\033]777;__COLAB_MCP_BEGIN_" + token + "__\\007'\n")
	b.WriteString("{ ")
	if strings.TrimSpace(cwd) != "" {
		b.WriteString("cd " + shellQuote(cwd) + " && ")
	}
	b.WriteString("bash -lc " + shellQuote(command) + "; }; __colab_mcp_ec=$?\n")
	b.WriteString("printf '\\033]777;__COLAB_MCP_END_" + token + "_%d__\\007' \"$__colab_mcp_ec\"\n")
	b.WriteString(buildStartShell(settings))
	return b.String()
}

func (m *Manager) Create(ctx context.Context, accountID, sessionName string, cols, rows int) (Info, error) {
	settings, _ := m.store.LoadSettings()
	return m.create(ctx, accountID, sessionName, cols, rows, buildStartShell(settings), "user")
}

func (m *Manager) CreateExec(ctx context.Context, accountID, sessionName, command, cwd string, cols, rows int) (Info, string, error) {
	settings, _ := m.store.LoadSettings()
	raw := make([]byte, 8)
	_, _ = rand.Read(raw)
	token := hex.EncodeToString(raw)
	info, err := m.create(ctx, accountID, sessionName, cols, rows, buildExecStartShell(settings, token, command, cwd), "mcp")
	return info, token, err
}

func (m *Manager) create(ctx context.Context, accountID, sessionName string, cols, rows int, startCommand, origin string) (Info, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	client, err := m.bus.GetClient(ctx, accountID, sessionName)
	if err != nil {
		return Info{}, err
	}
	sess, err := client.NewSession()
	if err != nil {
		return Info{}, fmt.Errorf("open ssh session: %w", err)
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		_ = sess.Close()
		return Info{}, fmt.Errorf("request pty: %w", err)
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		return Info{}, err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		return Info{}, err
	}
	stderr, _ := sess.StderrPipe()

	settings, _ := m.store.LoadSettings()
	if err := sess.Start(startCommand); err != nil {
		_ = sess.Close()
		return Info{}, fmt.Errorf("start remote shell: %w", err)
	}

	b := make([]byte, 5)
	_, _ = rand.Read(b)
	id := "term-" + hex.EncodeToString(b)

	shellName := settings.TerminalShell
	if shellName == "" {
		shellName = "zsh"
	}
	ts := &termSession{
		id:          id,
		accountID:   accountID,
		sessionName: sessionName,
		title:       sessionName + " · " + shellName,
		origin:      origin,
		sshSess:     sess,
		stdin:       stdin,
		ring:        NewRingBuffer(DefaultRingBufferSize),
		status:      "connected",
		subs:        make(map[int]chan []byte),
	}

	m.mu.Lock()
	m.sessions[id] = ts
	m.mu.Unlock()

	pump := func(r io.Reader) {
		buf := make([]byte, 8192)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				ts.ring.Write(chunk)
				ts.mu.Lock()
				for _, ch := range ts.subs {
					select {
					case ch <- chunk:
					default:
					}
				}
				ts.mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}

	go pump(stdout)
	if stderr != nil {
		go pump(stderr)
	}
	go func() {
		_ = sess.Wait()
		ts.mu.Lock()
		ts.status = "exited"
		for id, ch := range ts.subs {
			close(ch)
			delete(ts.subs, id)
		}
		ts.mu.Unlock()
	}()

	return Info{
		ID:             ts.id,
		AccountID:      ts.accountID,
		SessionName:    ts.sessionName,
		Title:          ts.title,
		Status:         ts.status,
		Origin:         ts.origin,
		BufferBytes:    ts.ring.Len(),
		MaxBufferBytes: DefaultRingBufferSize,
	}, nil
}

func (m *Manager) List() []Info {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Info, 0, len(m.sessions))
	for _, ts := range m.sessions {
		ts.mu.Lock()
		out = append(out, Info{
			ID:             ts.id,
			AccountID:      ts.accountID,
			SessionName:    ts.sessionName,
			Title:          ts.title,
			Status:         ts.status,
			Origin:         ts.origin,
			BufferBytes:    ts.ring.Len(),
			MaxBufferBytes: DefaultRingBufferSize,
		})
		ts.mu.Unlock()
	}
	return out
}

func (m *Manager) Attach(terminalID string) ([]byte, <-chan []byte, func([]byte) error, func(cols, rows int) error, func(), error) {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return nil, nil, nil, nil, nil, fmt.Errorf("terminal %q not found", terminalID)
	}

	ch := make(chan []byte, 64)
	ts.mu.Lock()
	replay := ts.ring.Bytes()
	var subID int
	if ts.status == "exited" {
		close(ch)
		ts.mu.Unlock()
		return replay, ch, func([]byte) error { return io.EOF }, func(int, int) error { return nil }, func() {}, nil
	}
	subID = ts.nextSubID
	ts.nextSubID++
	ts.subs[subID] = ch
	ts.mu.Unlock()

	writeFn := func(p []byte) error {
		_, err := ts.stdin.Write(p)
		return err
	}
	resizeFn := func(cols, rows int) error {
		if cols <= 0 || rows <= 0 {
			return nil
		}
		return ts.sshSess.WindowChange(rows, cols)
	}
	detach := func() {
		ts.mu.Lock()
		if existing, exists := ts.subs[subID]; exists {
			delete(ts.subs, subID)
			close(existing)
		}
		ts.mu.Unlock()
	}
	return replay, ch, writeFn, resizeFn, detach, nil
}

func (m *Manager) Write(terminalID string, data []byte) error {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("terminal %q not found", terminalID)
	}
	_, err := ts.stdin.Write(data)
	return err
}

func (m *Manager) Read(terminalID string, offset uint64) ([]byte, uint64, string, error) {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return nil, 0, "", fmt.Errorf("terminal %q not found", terminalID)
	}
	data, next := ts.ring.ReadFrom(offset)
	ts.mu.Lock()
	status := ts.status
	ts.mu.Unlock()
	return data, next, status, nil
}

func (m *Manager) Terminate(terminalID string) error {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	delete(m.sessions, terminalID)
	m.mu.Unlock()
	if !ok {
		return nil
	}
	ts.mu.Lock()
	ts.status = "exited"
	for id, ch := range ts.subs {
		close(ch)
		delete(ts.subs, id)
	}
	ts.mu.Unlock()
	_ = ts.stdin.Close()
	return ts.sshSess.Close()
}
