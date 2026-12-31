package browserimport

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha1"
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/crypto/pbkdf2"
	_ "modernc.org/sqlite"
)

type Cookie struct {
	URL            string  `json:"url"`
	Name           string  `json:"name"`
	Value          string  `json:"value"`
	Domain         string  `json:"domain"`
	Path           string  `json:"path"`
	Secure         bool    `json:"secure"`
	HttpOnly       bool    `json:"httpOnly"`
	SameSite       string  `json:"sameSite,omitempty"`
	ExpirationDate float64 `json:"expirationDate,omitempty"`
}

func IsAllowedGoogleDomain(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return false
	}
	allowedExact := []string{
		".google.com",
		"google.com",
		"accounts.google.com",
		"colab.research.google.com",
		"drive.google.com",
		".googleusercontent.com",
		"googleusercontent.com",
	}
	for _, a := range allowedExact {
		if h == a {
			return true
		}
	}
	return strings.HasSuffix(h, ".google.com") || strings.HasSuffix(h, ".googleusercontent.com")
}

func ExtractGoogleCookies(profile BrowserProfile) ([]Cookie, error) {
	return extractGoogleCookiesWithKey(profile, getBrowserSafeStorageKey, defaultPBKDF2Iterations())
}

func extractGoogleCookiesWithKey(profile BrowserProfile, keyFn func(browser string) (string, error), iterations int) ([]Cookie, error) {
	tmpDir, err := os.MkdirTemp("", "colab-gui-cookies-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	snapPath := filepath.Join(tmpDir, filepath.Base(profile.CookieDBPath))
	if err := copyFile(profile.CookieDBPath, snapPath); err != nil {
		return nil, fmt.Errorf("snapshot cookie db: %w", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(profile.CookieDBPath + suffix); err == nil {
			_ = copyFile(profile.CookieDBPath+suffix, snapPath+suffix)
		}
	}

	db, err := sql.Open("sqlite", snapPath)
	if err != nil {
		return nil, fmt.Errorf("open cookie snapshot: %w", err)
	}
	defer db.Close()

	if profile.Browser == "firefox" {
		return readFirefoxCookies(db)
	}
	secret, err := keyFn(profile.Browser)
	if err != nil {
		return nil, fmt.Errorf("read %s Safe Storage key: %w", profile.Browser, err)
	}
	aesKey := pbkdf2.Key([]byte(secret), []byte("saltysalt"), iterations, 16, sha1.New)
	return readChromiumCookies(db, aesKey)
}

func readFirefoxCookies(db *sql.DB) ([]Cookie, error) {
	rows, err := db.Query(`SELECT host, name, value, path, isSecure, isHttpOnly, expiry FROM moz_cookies WHERE host LIKE '%google.com' OR host LIKE '%googleusercontent.com'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Cookie, 0)
	for rows.Next() {
		var host, name, val, p string
		var sec, httpOnly int
		var expiry float64
		if err := rows.Scan(&host, &name, &val, &p, &sec, &httpOnly, &expiry); err != nil {
			continue
		}
		if !IsAllowedGoogleDomain(host) || val == "" {
			continue
		}
		scheme := "http"
		if sec != 0 {
			scheme = "https"
		}
		out = append(out, Cookie{
			URL:            scheme + "://" + strings.TrimPrefix(host, ".") + p,
			Name:           name,
			Value:          val,
			Domain:         host,
			Path:           p,
			Secure:         sec != 0,
			HttpOnly:       httpOnly != 0,
			ExpirationDate: expiry,
		})
	}
	return out, nil
}

func readChromiumCookies(db *sql.DB, aesKey []byte) ([]Cookie, error) {
	dbVersion := 0
	_ = db.QueryRow(`SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'version'`).Scan(&dbVersion)

	rows, err := db.Query(`SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, expires_utc FROM cookies WHERE host_key LIKE '%google.com' OR host_key LIKE '%googleusercontent.com'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Cookie, 0)
	for rows.Next() {
		var host, name, plainVal, p string
		var encVal []byte
		var sec, httpOnly int
		var expiresUTC int64
		if err := rows.Scan(&host, &name, &plainVal, &encVal, &p, &sec, &httpOnly, &expiresUTC); err != nil {
			continue
		}
		if !IsAllowedGoogleDomain(host) {
			continue
		}
		val := plainVal
		if val == "" && len(encVal) > 0 {
			dec, err := decryptChromiumValue(encVal, aesKey, dbVersion >= 24)
			if err != nil {
				// Skip malformed/unreadable rows without aborting the batch
				continue
			}
			val = dec
		}
		if val == "" {
			continue
		}
		var expSec float64
		if expiresUTC > 0 {
			// Chromium epoch starts 1601-01-01 in microseconds
			expSec = float64(expiresUTC)/1_000_000.0 - 11644473600.0
			if expSec < 0 {
				expSec = 0
			}
		}
		scheme := "http"
		if sec != 0 {
			scheme = "https"
		}
		out = append(out, Cookie{
			URL:            scheme + "://" + strings.TrimPrefix(host, ".") + p,
			Name:           name,
			Value:          val,
			Domain:         host,
			Path:           p,
			Secure:         sec != 0,
			HttpOnly:       httpOnly != 0,
			ExpirationDate: expSec,
		})
	}
	return out, nil
}

func decryptChromiumValue(enc []byte, aesKey []byte, stripHostHash bool) (string, error) {
	if len(enc) < 3+aes.BlockSize {
		return "", fmt.Errorf("encrypted cookie too short")
	}
	prefix := string(enc[:3])
	if prefix != "v10" && prefix != "v11" {
		return "", fmt.Errorf("unsupported cookie prefix %q", prefix)
	}
	ciphertext := enc[3:]
	if len(ciphertext)%aes.BlockSize != 0 {
		return "", fmt.Errorf("invalid ciphertext block length")
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return "", err
	}
	iv := []byte("                ") // 16 ASCII spaces
	plaintext := make([]byte, len(ciphertext))
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(plaintext, ciphertext)

	// Remove PKCS#7 padding
	if len(plaintext) == 0 {
		return "", fmt.Errorf("empty decrypted plaintext")
	}
	padLen := int(plaintext[len(plaintext)-1])
	if padLen == 0 || padLen > aes.BlockSize || padLen > len(plaintext) {
		return "", fmt.Errorf("invalid pkcs7 padding")
	}
	for i := len(plaintext) - padLen; i < len(plaintext); i++ {
		if plaintext[i] != byte(padLen) {
			return "", fmt.Errorf("corrupt pkcs7 padding")
		}
	}
	unpadded := plaintext[:len(plaintext)-padLen]
	if stripHostHash && len(unpadded) > 32 {
		unpadded = unpadded[32:]
	}
	return string(unpadded), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}
