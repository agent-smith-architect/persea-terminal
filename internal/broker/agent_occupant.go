package broker

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"persea-terminal/internal/proto"
)

const (
	// maxAgentAncestryDepth bounds /proc PPID traversal from a marked agent
	// process back up to the tmux pane's initial process (pane_pid).
	// Shared identically with the local publisher.
	maxAgentAncestryDepth = 16
)

// boundedAgentMarkerFormat asks tmux to expand @persea_agent ONLY when its
// byte length is strictly below MaxAgentMarkerBytes+1 (513), protecting the
// inventory wire budget from oversized or hostile option values at expansion
// time (verified on tmux 3.4 and 3.8a).
var boundedAgentMarkerFormat = fmt.Sprintf(
	"#{?#{e|<:#{n:%s},%d},#{%s},}",
	proto.AgentMarkerOption,
	proto.MaxAgentMarkerBytes+1,
	proto.AgentMarkerOption,
)

type agentProcInfo struct {
	PID       int
	PPID      int
	State     string
	StartTime uint64
	UID       uint32
}

type agentProcInspector interface {
	Inspect(ctx context.Context, pid int) (agentProcInfo, error)
}

type linuxAgentProcInspector struct{}

func (linuxAgentProcInspector) Inspect(ctx context.Context, pid int) (agentProcInfo, error) {
	if pid <= 0 {
		return agentProcInfo{}, errors.New("invalid pid")
	}
	if ctx != nil {
		select {
		case <-ctx.Done():
			return agentProcInfo{}, ctx.Err()
		default:
		}
	}
	procDir := fmt.Sprintf("/proc/%d", pid)
	fi, err := os.Stat(procDir)
	if err != nil {
		return agentProcInfo{}, err
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return agentProcInfo{}, errors.New("missing process uid")
	}
	raw, err := os.ReadFile(filepath.Join(procDir, "stat"))
	if err != nil {
		return agentProcInfo{}, err
	}
	i := strings.LastIndexByte(string(raw), ')')
	if i < 0 {
		return agentProcInfo{}, errors.New("invalid /proc stat")
	}
	fields := strings.Fields(string(raw)[i+1:])
	if len(fields) <= 19 {
		return agentProcInfo{}, errors.New("short /proc stat")
	}
	state := fields[0]
	ppid, err := strconv.Atoi(fields[1])
	if err != nil || ppid < 0 {
		return agentProcInfo{}, errors.New("invalid ppid")
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil || start == 0 {
		return agentProcInfo{}, errors.New("invalid start time")
	}
	return agentProcInfo{
		PID:       pid,
		PPID:      ppid,
		State:     state,
		StartTime: start,
		UID:       st.Uid,
	}, nil
}

func isDeadProcState(state string) bool {
	return state == "Z" || state == "X" || state == "x"
}

type markerCorroboration int

const (
	markerAbsent markerCorroboration = iota
	markerCorroborated
	markerUnavailable
)

// resolveAgentOccupant validates an optional pane-scoped @persea_agent marker
// against the actual pane ID, live non-zombie process witness, UID, and bounded
// ancestry to panePID. If no live corroborated marker is present, falls back
// conservatively to unambiguous known agent foreground command names (without
// fabricating an ID).
func resolveAgentOccupant(
	ctx context.Context,
	inspector agentProcInspector,
	expectedUID uint32,
	paneID string,
	panePID int,
	paneCommand string,
	rawMarker string,
) *proto.AgentOccupant {
	occ, _ := resolveAgentOccupantWithWitness(ctx, inspector, expectedUID, paneID, panePID, paneCommand, rawMarker)
	return occ
}

// resolveAgentOccupantWithWitness returns both the public AgentOccupant and
// the private broker-to-frontdoor AgentWitness (pane ID, marker generation,
// and corroborated/absent/unavailable evidence classification).
func resolveAgentOccupantWithWitness(
	ctx context.Context,
	inspector agentProcInspector,
	expectedUID uint32,
	paneID string,
	panePID int,
	paneCommand string,
	rawMarker string,
) (*proto.AgentOccupant, *proto.AgentWitness) {
	if inspector == nil {
		inspector = linuxAgentProcInspector{}
	}
	witness := &proto.AgentWitness{Evidence: proto.AgentWitnessAbsent}
	if proto.ValidAgentPaneID(paneID) {
		witness.PaneID = paneID
	}
	if !proto.ValidAgentPaneID(paneID) || panePID <= 0 {
		witness.Evidence = proto.AgentWitnessUnavailable
	}
	if rawMarker != "" && proto.ValidAgentPaneID(paneID) && panePID > 0 {
		if m, ok := proto.DecodeAgentMarker([]byte(rawMarker)); ok && m.Pane == paneID {
			switch corroborateMarkerStatus(ctx, inspector, expectedUID, panePID, m) {
			case markerCorroborated:
				state := m.State
				if state == "" {
					state = proto.AgentStateUnknown
				}
				witness.MarkerGen = m.Gen
				witness.Evidence = proto.AgentWitnessCorroborated
				return &proto.AgentOccupant{
					Kind:       m.Kind,
					ID:         m.ID,
					Role:       m.Role,
					State:      state,
					Presence:   proto.AgentPresenceReported,
					LaunchCWD:  m.LaunchCWD,
					Title:      m.Title,
					ReportedAt: m.ReportedAt,
				}, witness
			case markerUnavailable:
				witness.Evidence = proto.AgentWitnessUnavailable
			}
		}
	}
	if kind := detectAgentKindFromCommand(paneCommand); kind != "" {
		return &proto.AgentOccupant{
			Kind:     kind,
			State:    proto.AgentStateUnknown,
			Presence: proto.AgentPresenceDetected,
		}, witness
	}
	return nil, witness
}

func isDefinitiveProcAbsence(err error) bool {
	if err == nil {
		return false
	}
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ESRCH)
}

