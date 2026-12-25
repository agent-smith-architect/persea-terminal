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
	markerDeadProc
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
				witness.Source = proto.AgentWitnessSourceHook
				witness.ProcessPID = m.PID
				witness.ProcessStart = m.Start
				witness.ReadEligible = m.Gen != ""
				return &proto.AgentOccupant{
					Kind:          m.Kind,
					ID:            m.ID,
					Role:          m.Role,
					State:         state,
					Presence:      proto.AgentPresenceReported,
					LaunchCWD:     m.LaunchCWD,
					Title:         m.Title,
					ParentAgentID: m.ParentID,
					LineageKind:   m.Relation,
					ReportedAt:    m.ReportedAt,
				}, witness
			case markerDeadProc:
				// Only definitively dead/reused marker processes emit DeadPID/
				// DeadStart so frontdoor closes confirmed-dead visits immediately
				// without conflating ancestry failures with process death.
				witness.DeadPID = m.PID
				witness.DeadStart = m.Start
			case markerAbsent:
				// Process is alive or ancestry did not corroborate; keep
				// Evidence=absent without asserting process death.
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

func applyDiscoveredAgent(
	paneID string,
	occ *proto.AgentOccupant,
	witness *proto.AgentWitness,
	disc discoveredAgent,
) (*proto.AgentOccupant, *proto.AgentWitness) {
	if disc.ID == "" || disc.PID <= 0 || disc.Start == 0 || !proto.ValidAgentPaneID(paneID) {
		return occ, witness
	}
	procGen := fmt.Sprintf("proc-%d-%d", disc.PID, disc.Start)
	// Case 1: corroborated live hook marker on the same PID.
	if occ != nil && occ.Presence == proto.AgentPresenceReported && witness != nil && witness.Evidence == proto.AgentWitnessCorroborated {
		if disc.Source != proto.AgentWitnessSourceProcess ||
			witness.ProcessPID != disc.PID ||
			witness.ProcessStart != disc.Start ||
			proto.CanonicalAgentKind(occ.Kind) != proto.CanonicalAgentKind(disc.Kind) {
			return occ, witness
		}
		// Same process, DIFFERENT authoritative provider session ID (e.g. in-process /clear or /fork):
		// replace stale hook identity and suspend guarded reads until hook catches up.
		if disc.ID != occ.ID {
			state := disc.State
			if state == "" {
				state = proto.AgentStateUnknown
			}
			nextOcc := &proto.AgentOccupant{
				Kind:          disc.Kind,
				ID:            disc.ID,
				Role:          occ.Role,
				State:         state,
				Presence:      proto.AgentPresenceReported,
				LaunchCWD:     disc.LaunchCWD,
				Title:         disc.Title,
				ParentAgentID: disc.ParentAgentID,
				LineageKind:   disc.LineageKind,
				ReportedAt:    disc.ReportedAt,
			}
			if nextOcc.LaunchCWD == "" {
				nextOcc.LaunchCWD = occ.LaunchCWD
			}
			nextW := &proto.AgentWitness{
				PaneID:       paneID,
				MarkerGen:    procGen,
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       disc.Source,
				ProcessPID:   disc.PID,
				ProcessStart: disc.Start,
				ReadEligible: false,
			}
			return nextOcc, nextW
		}
		// Same conversation: preserve hook fence & ReadEligible, enrich missing optional fields.
		cp := occ.Clone()
		if cp.Title == "" && disc.Title != "" {
			cp.Title = disc.Title
		}
		if cp.LaunchCWD == "" && disc.LaunchCWD != "" {
			cp.LaunchCWD = disc.LaunchCWD
		}
		if cp.ParentAgentID == "" && disc.ParentAgentID != "" {
			cp.ParentAgentID = disc.ParentAgentID
			cp.LineageKind = disc.LineageKind
		}
		if disc.State != "" && disc.State != proto.AgentStateUnknown {
			if cp.State == "" || cp.State == proto.AgentStateUnknown || (disc.ReportedAt > 0 && disc.ReportedAt > cp.ReportedAt) {
				cp.State = disc.State
				if disc.ReportedAt > cp.ReportedAt {
					cp.ReportedAt = disc.ReportedAt
				}
			}
		}
		return cp, witness
	}

	// Case 2: no live corroborated hook marker -> promote local foreground witness.
	state := disc.State
	if state == "" {
		state = proto.AgentStateUnknown
	}
	nextOcc := &proto.AgentOccupant{
		Kind:          disc.Kind,
		ID:            disc.ID,
		State:         state,
		Presence:      proto.AgentPresenceReported,
		LaunchCWD:     disc.LaunchCWD,
		Title:         disc.Title,
		ParentAgentID: disc.ParentAgentID,
		LineageKind:   disc.LineageKind,
		ReportedAt:    disc.ReportedAt,
	}
	nextW := &proto.AgentWitness{
		PaneID:       paneID,
		MarkerGen:    procGen,
		Evidence:     proto.AgentWitnessCorroborated,
		Source:       disc.Source,
		ProcessPID:   disc.PID,
		ProcessStart: disc.Start,
		ReadEligible: false,
	}
	return nextOcc, nextW
}

// stripAgentV2Fields clears fields introduced in agent_witness_v2 so older V1
// front-door decoders with DisallowUnknownFields remain wire-compatible and
// never misinterpret process/inferred synthetic generations as hook-fenced.
func stripAgentV2Fields(occ *proto.AgentOccupant, witness *proto.AgentWitness, paneCommand string) (*proto.AgentOccupant, *proto.AgentWitness) {
	if witness != nil && (witness.Source == proto.AgentWitnessSourceProcess || witness.Source == proto.AgentWitnessSourceInferred) {
		var fallbackOcc *proto.AgentOccupant
		if kind := detectAgentKindFromCommand(paneCommand); kind != "" {
			fallbackOcc = &proto.AgentOccupant{
				Kind:     kind,
				State:    proto.AgentStateUnknown,
				Presence: proto.AgentPresenceDetected,
			}
		}
		var fallbackWitness *proto.AgentWitness
		if witness.PaneID != "" {
			fallbackWitness = &proto.AgentWitness{
				PaneID:   witness.PaneID,
				Evidence: proto.AgentWitnessAbsent,
			}
		}
		return fallbackOcc, fallbackWitness
	}
	if occ != nil {
		occ.ParentAgentID = ""
		occ.LineageKind = ""
		occ.Lineage = nil
	}
	if witness != nil {
		witness.Source = ""
		witness.ProcessPID = 0
		witness.ProcessStart = 0
		witness.ReadEligible = false
		witness.DeadPID = 0
		witness.DeadStart = 0
	}
	return occ, witness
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
	if inspector == nil {
		inspector = linuxAgentProcInspector{}
	}
	info, err := inspector.Inspect(ctx, m.PID)
	if err != nil {
		if isDefinitiveProcAbsence(err) {
			return markerDeadProc
		}
		return markerUnavailable
	}
	if isDeadProcState(info.State) || info.StartTime != m.Start || info.UID != expectedUID {
		return markerDeadProc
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
		if len(servers[i].EphemeralSessions) > 0 {
			servers[i].EphemeralSessions = nil
			stripped = true
		}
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
