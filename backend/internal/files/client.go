package files

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

var (
	ErrInvalidPath = errors.New("path must stay inside /content")
	reFileMode     = regexp.MustCompile(`^[0-7]{3,4}$`)
)

func ValidateFileMode(mode string) (string, error) {
	trimmed := strings.TrimSpace(mode)
	if trimmed == "" {
		return "", nil
	}
	if !reFileMode.MatchString(trimmed) {
		return "", fmt.Errorf("invalid file mode %q: expected 3 or 4 octal digits (e.g. 0600)", mode)
	}
	return trimmed, nil
}

type Entry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Type       string `json:"type"`
	Size       int64  `json:"size,omitempty"`
	ModifiedAt string `json:"modifiedAt,omitempty"`
}

type Service struct {
	store  *config.Store
	runner *colab.Runner
	bus    *sshbus.Bus
}

func NewService(store *config.Store, runner *colab.Runner, bus *sshbus.Bus) *Service {
	return &Service{store: store, runner: runner, bus: bus}
}

func SanitizeRemotePath(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "/content", nil
	}
	cleaned := path.Clean("/" + strings.TrimPrefix(raw, "/"))
	if cleaned != "/content" && !strings.HasPrefix(cleaned, "/content/") {
		return "", fmt.Errorf("%w: %q", ErrInvalidPath, raw)
	}
	return cleaned, nil
}

func writableContentDir(clean string) string {
	if clean == "/content/drive" {
		return "/content/drive/MyDrive"
	}
	return clean
}

