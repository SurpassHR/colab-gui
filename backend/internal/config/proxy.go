package config

import (
	"net/http"
	"net/url"
	"strings"
	"time"
)

func BuildHTTPClient(proxyOverride string, timeout time.Duration) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	trimmed := strings.TrimSpace(proxyOverride)
	if trimmed != "" {
		if parsed, err := url.Parse(trimmed); err == nil {
			tr.Proxy = http.ProxyURL(parsed)
		}
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}
}

func BuildSubprocessEnv(baseEnv []string, adcPath string, proxyOverride string) []string {
	skip := map[string]bool{
		"GOOGLE_APPLICATION_CREDENTIALS": true,
		"CURL_CA_BUNDLE":                 true,
		"NO_COLOR":                       true,
		"TERM":                           true,
	}
	trimmedProxy := strings.TrimSpace(proxyOverride)
	if trimmedProxy != "" {
		skip["HTTP_PROXY"] = true
		skip["HTTPS_PROXY"] = true
		skip["ALL_PROXY"] = true
		skip["http_proxy"] = true
		skip["https_proxy"] = true
		skip["all_proxy"] = true
	}

	out := make([]string, 0, len(baseEnv)+8)
	for _, kv := range baseEnv {
		key, _, ok := strings.Cut(kv, "=")
		if ok && skip[key] {
			continue
		}
		out = append(out, kv)
	}

	out = append(out, "NO_COLOR=1", "TERM=dumb")

	if adcPath != "" {
		out = append(out, "GOOGLE_APPLICATION_CREDENTIALS="+adcPath)
	}
	if trimmedProxy != "" {
		out = append(out,
			"HTTP_PROXY="+trimmedProxy,
			"HTTPS_PROXY="+trimmedProxy,
			"ALL_PROXY="+trimmedProxy,
			"http_proxy="+trimmedProxy,
			"https_proxy="+trimmedProxy,
			"all_proxy="+trimmedProxy,
		)
	}
	return out
}

func HasActiveProxy(env []string, proxyOverride string) bool {
	if strings.TrimSpace(proxyOverride) != "" {
		return true
	}
	for _, kv := range env {
		key, val, ok := strings.Cut(kv, "=")
		if !ok || strings.TrimSpace(val) == "" {
			continue
		}
		switch key {
		case "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy":
			return true
		}
	}
	return false
}
