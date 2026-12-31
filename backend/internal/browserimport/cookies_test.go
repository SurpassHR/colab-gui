package browserimport

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha1"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/crypto/pbkdf2"
	_ "modernc.org/sqlite"
)

func TestScanChromiumLocalStateExtractsProfileEmailHint(t *testing.T) {
	root := t.TempDir()
	ls, _ := json.Marshal(map[string]any{
		"profile": map[string]any{
			"info_cache": map[string]any{
				"Default":   map[string]string{"name": "Personal", "user_name": "alice@gmail.com"},
				"Profile 1": map[string]string{"name": "Lab", "user_name": "bob@gmail.com"},
			},
		},
	})
	if err := os.WriteFile(filepath.Join(root, "Local State"), ls, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, sub := range []string{"Default", "Profile 1"} {
		d := filepath.Join(root, sub)
		_ = os.MkdirAll(d, 0o700)
		_ = os.WriteFile(filepath.Join(d, "Cookies"), []byte("sqlite"), 0o600)
	}
	profiles := scanChromiumRoot("chrome", root)
	if len(profiles) != 2 {
		t.Fatalf("expected 2 profiles, got %d", len(profiles))
	}
	emails := map[string]bool{}
	for _, p := range profiles {
		emails[p.EmailHint] = true
	}
	if !emails["alice@gmail.com"] || !emails["bob@gmail.com"] {
		t.Fatalf("missing expected email hints: %+v", profiles)
	}
}

func encryptTestV10(secret, plain string, iterations int) []byte {
	key := pbkdf2.Key([]byte(secret), []byte("saltysalt"), iterations, 16, sha1.New)
	pad := aes.BlockSize - (len(plain) % aes.BlockSize)
	data := append([]byte(plain), bytes.Repeat([]byte{byte(pad)}, pad)...)
	block, _ := aes.NewCipher(key)
	ct := make([]byte, len(data))
	cipher.NewCBCEncrypter(block, []byte("                ")).CryptBlocks(ct, data)
	return append([]byte("v10"), ct...)
}

func TestCookieExtractLockedDBAndDomainFilter(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "Cookies")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	_, err = db.Exec(`
		CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
		INSERT INTO meta VALUES ('version', '20');
		CREATE TABLE cookies (
			host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB,
			path TEXT, is_secure INTEGER, is_httponly INTEGER, expires_utc INTEGER
		);
	`)
	if err != nil {
		t.Fatal(err)
	}
	encGoogle := encryptTestV10("test-secret", "sid-ok", 10)
	_, err = db.Exec(`INSERT INTO cookies VALUES ('.google.com', 'SID', '', ?, '/', 1, 1, 0)`, encGoogle)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = db.Exec(`INSERT INTO cookies VALUES ('accounts.google.com', 'LSID', 'lsid-plain', X'', '/', 1, 1, 0)`)
	_, _ = db.Exec(`INSERT INTO cookies VALUES ('bank.example.com', 'BANK', 'secret', X'', '/', 1, 1, 0)`)
	_, _ = db.Exec(`INSERT INTO cookies VALUES ('.google.com', 'BROKEN', '', ?, '/', 1, 1, 0)`, []byte("v10bad"))

	// Hold an open write transaction lock while extracting from snapshot
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()

	profile := BrowserProfile{ID: "p1", Browser: "chrome", ProfileName: "Test", CookieDBPath: dbPath}
	cookies, err := extractGoogleCookiesWithKey(profile, func(string) (string, error) {
		return "test-secret", nil
	}, 10)
	if err != nil {
		t.Fatalf("extractGoogleCookiesWithKey failed: %v", err)
	}
	if len(cookies) != 2 {
		t.Fatalf("expected exactly 2 valid Google cookies, got %d: %+v", len(cookies), cookies)
	}
	for _, c := range cookies {
		if c.Domain == "bank.example.com" {
			t.Fatalf("non-Google cookie leaked: %+v", c)
		}
	}
}
