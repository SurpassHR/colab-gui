package browserimport

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type BrowserProfile struct {
	ID               string `json:"id"`
	Browser          string `json:"browser"`
	ProfileName      string `json:"profileName"`
	ProfileDirectory string `json:"profileDirectory,omitempty"`
	EmailHint        string `json:"emailHint"`
	CookieDBPath     string `json:"-"`
}

func makeProfileID(browser, dbPath string) string {
	h := sha1.Sum([]byte(browser + "::" + dbPath))
	return "prof-" + browser + "-" + hex.EncodeToString(h[:4])
}

func ScanProfiles() ([]BrowserProfile, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	var out []BrowserProfile
	type rootSpec struct {
		browser string
		dir     string
	}
	var chromiumRoots []rootSpec
	var firefoxRoots []string

	if runtime.GOOS == "darwin" {
		appSup := filepath.Join(home, "Library", "Application Support")
		chromiumRoots = []rootSpec{
			{"chrome", filepath.Join(appSup, "Google", "Chrome")},
			{"chromium", filepath.Join(appSup, "Chromium")},
			{"brave", filepath.Join(appSup, "BraveSoftware", "Brave-Browser")},
			{"edge", filepath.Join(appSup, "Microsoft Edge")},
		}
		firefoxRoots = []string{filepath.Join(appSup, "Firefox", "Profiles")}
	} else {
		cfg := filepath.Join(home, ".config")
		chromiumRoots = []rootSpec{
			{"chrome", filepath.Join(cfg, "google-chrome")},
			{"chromium", filepath.Join(cfg, "chromium")},
			{"brave", filepath.Join(cfg, "BraveSoftware", "Brave-Browser")},
			{"edge", filepath.Join(cfg, "microsoft-edge")},
		}
		firefoxRoots = []string{
			filepath.Join(home, ".mozilla", "firefox"),
		}
	}

	for _, spec := range chromiumRoots {
		out = append(out, scanChromiumRoot(spec.browser, spec.dir)...)
	}
	for _, dir := range firefoxRoots {
		out = append(out, scanFirefoxRoot(dir)...)
	}
	return out, nil
}

func scanChromiumRoot(browser, rootDir string) []BrowserProfile {
	var results []BrowserProfile
	infoCache := map[string]struct {
		Name     string `json:"name"`
		UserName string `json:"user_name"`
	}{}

	if raw, err := os.ReadFile(filepath.Join(rootDir, "Local State")); err == nil {
		var ls struct {
			Profile struct {
				InfoCache map[string]struct {
					Name     string `json:"name"`
					UserName string `json:"user_name"`
				} `json:"info_cache"`
			} `json:"profile"`
		}
		if json.Unmarshal(raw, &ls) == nil && ls.Profile.InfoCache != nil {
			infoCache = ls.Profile.InfoCache
		}
	}

	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return results
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		dirName := e.Name()
		if dirName != "Default" && !strings.HasPrefix(dirName, "Profile ") {
			continue
		}
		cookiePath := filepath.Join(rootDir, dirName, "Cookies")
		if _, err := os.Stat(cookiePath); err != nil {
			alt := filepath.Join(rootDir, dirName, "Network", "Cookies")
			if _, err2 := os.Stat(alt); err2 != nil {
				continue
			}
			cookiePath = alt
		}
		meta := infoCache[dirName]
		profileName := meta.Name
		if profileName == "" {
			profileName = dirName
		}
		results = append(results, BrowserProfile{
			ID:               makeProfileID(browser, cookiePath),
			Browser:          browser,
			ProfileName:      profileName,
			ProfileDirectory: dirName,
			EmailHint:        meta.UserName,
			CookieDBPath:     cookiePath,
		})
	}
	return results
}

func scanFirefoxRoot(rootDir string) []BrowserProfile {
	var results []BrowserProfile
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return results
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		cookiePath := filepath.Join(rootDir, e.Name(), "cookies.sqlite")
		if _, err := os.Stat(cookiePath); err != nil {
			continue
		}
		name := e.Name()
		if idx := strings.Index(name, "."); idx >= 0 && idx+1 < len(name) {
			name = name[idx+1:]
		}
		results = append(results, BrowserProfile{
			ID:           makeProfileID("firefox", cookiePath),
			Browser:      "firefox",
			ProfileName:  name,
			EmailHint:    "",
			CookieDBPath: cookiePath,
		})
	}
	return results
}
