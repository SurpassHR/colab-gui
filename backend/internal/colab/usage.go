package colab

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"time"
)

type UsageInfo struct {
	PaidComputeUnitsBalance float64   `json:"paidComputeUnitsBalance"`
	ConsumptionRateHourly   float64   `json:"consumptionRateHourly"`
	AssignmentsCount        int       `json:"assignmentsCount"`
	EstimatedHoursRemaining *float64  `json:"estimatedHoursRemaining,omitempty"`
	FetchedAt               time.Time `json:"fetchedAt"`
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
