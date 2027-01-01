package deploy

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/xmsthc/colab-gui/backend/internal/templates"
)

var (
	placeholderRe = regexp.MustCompile(`\{\{\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*\}\}`)
	envKeyRe      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

type renderVars struct {
	mountPath    string
	driveRoot    string
	sessionName  string
	accountID    string
	templateID   string
	publicParams map[string]string
	secretKeys   map[string]bool
}

type resolvedParams struct {
	publicParams  map[string]any
	publicStrings map[string]string
	secretEnv     map[string]string
	secretValues  []string
	secretKeys    map[string]bool
}

func resolveParams(tpl templates.Template, input map[string]any) (resolvedParams, error) {
	res := resolvedParams{
		publicParams:  make(map[string]any),
		publicStrings: make(map[string]string),
		secretEnv:     make(map[string]string),
		secretKeys:    make(map[string]bool),
	}
	declared := make(map[string]templates.TemplateParam, len(tpl.Params))
	for _, p := range tpl.Params {
		declared[p.Key] = p
		if p.Type == "secret" {
			res.secretKeys[p.Key] = true
		}
	}
	for k := range input {
		if _, ok := declared[k]; !ok {
			return resolvedParams{}, fmt.Errorf("%w: unknown param %q", ErrInvalidParams, k)
		}
	}

	for _, p := range tpl.Params {
		val, provided := input[p.Key]
		if !provided || val == nil {
			if p.Type != "secret" && p.Default != nil {
				val = p.Default
				provided = true
			}
		}
		if !provided || val == nil {
			if p.Required {
				return resolvedParams{}, fmt.Errorf("%w: required param %s is missing", ErrInvalidParams, p.Key)
			}
			continue
		}

		switch p.Type {
		case "string":
			s, ok := val.(string)
			if !ok {
				return resolvedParams{}, fmt.Errorf("%w: param %s must be a string", ErrInvalidParams, p.Key)
			}
			if p.Required && strings.TrimSpace(s) == "" {
				return resolvedParams{}, fmt.Errorf("%w: required param %s is empty", ErrInvalidParams, p.Key)
			}
			res.publicParams[p.Key] = s
			res.publicStrings[p.Key] = s
		case "secret":
			s, ok := val.(string)
			if !ok {
				return resolvedParams{}, fmt.Errorf("%w: param %s must be a string", ErrInvalidParams, p.Key)
			}
			if p.Required && s == "" {
				return resolvedParams{}, fmt.Errorf("%w: required secret param %s is empty", ErrInvalidParams, p.Key)
			}
			res.secretEnv[p.Key] = s
			if s != "" {
				res.secretValues = append(res.secretValues, s)
			}
		case "number":
			formatted, normalized, ok := normalizeNumber(val)
			if !ok {
				return resolvedParams{}, fmt.Errorf("%w: param %s must be a number", ErrInvalidParams, p.Key)
			}
			res.publicParams[p.Key] = normalized
			res.publicStrings[p.Key] = formatted
		case "boolean":
			b, ok := val.(bool)
			if !ok {
				return resolvedParams{}, fmt.Errorf("%w: param %s must be a boolean", ErrInvalidParams, p.Key)
			}
			res.publicParams[p.Key] = b
			res.publicStrings[p.Key] = strconv.FormatBool(b)
		default:
			return resolvedParams{}, fmt.Errorf("%w: unsupported param type %q for %s", ErrInvalidParams, p.Type, p.Key)
		}
	}
	return res, nil
}

func normalizeNumber(val any) (formatted string, normalized any, ok bool) {
	switch v := val.(type) {
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64), v, true
	case float32:
		f := float64(v)
		return strconv.FormatFloat(f, 'f', -1, 32), f, true
	case int:
		return strconv.Itoa(v), v, true
	case int32:
		return strconv.FormatInt(int64(v), 10), v, true
	case int64:
		return strconv.FormatInt(v, 10), v, true
	case uint:
		return strconv.FormatUint(uint64(v), 10), v, true
	case uint32:
		return strconv.FormatUint(uint64(v), 10), v, true
	case uint64:
		return strconv.FormatUint(v, 10), v, true
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return strconv.FormatInt(i, 10), i, true
		}
		if f, err := v.Float64(); err == nil {
			return strconv.FormatFloat(f, 'f', -1, 64), f, true
		}
		return "", nil, false
	default:
		return "", nil, false
	}
}

func renderString(input string, vars renderVars) (string, error) {
	var renderErr error
	out := placeholderRe.ReplaceAllStringFunc(input, func(match string) string {
		if renderErr != nil {
			return match
		}
		sub := placeholderRe.FindStringSubmatch(match)
		if len(sub) < 2 {
			return match
		}
		key := sub[1]
		switch key {
		case "mountPath":
			return vars.mountPath
		case "driveRoot":
			return vars.driveRoot
		case "sessionName":
			return vars.sessionName
		case "accountId":
			return vars.accountID
		case "templateId":
			return vars.templateID
		default:
			if strings.HasPrefix(key, "param.") {
				paramKey := strings.TrimPrefix(key, "param.")
				if vars.secretKeys[paramKey] {
					renderErr = fmt.Errorf("%w: secret param %s cannot be interpolated", ErrInvalidParams, paramKey)
					return match
				}
				return vars.publicParams[paramKey]
			}
			return match
		}
	})
	if renderErr != nil {
		return "", renderErr
	}
	return out, nil
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'"
}

func buildEnvPreamble(staticEnv map[string]string, publicStrings, secretEnv map[string]string, vars renderVars) (string, error) {
	merged := make(map[string]string, len(staticEnv)+len(publicStrings)+len(secretEnv))
	for k, v := range staticEnv {
		rendered, err := renderString(v, vars)
		if err != nil {
			return "", err
		}
		merged[k] = rendered
	}
	for k, v := range publicStrings {
		merged[k] = v
	}
	for k, v := range secretEnv {
		merged[k] = v
	}
	if len(merged) == 0 {
		return "", nil
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	lines := make([]string, 0, len(keys))
	for _, k := range keys {
		if !envKeyRe.MatchString(k) {
			return "", fmt.Errorf("%w: invalid env key %q", ErrInvalidParams, k)
		}
		lines = append(lines, fmt.Sprintf("export %s=%s", k, shellQuote(merged[k])))
	}
	return strings.Join(lines, "\n"), nil
}
