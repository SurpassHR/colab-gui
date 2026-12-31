//go:build !darwin

package browserimport

import (
	"os/exec"
	"strings"
)

func defaultPBKDF2Iterations() int { return 1 }

func getBrowserSafeStorageKey(browser string) (string, error) {
	appMap := map[string]string{
		"chrome":   "chrome",
		"chromium": "chromium",
		"brave":    "brave",
		"edge":     "microsoft-edge",
	}
	app := appMap[browser]
	if app != "" {
		if out, err := exec.Command("secret-tool", "lookup", "application", app).Output(); err == nil {
			if s := strings.TrimSpace(string(out)); s != "" {
				return s, nil
			}
		}
	}
	// Chromium v10 fallback key when OS keyring is unused
	return "peanuts", nil
}
