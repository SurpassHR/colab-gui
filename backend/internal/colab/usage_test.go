package colab

import (
	"testing"
	"time"
)

func TestParseCcuInfoJSON_FreeTier(t *testing.T) {
	raw := []byte(`{
		"currentBalance": 0,
		"consumptionRateHourly": 0.08,
		"assignmentsCount": 1,
		"eligibleGpus": ["T4"],
		"ineligibleGpus": ["H100", "G4", "A100", "L4"],
		"freeCcuQuotaInfo": {
			"remainingTokens": "5424",
			"nextRefillTimestampSec": 1798878433
		},
		"eligibleTpus": ["V5E1"],
		"ineligibleTpus": ["V6E1"]
	}`)
	now := time.Date(2027, 1, 1, 23, 0, 0, 0, time.UTC)
	info, err := ParseCcuInfoJSON(raw, now)
	if err != nil {
		t.Fatalf("ParseCcuInfoJSON failed: %v", err)
	}
	if info.Tier != "free" || info.TierLabel != "Free Tier" {
		t.Fatalf("unexpected tier: %s (%s)", info.Tier, info.TierLabel)
	}
	if len(info.EligibleGpus) != 1 || info.EligibleGpus[0] != "T4" {
		t.Fatalf("unexpected eligibleGpus: %v", info.EligibleGpus)
	}
	if len(info.IneligibleGpus) != 4 {
		t.Fatalf("unexpected ineligibleGpus: %v", info.IneligibleGpus)
	}
	if info.FreeQuotaRemaining == nil || *info.FreeQuotaRemaining != 5424 {
		t.Fatalf("unexpected free quota: %v", info.FreeQuotaRemaining)
	}
	if info.FreeQuotaRefillAt == nil || info.FreeQuotaRefillAt.Unix() != 1798878433 {
		t.Fatalf("unexpected refill time: %v", info.FreeQuotaRefillAt)
	}
}

func TestParseCcuInfoJSON_PaidPro(t *testing.T) {
	raw := []byte(`{
		"currentBalance": 58.39,
		"consumptionRateHourly": 0,
		"assignmentsCount": 0,
		"eligibleGpus": ["G4", "A100", "L4", "T4"],
		"ineligibleGpus": ["H100"],
		"eligibleTpus": ["V6E1", "V5E1"]
	}`)
	info, err := ParseCcuInfoJSON(raw, time.Now().UTC())
	if err != nil {
		t.Fatalf("ParseCcuInfoJSON failed: %v", err)
	}
	if info.Tier != "pro" || info.TierLabel != "Paid Pro" {
		t.Fatalf("unexpected tier: %s (%s)", info.Tier, info.TierLabel)
	}
	if info.PaidComputeUnitsBalance != 58.39 {
		t.Fatalf("unexpected balance: %v", info.PaidComputeUnitsBalance)
	}
	if len(info.EligibleTpus) != 2 {
		t.Fatalf("unexpected eligibleTpus: %v", info.EligibleTpus)
	}
}

func TestParseCcuInfoJSON_Ultra(t *testing.T) {
	raw := []byte(`{
		"currentBalance": 420.5,
		"consumptionRateHourly": 18.05,
		"assignmentsCount": 1,
		"eligibleGpus": ["H100", "G4", "A100", "L4", "T4"],
		"eligibleTpus": ["V6E1", "V5E1"]
	}`)
	info, err := ParseCcuInfoJSON(raw, time.Now().UTC())
	if err != nil {
		t.Fatalf("ParseCcuInfoJSON failed: %v", err)
	}
	if info.Tier != "ultra" || info.TierLabel != "Pro+ / Ultra" {
		t.Fatalf("unexpected tier: %s (%s)", info.Tier, info.TierLabel)
	}
	if info.EstimatedHoursRemaining == nil {
		t.Fatalf("expected estimated hours remaining")
	}
}
