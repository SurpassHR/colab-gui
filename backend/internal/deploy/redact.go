package deploy

import (
	"sort"
	"strings"
	"sync"
)

const minRedactedSecretLen = 4

type secretRedactor struct {
	mu      sync.RWMutex
	secrets []string
}

func newSecretRedactor(values []string) *secretRedactor {
	seen := make(map[string]struct{}, len(values))
	filtered := make([]string, 0, len(values))
	for _, v := range values {
		if len(v) < minRedactedSecretLen {
			continue
		}
		if _, exists := seen[v]; exists {
			continue
		}
		seen[v] = struct{}{}
		filtered = append(filtered, v)
	}
	// Replace longer secrets first so overlapping values do not leave fragments.
	sort.Slice(filtered, func(i, j int) bool {
		if len(filtered[i]) != len(filtered[j]) {
			return len(filtered[i]) > len(filtered[j])
		}
		return filtered[i] < filtered[j]
	})
	return &secretRedactor{secrets: filtered}
}

func (r *secretRedactor) redact(s string) string {
	r.mu.RLock()
	secrets := r.secrets
	r.mu.RUnlock()
	if len(secrets) == 0 || s == "" {
		return s
	}
	out := s
	for _, sec := range secrets {
		if strings.Contains(out, sec) {
			out = strings.ReplaceAll(out, sec, "***")
		}
	}
	return out
}

func (r *secretRedactor) redactBytes(p []byte) []byte {
	if len(p) == 0 {
		return nil
	}
	r.mu.RLock()
	hasSecrets := len(r.secrets) > 0
	r.mu.RUnlock()
	if !hasSecrets {
		out := make([]byte, len(p))
		copy(out, p)
		return out
	}
	return []byte(r.redact(string(p)))
}

func (r *secretRedactor) clear() {
	r.mu.Lock()
	r.secrets = nil
	r.mu.Unlock()
}