func encodeContentsPath(remotePath string) string {
	trimmed := strings.Trim(remotePath, "/")
	parts := strings.Split(trimmed, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func (s *Service) contentsRequest(ctx context.Context, accountID, sessionName, method, remotePath string, extraQuery url.Values, body any) (*http.Response, error) {
	st, err := s.runner.ReadSessionState(accountID, sessionName)
	if err != nil {
		return nil, err
	}
	settings, _ := s.store.LoadSettings()
	client := config.BuildHTTPClient(settings.ProxyURL, 60*time.Second)

	base := strings.TrimRight(st.URL, "/")
	u := fmt.Sprintf("%s/api/contents/%s", base, encodeContentsPath(remotePath))
	q := url.Values{}
	q.Set("authuser", "0")
	q.Set("colab-runtime-proxy-token", st.Token)
	for k, vals := range extraQuery {
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	u += "?" + q.Encode()

	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return client.Do(req)
}

func (s *Service) ListDir(ctx context.Context, accountID, sessionName, remotePath string) ([]Entry, error) {
	clean, err := SanitizeRemotePath(remotePath)
	if err != nil {
		return nil, err
	}
	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodGet, clean, nil, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("contents API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	var payload struct {
		Type    string `json:"type"`
		Content []struct {
			Name         string `json:"name"`
			Path         string `json:"path"`
			Type         string `json:"type"`
			Size         int64  `json:"size"`
			LastModified string `json:"last_modified"`
		} `json:"content"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(payload.Content))
	for _, item := range payload.Content {
		p := "/" + strings.TrimPrefix(item.Path, "/")
		t := "file"
		if item.Type == "directory" {
			t = "directory"
		}
		entries = append(entries, Entry{
			Name:       item.Name,
			Path:       p,
			Type:       t,
			Size:       item.Size,
			ModifiedAt: item.LastModified,
		})
	}
	return entries, nil
}

func (s *Service) Delete(ctx context.Context, accountID, sessionName, remotePath string) error {
	clean, err := SanitizeRemotePath(remotePath)
	if err != nil {
		return err
	}
	if clean == "/content" {
		return ErrInvalidPath
	}
	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodDelete, clean, nil, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent && resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("delete HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func (s *Service) Mkdir(ctx context.Context, accountID, sessionName, remotePath string) error {
	clean, err := SanitizeRemotePath(remotePath)
	if err != nil {
		return err
	}
	if clean == "/content" {
		return ErrInvalidPath
	}
	clean = writableContentDir(clean)
	if s.bus != nil {
		if client, err := s.bus.GetClient(ctx, accountID, sessionName); err == nil {
			if sess, err := client.NewSession(); err == nil {
				defer sess.Close()
				cmd := "sh -c 'mkdir -p -- \"$1\"' _ " + shellQuote(clean)
				if out, err := sess.CombinedOutput(cmd); err == nil {
					return nil
				} else if len(strings.TrimSpace(string(out))) > 0 {
					return fmt.Errorf("mkdir failed: %s", strings.TrimSpace(string(out)))
				}
			}
		}
	}
	payload := map[string]any{
		"name": path.Base(clean),
		"path": strings.TrimPrefix(clean, "/"),
		"type": "directory",
	}
	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodPut, clean, nil, payload)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("mkdir HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func (s *Service) Move(ctx context.Context, accountID, sessionName, sourcePath, targetDir string) (string, error) {
	cleanSource, err := SanitizeRemotePath(sourcePath)
	if err != nil {
		return "", err
	}
	cleanTargetDir, err := SanitizeRemotePath(targetDir)
	if err != nil {
		return "", err
	}
	if cleanSource == "/content" || cleanSource == "/content/drive" {
		return "", ErrInvalidPath
	}
	cleanTargetDir = writableContentDir(cleanTargetDir)
	if cleanTargetDir == cleanSource || strings.HasPrefix(cleanTargetDir, cleanSource+"/") {
		return "", ErrInvalidPath
	}
	target := path.Join(cleanTargetDir, path.Base(cleanSource))
	if target == cleanSource {
		return target, nil
	}

	if s.bus != nil {
		if client, err := s.bus.GetClient(ctx, accountID, sessionName); err == nil {
			if sess, err := client.NewSession(); err == nil {
				defer sess.Close()
				cmd := "sh -c 'if [ -e \"$2\" ]; then echo destination already exists: \"$2\" >&2; exit 17; fi; mv -- \"$1\" \"$2\"' _ " + shellQuote(cleanSource) + " " + shellQuote(target)
				if out, err := sess.CombinedOutput(cmd); err == nil {
					return target, nil
				} else if len(strings.TrimSpace(string(out))) > 0 {
					return "", fmt.Errorf("move failed: %s", strings.TrimSpace(string(out)))
				}
			}
		}
	}

	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodPatch, cleanSource, nil, map[string]any{
		"path": strings.TrimPrefix(target, "/"),
	})
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("move HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return target, nil
}

func (s *Service) UploadStream(ctx context.Context, accountID, sessionName, remoteDir, filename string, r io.Reader) error {
	safeName := path.Base(filename)
	if safeName == "" || safeName == "." || safeName == "/" {
		return ErrInvalidPath
	}
	cleanDir, err := SanitizeRemotePath(remoteDir)
	if err != nil {
		return err
	}
	cleanDir = writableContentDir(cleanDir)
	target := path.Join(cleanDir, safeName)

	// Prefer streaming over the multiplexed SSH connection (O(1) memory)
	if s.bus != nil {
		if client, err := s.bus.GetClient(ctx, accountID, sessionName); err == nil {
			if sess, err := client.NewSession(); err == nil {
				defer sess.Close()
				stdin, err := sess.StdinPipe()
				if err == nil {
					cmd := "sh -c 'cat > \"$1\"' _ " + shellQuote(target)
					if err := sess.Start(cmd); err == nil {
						_, copyErr := io.Copy(stdin, r)
						_ = stdin.Close()
						waitErr := sess.Wait()
						if copyErr != nil {
							return copyErr
						}
						if waitErr == nil {
							return nil
						}
					}
				}
			}
		}
	}

	// Fallback: Jupyter Contents API base64 PUT
	raw, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	payload := map[string]any{
		"name":    safeName,
		"path":    strings.TrimPrefix(target, "/"),
		"type":    "file",
		"format":  "base64",
		"content": base64.StdEncoding.EncodeToString(raw),
		"chunk":   1,
	}
	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodPut, target, nil, payload)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("upload HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func (s *Service) DownloadStream(ctx context.Context, accountID, sessionName, remotePath string, w io.Writer) (string, error) {
	clean, err := SanitizeRemotePath(remotePath)
	if err != nil {
		return "", err
	}
	filename := path.Base(clean)

	if s.bus != nil {
		if client, err := s.bus.GetClient(ctx, accountID, sessionName); err == nil {
			if sess, err := client.NewSession(); err == nil {
				defer sess.Close()
				stdout, err := sess.StdoutPipe()
				if err == nil {
					cmd := "sh -c 'cat \"$1\"' _ " + shellQuote(clean)
					if err := sess.Start(cmd); err == nil {
						_, copyErr := io.Copy(w, stdout)
						waitErr := sess.Wait()
						if copyErr != nil {
							return filename, copyErr
						}
						if waitErr == nil {
							return filename, nil
						}
					}
				}
			}
		}
	}

	// Fallback: Jupyter Contents API GET
	q := url.Values{}
	q.Set("content", "1")
	resp, err := s.contentsRequest(ctx, accountID, sessionName, http.MethodGet, clean, q, nil)
	if err != nil {
		return filename, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return filename, fmt.Errorf("download HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Type    string `json:"type"`
		Format  string `json:"format"`
		Content any    `json:"content"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return filename, err
	}
	if payload.Type == "directory" {
		return filename, fmt.Errorf("cannot download directory: %s", clean)
	}
	switch payload.Format {
	case "base64":
		b64, _ := payload.Content.(string)
		decoded, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			return filename, err
		}
		_, err = w.Write(decoded)
		return filename, err
	case "json":
		b, _ := json.MarshalIndent(payload.Content, "", "  ")
		_, err := w.Write(b)
		return filename, err
	default:
		str, _ := payload.Content.(string)
		_, err := io.WriteString(w, str)
		return filename, err
	}
}

func (s *Service) Chmod(ctx context.Context, accountID, sessionName, remotePath, mode string) error {
	cleanMode, err := ValidateFileMode(mode)
	if err != nil {
		return err
	}
	if cleanMode == "" {
		return nil
	}
	clean, err := SanitizeRemotePath(remotePath)
	if err != nil {
		return err
	}
	if s.bus == nil {
		return fmt.Errorf("ssh bus unavailable for chmod")
	}
	client, err := s.bus.GetClient(ctx, accountID, sessionName)
	if err != nil {
		return err
	}
	sess, err := client.NewSession()
	if err != nil {
		return err
	}
	defer sess.Close()
	cmd := "sh -c 'chmod " + cleanMode + " \"$1\"' _ " + shellQuote(clean)
	if _, err := sess.CombinedOutput(cmd); err != nil {
		return fmt.Errorf("chmod %s %s failed: %w", cleanMode, clean, err)
	}
	return nil
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}