func corroborateMarkerStatus(
	ctx context.Context,
	inspector agentProcInspector,
	expectedUID uint32,
	panePID int,
	m proto.AgentMarker,
) markerCorroboration {
	info, err := inspector.Inspect(ctx, m.PID)
	if err != nil {
		if isDefinitiveProcAbsence(err) {
			return markerAbsent
		}
		return markerUnavailable
	}
	if isDeadProcState(info.State) || info.StartTime != m.Start || info.UID != expectedUID {
		return markerAbsent
	}
	if m.PID == panePID {
		return markerCorroborated
	}
	cur := info.PPID
	seen := map[int]bool{m.PID: true}
	for depth := 0; depth < maxAgentAncestryDepth && cur > 1; depth++ {
		if cur == panePID {
			pinfo, err := inspector.Inspect(ctx, panePID)
			if err != nil {
				if isDefinitiveProcAbsence(err) {
					return markerAbsent
				}
				return markerUnavailable
			}
			if isDeadProcState(pinfo.State) || pinfo.UID != expectedUID {
				return markerAbsent
			}
			return markerCorroborated
		}
		if seen[cur] {
			return markerAbsent
		}
		seen[cur] = true
		parent, err := inspector.Inspect(ctx, cur)
		if err != nil {
			if isDefinitiveProcAbsence(err) {
				return markerAbsent
			}
			return markerUnavailable
		}
		if isDeadProcState(parent.State) || parent.UID != expectedUID {
			return markerAbsent
		}
		cur = parent.PPID
	}
	return markerAbsent
}

func corroboratedMarker(
	ctx context.Context,
	inspector agentProcInspector,
	expectedUID uint32,
	panePID int,
	m proto.AgentMarker,
) bool {
	return corroborateMarkerStatus(ctx, inspector, expectedUID, panePID, m) == markerCorroborated
}

// detectAgentKindFromCommand maps ONLY unambiguous foreground binary names to
// a provider slug. Generic runtimes (node, python, bash, vim, etc.) return ""
// so ordinary shells and tools are never misclassified.
func detectAgentKindFromCommand(paneCommand string) string {
	cmd := strings.ToLower(strings.TrimSpace(filepath.Base(paneCommand)))
	switch cmd {
	case "agy", "antigravity":
		return "antigravity"
	case "claude", "claude-code":
		return "claude"
	case "codex":
		return "codex"
	case "cursor-agent":
		return "cursor"
	case "grok-build":
		return "grok-build"
	case "opencode":
		return "opencode"
	case "persea":
		return "persea"
	default:
		return ""
	}
}

// stripServerAgentProjections clears optional Agent and AgentWitness
// projections from the last server that still carries any (marking
// AgentTruncated=true), so ordinary terminal rows are preserved without
// repeated per-session JSON marshaling.
func stripServerAgentProjections(servers []proto.ServerInventory) bool {
	for i := len(servers) - 1; i >= 0; i-- {
		stripped := false
		for j := range servers[i].Sessions {
			if servers[i].Sessions[j].Agent != nil || servers[i].Sessions[j].AgentWitness != nil {
				servers[i].Sessions[j].Agent = nil
				servers[i].Sessions[j].AgentWitness = nil
				stripped = true
			}
		}
		if stripped {
			servers[i].AgentTruncated = true
			return true
		}
	}
	return false
}
