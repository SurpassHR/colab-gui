//go:build darwin

package browserimport

import (
	"fmt"
	"os/exec"
	"strings"
)

func defaultPBKDF2Iterations() int { return 1003 }

func getBrowserSafeStorageKey(browser string) (string, error) {
	serviceMap := map[string]string{
		"chrome":   "Chrome Safe Storage",
		"chromium": "Chromium Safe Storage",
		"brave":    "Brave Safe Storage",
		"edge":     "Microsoft Edge Safe Storage",
	}
	service, ok := serviceMap[browser]
	if !ok {
		return "", fmt.Errorf("unsupported browser %q", browser)
	}
	out, err := exec.Command("security", "find-generic-password", "-w", "-s", service).Output()
	if err != nil {
		return "", fmt.Errorf("keychain lookup %q failed (user denied or missing): %w", service, err)
	}
	return strings.TrimSpace(string(out)), nil
}
