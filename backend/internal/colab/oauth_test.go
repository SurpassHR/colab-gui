package colab

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

func TestOAuthStartAndCompleteWritesPrivateADC(t *testing.T) {
	var gotVerifier string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse token form: %v", err)
			}
			gotVerifier = r.FormValue("code_verifier")
			_ = json.NewEncoder(w).Encode(map[string]string{
				"access_token":  "tok-123",
				"refresh_token": "ref-456",
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]string{
				"email": "alice@example.com",
				"name":  "Alice",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	mgr := NewOAuthManager(store, func() (string, error) { return "/bin/false", nil })
	mgr.userInfoURL = srv.URL + "/userinfo"
	mgr.extractConfig = func(string) (OAuthClientConfig, error) {
		return OAuthClientConfig{
			ClientID:     "cid",
			ClientSecret: "csec",
			AuthURI:      "https://accounts.google.com/o/oauth2/auth",
			TokenURI:     srv.URL + "/token",
		}, nil
	}

	draftID, authURL, err := mgr.StartAuth()
	if err != nil {
		t.Fatalf("StartAuth failed: %v", err)
	}
	if draftID == "" || authURL == "" {
		t.Fatalf("empty draft or authURL")
	}
	parsed, err := url.Parse(authURL)
	if err != nil {
		t.Fatalf("invalid authURL: %v", err)
	}
	q := parsed.Query()
	challenge := q.Get("code_challenge")
	if challenge == "" || q.Get("code_challenge_method") != "S256" || q.Get("state") == "" {
		t.Fatalf("missing PKCE/state params in authURL: %s", authURL)
	}

	acct, err := mgr.CompleteAuth(context.Background(), draftID, "sample-code")
	if err != nil {
		t.Fatalf("CompleteAuth failed: %v", err)
	}
	if acct.ID != draftID {
		t.Fatalf("expected acct.ID=%s to match draftID, got %s", draftID, acct.ID)
	}
	if gotVerifier == "" {
		t.Fatalf("expected non-empty code_verifier sent to token endpoint")
	}
	sum := sha256.Sum256([]byte(gotVerifier))
	if base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
		t.Fatalf("code_verifier digest does not match code_challenge")
	}
	if acct.Email != "alice@example.com" {
		t.Fatalf("unexpected email: %s", acct.Email)
	}
	adcBytes, err := os.ReadFile(store.ADCPath(acct.ID))
	if err != nil {
		t.Fatalf("read adc.json failed: %v", err)
	}
	var adc map[string]string
	if err := json.Unmarshal(adcBytes, &adc); err != nil {
		t.Fatal(err)
	}
	if adc["type"] != "authorized_user" || adc["quota_project_id"] != "colab-cli" || adc["refresh_token"] != "ref-456" {
		t.Fatalf("unexpected adc contents: %+v", adc)
	}
}
