package colab

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type UsageInfo struct {
	PaidComputeUnitsBalance float64    `json:"paidComputeUnitsBalance"`
	ConsumptionRateHourly   float64    `json:"consumptionRateHourly"`
	AssignmentsCount        int        `json:"assignmentsCount"`
	EstimatedHoursRemaining *float64   `json:"estimatedHoursRemaining,omitempty"`
	Tier                    string     `json:"tier,omitempty"`
	TierLabel               string     `json:"tierLabel,omitempty"`
	EligibleGpus            []string   `json:"eligibleGpus,omitempty"`
	IneligibleGpus          []string   `json:"ineligibleGpus,omitempty"`
	EligibleTpus            []string   `json:"eligibleTpus,omitempty"`
	IneligibleTpus          []string   `json:"ineligibleTpus,omitempty"`
	FreeQuotaRemaining      *int64     `json:"freeQuotaRemaining,omitempty"`
	FreeQuotaRefillAt       *time.Time `json:"freeQuotaRefillAt,omitempty"`
	FetchedAt               time.Time  `json:"fetchedAt"`
}

var (
	reBalance     = regexp.MustCompile(`(?i)current\s+balance:\s*([0-9]+(?:\.[0-9]+)?)`)
	reRate        = regexp.MustCompile(`(?i)usage\s+rate:\s*([0-9]+(?:\.[0-9]+)?)`)
	reAssignments = regexp.MustCompile(`(?i)active\s+assignments:\s*([0-9]+)`)
)

func ParseUsageOutput(raw string, fetchedAt time.Time) (UsageInfo, error) {
	info := UsageInfo{FetchedAt: fetchedAt}
	bm := reBalance.FindStringSubmatch(raw)
	rm := reRate.FindStringSubmatch(raw)
	am := reAssignments.FindStringSubmatch(raw)
	if len(bm) < 2 && len(rm) < 2 {
		return UsageInfo{}, fmt.Errorf("could not parse colab usage output: %s", raw)
	}
	if len(bm) >= 2 {
		if v, err := strconv.ParseFloat(bm[1], 64); err == nil {
			info.PaidComputeUnitsBalance = v
		}
	}
	if len(rm) >= 2 {
		if v, err := strconv.ParseFloat(rm[1], 64); err == nil {
			info.ConsumptionRateHourly = v
		}
	}
	if len(am) >= 2 {
		if v, err := strconv.Atoi(am[1]); err == nil {
			info.AssignmentsCount = v
		}
	}
	if info.ConsumptionRateHourly > 0 {
		est := math.Round((info.PaidComputeUnitsBalance/info.ConsumptionRateHourly)*10) / 10
		info.EstimatedHoursRemaining = &est
	}
	return info, nil
}

type rawCcuInfo struct {
	CurrentBalance        *float64 `json:"currentBalance"`
	PaidComputeUnits      *float64 `json:"paidComputeUnitsBalance"`
	ConsumptionRateHourly float64  `json:"consumptionRateHourly"`
	AssignmentsCount      int      `json:"assignmentsCount"`
	EligibleGpus          []string `json:"eligibleGpus"`
	IneligibleGpus        []string `json:"ineligibleGpus"`
	EligibleTpus          []string `json:"eligibleTpus"`
	IneligibleTpus        []string `json:"ineligibleTpus"`
	FreeCcuQuotaInfo      *struct {
		RemainingTokens        json.RawMessage `json:"remainingTokens"`
		NextRefillTimestampSec int64           `json:"nextRefillTimestampSec"`
	} `json:"freeCcuQuotaInfo"`
}

func normalizeAccelList(list []string) []string {
	if len(list) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(list))
	out := make([]string, 0, len(list))
	for _, item := range list {
		up := strings.ToUpper(strings.TrimSpace(item))
		if up == "" {
			continue
		}
		if _, dup := seen[up]; dup {
			continue
		}
		seen[up] = struct{}{}
		out = append(out, up)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func containsString(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

// ClassifyAccountTier infers the Colab tier from /tun/m/ccu-info entitlements.
// Note: Colab's tunnel API does not return an explicit "Free Trial Pro" vs "Free" string;
// both expose freeCcuQuotaInfo and restrict eligibleGpus to T4.
func ClassifyAccountTier(info UsageInfo) (tier string, label string) {
	if containsString(info.EligibleGpus, "H100") {
		return "ultra", "Pro+ / Ultra"
	}
	if containsString(info.EligibleGpus, "G4") ||
		containsString(info.EligibleGpus, "A100") ||
		containsString(info.EligibleGpus, "L4") {
		return "pro", "Paid Pro"
	}
	if info.FreeQuotaRemaining != nil || info.FreeQuotaRefillAt != nil {
		return "free", "Free Tier"
	}
	if len(info.EligibleGpus) > 0 {
		return "free", "Free Tier"
	}
	if info.PaidComputeUnitsBalance > 0 {
		return "pro", "Paid Pro"
	}
	return "unknown", ""
}

func ParseCcuInfoJSON(raw []byte, fetchedAt time.Time) (UsageInfo, error) {
	var payload rawCcuInfo
	if err := json.Unmarshal(raw, &payload); err != nil {
		return UsageInfo{}, fmt.Errorf("parse ccu-info json: %w", err)
	}

	info := UsageInfo{
		ConsumptionRateHourly: payload.ConsumptionRateHourly,
		AssignmentsCount:      payload.AssignmentsCount,
		EligibleGpus:          normalizeAccelList(payload.EligibleGpus),
		IneligibleGpus:        normalizeAccelList(payload.IneligibleGpus),
		EligibleTpus:          normalizeAccelList(payload.EligibleTpus),
		IneligibleTpus:        normalizeAccelList(payload.IneligibleTpus),
		FetchedAt:             fetchedAt,
	}

	if payload.CurrentBalance != nil {
		info.PaidComputeUnitsBalance = *payload.CurrentBalance
	} else if payload.PaidComputeUnits != nil {
		info.PaidComputeUnitsBalance = *payload.PaidComputeUnits
	}

	if payload.FreeCcuQuotaInfo != nil {
		if len(payload.FreeCcuQuotaInfo.RemainingTokens) > 0 {
			rawTok := strings.Trim(strings.TrimSpace(string(payload.FreeCcuQuotaInfo.RemainingTokens)), `"`)
			if v, err := strconv.ParseInt(rawTok, 10, 64); err == nil {
				info.FreeQuotaRemaining = &v
			}
		}
		if payload.FreeCcuQuotaInfo.NextRefillTimestampSec > 0 {
			t := time.Unix(payload.FreeCcuQuotaInfo.NextRefillTimestampSec, 0).UTC()
			info.FreeQuotaRefillAt = &t
		}
	}

	if info.ConsumptionRateHourly > 0 {
		est := math.Round((info.PaidComputeUnitsBalance/info.ConsumptionRateHourly)*10) / 10
		info.EstimatedHoursRemaining = &est
	}

	info.Tier, info.TierLabel = ClassifyAccountTier(info)
	return info, nil
}
