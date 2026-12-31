package colab

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const (
	defaultRedirectURI = "https://sdk.cloud.google.com/applicationdefaultauthcode.html"
	defaultUserInfoURL = "https://www.googleapis.com/oauth2/v2/userinfo"
)

var publicScopes = []string{
	"openid",
	"https://www.googleapis.com/auth/userinfo.profile",
	"https://www.googleapis.com/auth/userinfo.email",
	"https://www.googleapis.com/auth/cloud-platform",
	"https://www.googleapis.com/auth/colaboratory",
	"https://www.googleapis.com/auth/drive.file",
}

type OAuthClientConfig struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	AuthURI      string `json:"auth_uri"`
	TokenURI     string `json:"token_uri"`
}

type oauthDraft struct {
	ID           string
	CodeVerifier string
	Config       OAuthClientConfig
	CreatedAt    time.Time
}

type OAuthManager struct {
	store          *config.Store
	resolveColab   func() (string, error)
	userInfoURL    string
	redirectURI    string
	mu             sync.Mutex
	drafts         map[string]oauthDraft
	cachedClient   *OAuthClientConfig
	extractConfig  func(colabBin string) (OAuthClientConfig, error)
}

func NewOAuthManager(store *config.Store, resolveColab func() (string, error)) *OAuthManager {
	return &OAuthManager{
		store:         store,
		resolveColab:  resolveColab,
		userInfoURL:   defaultUserInfoURL,
		redirectURI:   defaultRedirectURI,
		drafts:        make(map[string]oauthDraft),
		extractConfig: ExtractOAuthConfigFromColab,
	}
}

func ExtractOAuthConfigFromColab(colabBin string) (OAuthClientConfig, error) {
	pyBin, pyArgs := pythonFromShebang(colabBin)
	script := "from importlib import resources; print(resources.files('colab_cli').joinpath('oauth_config.json').read_text())"
	args := append(pyArgs, "-c", script)
	cmd := exec.Command(pyBin, args...)
	out, err := cmd.Output()
	if err != nil {
		return OAuthClientConfig{}, fmt.Errorf("read colab_cli oauth_config.json via %s: %w", pyBin, err)
	}
	var wrapped struct {
		Installed OAuthClientConfig `json:"installed"`
	}
	if err := json.Unmarshal(out, &wrapped); err != nil {
		return OAuthClientConfig{}, fmt.Errorf("parse oauth_config.json: %w", err)
	}
	if wrapped.Installed.ClientID == "" || wrapped.Installed.TokenURI == "" {
		return OAuthClientConfig{}, fmt.Errorf("incomplete oauth_config.json in colab_cli")
	}
	if wrapped.Installed.AuthURI == "" {
		wrapped.Installed.AuthURI = "https://accounts.google.com/o/oauth2/auth"
	}
	return wrapped.Installed, nil
}

func pythonFromShebang(binPath string) (string, []string) {
	resolved := binPath
	if r, err := filepath.EvalSymlinks(binPath); err == nil {
		resolved = r
	}
	f, err := os.Open(resolved)
	if err != nil {
		return "python3", nil
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	line, err := reader.ReadString('\n')
	if err != nil && !strings.HasPrefix(line, "#!") {
		return "python3", nil
	}
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "#!") {
		return "python3", nil
	}
	parts := strings.Fields(strings.TrimPrefix(line, "#!"))
	if len(parts) == 0 {
		return "python3", nil
	}
	return parts[0], parts[1:]
}

func (m *OAuthManager) loadClientConfig() (OAuthClientConfig, error) {
	m.mu.Lock()
	if m.cachedClient != nil {
		cfg := *m.cachedClient
		m.mu.Unlock()
		return cfg, nil
	}
	m.mu.Unlock()

	bin, err := m.resolveColab()
	if err != nil {
		return OAuthClientConfig{}, err
	}
	cfg, err := m.extractConfig(bin)
	if err != nil {
		return OAuthClientConfig{}, err
	}
	m.mu.Lock()
	m.cachedClient = &cfg
	m.mu.Unlock()
	return cfg, nil
}

func (m *OAuthManager) StartAuth() (string, string, error) {
	cfg, err := m.loadClientConfig()
	if err != nil {
		return "", "", err
	}
	draftID := config.NewAccountID()

	vBytes := make([]byte, 32)
	_, _ = rand.Read(vBytes)
	verifier := base64.RawURLEncoding.EncodeToString(vBytes)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	sBytes := make([]byte, 16)
	_, _ = rand.Read(sBytes)
	state := base64.RawURLEncoding.EncodeToString(sBytes)

	q := url.Values{}
	q.Set("response_type", "code")
	q.Set("client_id", cfg.ClientID)
	q.Set("redirect_uri", m.redirectURI)
	q.Set("scope", strings.Join(publicScopes, " "))
	q.Set("prompt", "consent")
	q.Set("access_type", "offline")
	q.Set("token_usage", "remote")
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	q.Set("state", state)

	authURL := cfg.AuthURI + "?" + q.Encode()

	m.mu.Lock()
	m.drafts[draftID] = oauthDraft{
		ID:           draftID,
		CodeVerifier: verifier,
		Config:       cfg,
		CreatedAt:    time.Now(),
	}
	m.mu.Unlock()
	return draftID, authURL, nil
}

