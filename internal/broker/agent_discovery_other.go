//go:build !linux

package broker

import (
	"context"

	"persea-terminal/internal/proto"
)

type discoveryOutcome uint8

const (
	discoveryNotPresent discoveryOutcome = iota
	discoveryMatched
	discoveryUnavailable
)

type discoveredAgent struct {
	Kind          string
	ID            string
	State         string
	LaunchCWD     string
	Title         string
	ParentAgentID string
	LineageKind   string
	ReportedAt    int64
	Source        string
	PID           int
	Start         uint64
}

type discoveryCandidate struct {
	Key         string
	PaneID      string
	PanePID     int
	Kind        string
	PaneRawPath string
	PaneTitle   string
	TitleLossy  bool
	LiveMarker  *proto.AgentMarker
}

type stickyCodexBinding struct {
	PID      int
	Start    uint64
	ThreadID string
}

type batchDiscoveryResult struct {
	Matched     map[string]discoveredAgent
	Unavailable map[string]bool
}

type agentDiscoveryEnv struct{}

func defaultAgentDiscoveryEnv(uint32) agentDiscoveryEnv { return agentDiscoveryEnv{} }

func procInspectorForEnv(agentDiscoveryEnv) agentProcInspector { return nil }

func candidatesNeedProcScan([]discoveryCandidate) bool { return false }

func parseSyntheticProcGen(string) (int, uint64, bool) { return 0, 0, false }

func probeInferredCodexProcess(context.Context, agentDiscoveryEnv, string) discoveryOutcome {
	return discoveryUnavailable
}

func discoverBatchAgents(context.Context, agentDiscoveryEnv, []discoveryCandidate, map[string]stickyCodexBinding) batchDiscoveryResult {
	return batchDiscoveryResult{}
}

func discoverSinglePaneAgent(context.Context, agentDiscoveryEnv, string, int, string, string, bool) (discoveredAgent, discoveryOutcome) {
	return discoveredAgent{}, discoveryNotPresent
}

func reconcileHookedAgentPane(context.Context, agentDiscoveryEnv, string, int, string, int, uint64) (discoveredAgent, discoveryOutcome) {
	return discoveredAgent{}, discoveryNotPresent
}

func resolvePaneForegroundCWD(int) string {
	return ""
}