type AuthBinding struct {
	Browser                 string
	BrowserProfileDirectory string
}

func (m *OAuthManager) CompleteAuth(ctx context.Context, draftID, code string, binding ...AuthBinding) (config.Account, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return config.Account{}, fmt.Errorf("authorization code is required")
	}
	m.mu.Lock()
	draft, ok := m.drafts[draftID]
	if ok {
		delete(m.drafts, draftID)
	}
	m.mu.Unlock()
	if !ok {
		return config.Account{}, fmt.Errorf("unknown or expired auth draft %q", draftID)
	}

	settings, _ := m.store.LoadSettings()
	httpClient := config.BuildHTTPClient(settings.ProxyURL, 30*time.Second)

	form := url.Values{}
	form.Set("code", code)
	form.Set("code_verifier", draft.CodeVerifier)
	form.Set("client_id", draft.Config.ClientID)
	form.Set("client_secret", draft.Config.ClientSecret)
	form.Set("redirect_uri", m.redirectURI)
	form.Set("grant_type", "authorization_code")

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, draft.Config.TokenURI, strings.NewReader(form.Encode()))
	if err != nil {
		return config.Account{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := httpClient.Do(req)
	if err != nil {
		return config.Account{}, fmt.Errorf("exchange authorization code: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return config.Account{}, fmt.Errorf("token exchange failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var tokenResp struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(body, &tokenResp); err != nil {
		return config.Account{}, fmt.Errorf("parse token response: %w", err)
	}
	if tokenResp.RefreshToken == "" {
		return config.Account{}, fmt.Errorf("google did not return refresh_token; re-authorize with consent prompt")
	}

	uReq, err := http.NewRequestWithContext(ctx, http.MethodGet, m.userInfoURL, nil)
	if err != nil {
		return config.Account{}, err
	}
	uReq.Header.Set("Authorization", "Bearer "+tokenResp.AccessToken)
	uResp, err := httpClient.Do(uReq)
	if err != nil {
		return config.Account{}, fmt.Errorf("fetch userinfo: %w", err)
	}
	defer uResp.Body.Close()
	uBody, _ := io.ReadAll(io.LimitReader(uResp.Body, 1<<20))
	if uResp.StatusCode != http.StatusOK {
		return config.Account{}, fmt.Errorf("userinfo request failed (HTTP %d)", uResp.StatusCode)
	}
	var userInfo struct {
		Email   string `json:"email"`
		Name    string `json:"name"`
		Picture string `json:"picture"`
	}
	if err := json.Unmarshal(uBody, &userInfo); err != nil || userInfo.Email == "" {
		return config.Account{}, fmt.Errorf("invalid userinfo response")
	}

	var b AuthBinding
	if len(binding) > 0 {
		b = binding[0]
	}
	acct := config.Account{
		ID:                      draft.ID,
		Email:                   userInfo.Email,
		DisplayName:             userInfo.Name,
		AvatarURL:               userInfo.Picture,
		Browser:                 strings.TrimSpace(b.Browser),
		BrowserProfileDirectory: strings.TrimSpace(b.BrowserProfileDirectory),
		CreatedAt:               time.Now().UTC(),
	}
	if acct.DisplayName == "" {
		acct.DisplayName = userInfo.Email
	}
	if err := m.store.SaveAccount(acct); err != nil {
		return config.Account{}, err
	}

	// Re-fetch persisted ID in case email already existed
	if accounts, err := m.store.ListAccounts(); err == nil {
		for _, a := range accounts {
			if a.Email == acct.Email {
				acct = a
				break
			}
		}
	}

	adc := map[string]string{
		"type":             "authorized_user",
		"client_id":        draft.Config.ClientID,
		"client_secret":    draft.Config.ClientSecret,
		"refresh_token":    tokenResp.RefreshToken,
		"quota_project_id": "colab-cli",
	}
	adcBytes, err := json.MarshalIndent(adc, "", "  ")
	if err != nil {
		return config.Account{}, err
	}
	if err := config.WriteFilePrivate(m.store.ADCPath(acct.ID), adcBytes); err != nil {
		return config.Account{}, err
	}
	return acct, nil
}
