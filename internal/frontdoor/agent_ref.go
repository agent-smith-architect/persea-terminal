package frontdoor

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func bindAgentOccupant(a *proto.AgentOccupant) *proto.AgentOccupant {
	if a == nil || !a.Valid() {
		return nil
	}
	cp := a.Clone()
	// Clear front-door-only registry summary fields so a broker can never supply
	// handle, alias, timestamps, revision, or resolved lineage projections.
	cp.Handle = ""
	cp.Alias = ""
	cp.FirstSeenAt = 0
	cp.LastActiveAt = 0
	cp.Revision = 0
	cp.Lineage = nil
	return cp
}

func canonicalAgentFilterKind(raw string) string {
	return proto.CanonicalAgentKind(raw)
}

func encodeSessionReference(authority proto.Authority, name string, agent *proto.AgentOccupant) string {
	ref := proto.AgentSessionRef{
		Version:   1,
		Authority: authority,
		Name:      name,
	}
	if agent != nil && agent.Valid() {
		ref.AgentKind = agent.Kind
		ref.AgentID = agent.ID
	}
	encoded, err := proto.EncodeAgentSessionRef(ref)
	if err != nil {
		return ""
	}
	return encoded
}

// workspaceNamesBySession returns a map from sessionMetadataKey(realm, server, name)
// to sorted, deduplicated saved workspace names referencing that session.
func (s *Server) workspaceNamesBySession() map[string][]string {
	out := map[string][]string{}
	if s.workspaces == nil || s.workspaceErr != nil {
		return out
	}
	records, err := s.workspaces.list()
	if err != nil {
		return out
	}
	seen := map[string]map[string]bool{}
	for _, rec := range records {
		var leaves []WorkspaceNode
		collectWorkspaceLeaves(rec.Tree, &leaves)
		for _, leaf := range leaves {
			if leaf.Session == nil {
				continue
			}
			key := sessionMetadataKey(leaf.Session.Realm, leaf.Session.Server, leaf.Session.Name)
			if seen[key] == nil {
				seen[key] = map[string]bool{}
			}
			if !seen[key][rec.Name] {
				seen[key][rec.Name] = true
				out[key] = append(out[key], rec.Name)
			}
		}
	}
	for key := range out {
		sort.Strings(out[key])
	}
	return out
}

func (s *Server) findRealmConfig(name string) (config.Realm, bool) {
	for _, r := range s.cfg.Realms {
		if r.Name == name {
			return r, true
		}
	}
	return config.Realm{}, false
}

// evaluateConversationMatch checks whether a live occupant matches the
// reference's requested agent identity, explicitly distinguishing incomplete
// evidence (wire truncation) from a genuine conversation change.
func evaluateConversationMatch(ref proto.AgentSessionRef, liveAgent *proto.AgentOccupant, agentTruncated bool) (status string, match bool) {
	if ref.AgentID == "" && ref.AgentKind == "" {
		return "live", true
	}
	if liveAgent == nil {
		if agentTruncated {
			return "evidence_incomplete", false
		}
		return "conversation_changed", false
	}
	if ref.AgentKind != "" && canonicalAgentFilterKind(liveAgent.Kind) != canonicalAgentFilterKind(ref.AgentKind) {
		return "conversation_changed", false
	}
	if ref.AgentID != "" && liveAgent.ID != ref.AgentID {
		return "conversation_changed", false
	}
	return "live", true
}

// agentDescribe resolves a version-1 incarnation-pinned reference (`persea:v1:...`)
// strictly read-only, verifying both terminal incarnation and (when present in
// the reference) whether the same agent conversation still occupies the pane.
// Actionable read commands are emitted ONLY when the target is corroborated live
// and unchanged, using the shell-safe incarnation-pinned reference grammar.
func (s *Server) agentDescribe(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	for k, vals := range query {
		if k != "ref" || len(vals) != 1 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "supported query parameter is ref")
			return
		}
	}
	rawRef := strings.TrimSpace(query.Get("ref"))
	if rawRef == "" {
		writeAgentError(w, http.StatusBadRequest, "missing_ref", "ref query parameter is required")
		return
	}
	if proto.HasReservedAgentHandlePrefix(rawRef) {
		s.agentDescribeHandle(w, r, rawRef)
		return
	}
	ref, err := proto.DecodeAgentSessionRef(rawRef)
	if err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_ref", err.Error())
		return
	}
	realm, ok := s.findRealmConfig(ref.Authority.Realm)
	if !ok || ref.Authority.UID != realm.BrokerUID || !s.agentRealmAllowed(r.Context(), realm) {
		writeAgentError(w, http.StatusNotFound, "realm_not_found", "")
		return
	}

	now := time.Now().UTC().Format(time.RFC3339)
	reqAgent := map[string]any{}
	if ref.AgentKind != "" {
		reqAgent["kind"] = ref.AgentKind
	}
	if ref.AgentID != "" {
		reqAgent["id"] = ref.AgentID
	}

	ss, agentTruncated, status, code := s.resolvePinnedAgentSessionWithMeta(r.Context(), realm, ref.Authority)
	if code == "stale_target" {
		resp := map[string]any{
			"version":            agentAPIVersion,
			"status":             "session_ended",
			"conversation_match": false,
			"terminal": map[string]any{
				"realm":      ref.Authority.Realm,
				"server":     ref.Authority.Server,
				"session_id": ref.Authority.SessionID,
				"name":       ref.Name,
			},
			"observed_at": now,
		}
		if len(reqAgent) > 0 {
			resp["requested_agent"] = reqAgent
		}
		writeAgentJSON(w, http.StatusOK, resp)
		return
	}
	if code == "inventory_incomplete" {
		resp := map[string]any{
			"version":            agentAPIVersion,
			"status":             "evidence_incomplete",
			"conversation_match": false,
			"terminal": map[string]any{
				"realm":      ref.Authority.Realm,
				"server":     ref.Authority.Server,
				"session_id": ref.Authority.SessionID,
				"name":       ref.Name,
			},
			"observed_at": now,
		}
		if len(reqAgent) > 0 {
			resp["requested_agent"] = reqAgent
		}
		writeAgentJSON(w, http.StatusOK, resp)
		return
	}
	if code != "" {
		writeAgentError(w, status, code, "")
		return
	}

	alias := ""
	if s.aliases != nil && s.aliasErr == nil {
		for _, rec := range s.aliases.list() {
			if rec.State == "active" && authorityKey(rec.Incarnation) == authorityKey(ss.Authority) {
				alias = rec.DisplayAlias
				break
			}
		}
	}
	meta, _, _ := s.sessionMetadata.lookup(realm.Name, ref.Authority.Server, ss.Name, &ss.Authority)
	auth := ss.Authority
	act := s.sessionActivityForSession(realm.Name, ref.Authority.Server, ss.Name, &auth)
	liveAgent := bindAgentOccupant(ss.Agent)
	wsMap := s.workspaceNamesBySession()
	workspaces := wsMap[sessionMetadataKey(realm.Name, ref.Authority.Server, ss.Name)]
	if workspaces == nil {
		workspaces = []string{}
	}

	describeStatus, convMatch := evaluateConversationMatch(ref, liveAgent, agentTruncated)

	terminalView := map[string]any{
		"realm":            realm.Name,
		"server":           ref.Authority.Server,
		"session_id":       ss.Authority.SessionID,
		"name":             ss.Name,
		"width":            ss.Width,
		"height":           ss.Height,
		"attached":         ss.Attached,
		"activity":         ss.Activity,
		"output_activity":  ss.OutputActivity,
		"pane_command":     ss.PaneCommand,
		"pane_path":        ss.PanePath,
		"alternate_screen": ss.AlternateScreen,
		"protected":        meta.Protected,
		"human_active":     act.HumanActive,
		"human_paused":     act.HumanPaused,
	}
	if alias != "" {
		terminalView["alias"] = alias
	}
	if meta.Role != "" {
		terminalView["role"] = meta.Role
	}
	if meta.Note != "" {
		terminalView["note"] = meta.Note
	}
	if act.AgentActive != nil {
		terminalView["agent_active"] = act.AgentActive
	}

	resp := map[string]any{
		"version":            agentAPIVersion,
		"status":             describeStatus,
		"conversation_match": convMatch,
		"terminal":           terminalView,
		"workspaces":         workspaces,
		"observed_at":        now,
	}
	// Only emit an actionable read command and refreshed reference when the
	// requested terminal + conversation are corroborated live, unchanged, and
	// backed by a read-eligible hook fence (when broker reports witness source).
	readEligible := ss.AgentWitness == nil || ss.AgentWitness.Source == "" || ss.AgentWitness.ReadEligible
	if describeStatus == "live" && convMatch {
		freshRef := encodeSessionReference(ss.Authority, ss.Name, liveAgent)
		if freshRef != "" {
			resp["reference"] = freshRef
			if readEligible {
				resp["snapshot_command"] = fmt.Sprintf("persea-terminal agent read %s --lines 80", freshRef)
			}
		}
	}
	if len(reqAgent) > 0 {
		resp["requested_agent"] = reqAgent
	}
	if liveAgent != nil {
		resp["agent"] = liveAgent
	}
	writeAgentJSON(w, http.StatusOK, resp)
}

// agentRefSnapshot performs a strictly incarnation-pinned, read-only terminal
// snapshot from a `persea:v1:...` reference, revalidating both terminal
// incarnation and (when specified in the ref) conversation occupancy before
// fetching pane output.
func (s *Server) agentRefSnapshot(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	for k, vals := range query {
		if (k != "ref" && k != "lines" && k != "format" && k != "visit") || len(vals) != 1 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "supported query parameters are ref, visit, lines, and format")
			return
		}
	}
	rawRef := strings.TrimSpace(query.Get("ref"))
	if rawRef == "" {
		writeAgentError(w, http.StatusBadRequest, "missing_ref", "ref query parameter is required")
		return
	}
	lines := agentDefaultSnapLines
	if raw := query.Get("lines"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > agentMaxSnapLines {
			writeAgentError(w, http.StatusBadRequest, "invalid_lines", fmt.Sprintf("lines must be between 1 and %d", agentMaxSnapLines))
			return
		}
		lines = n
	}
	format := query.Get("format")
	if format == "" {
		format = "plain"
	}
	if format != "plain" && format != "ansi" {
		writeAgentError(w, http.StatusBadRequest, "invalid_format", "format must be plain or ansi")
		return
	}
	var visitNum uint32
	if rawVisit := strings.TrimSpace(query.Get("visit")); rawVisit != "" {
		v, err := strconv.ParseUint(rawVisit, 10, 32)
		if err != nil || v == 0 {
			writeAgentError(w, http.StatusBadRequest, "invalid_visit", "visit must be a positive integer")
			return
		}
		visitNum = uint32(v)
	}
	if proto.HasReservedAgentHandlePrefix(rawRef) {
		s.agentSnapshotHandle(w, r, rawRef, visitNum, lines, format)
		return
	}
	ref, err := proto.DecodeAgentSessionRef(rawRef)
	if err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_ref", err.Error())
		return
	}
	realm, ok := s.findRealmConfig(ref.Authority.Realm)
	if !ok || ref.Authority.UID != realm.BrokerUID || !s.agentRealmAllowed(r.Context(), realm) {
		writeAgentError(w, http.StatusNotFound, "realm_not_found", "")
		return
	}

	ss, agentTruncated, status, code := s.resolvePinnedAgentSessionWithMeta(r.Context(), realm, ref.Authority)
	if code != "" {
		writeAgentError(w, status, code, "")
		return
	}
	liveAgent := bindAgentOccupant(ss.Agent)
	matchStatus, convMatch := evaluateConversationMatch(ref, liveAgent, agentTruncated)
	if !convMatch {
		if matchStatus == "evidence_incomplete" {
			writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "agent occupancy metadata was truncated under inventory pressure")
			return
		}
		writeAgentError(w, http.StatusConflict, "conversation_changed", "the referenced conversation no longer occupies this terminal pane")
		return
	}

	var meta proto.Control
	var data []byte
	var bounded bool
	if ref.AgentKind != "" || ref.AgentID != "" {
		paneID, markerGen := "", ""
		readEligible := true
		if ss.AgentWitness != nil && ss.AgentWitness.Valid() {
			paneID = ss.AgentWitness.PaneID
			markerGen = ss.AgentWitness.MarkerGen
			if ss.AgentWitness.Source != "" && !ss.AgentWitness.ReadEligible {
				readEligible = false
			}
		}
		expectKind := ref.AgentKind
		if expectKind == "" && liveAgent != nil {
			expectKind = liveAgent.Kind
		}
		expectID := ref.AgentID
		if expectID == "" && liveAgent != nil {
			expectID = liveAgent.ID
		}
		if !readEligible || !proto.ValidAgentPaneID(paneID) || !proto.ValidAgentGen(markerGen) || !proto.ValidAgentKind(expectKind) || !proto.ValidAgentID(expectID) {
			writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "corroborated pane and marker generation witness required for conversation-guarded snapshots")
			return
		}
		meta, data, bounded, err = s.fetchGuardedAgentSnapshotCtx(
			r.Context(),
			ss.Authority,
			paneID,
			markerGen,
			expectKind,
			expectID,
			lines,
		)
	} else {
		meta, data, bounded, err = s.fetchSessionSnapshotCtx(r.Context(), ss.Authority, lines)
	}
	if err != nil {
		switch meta.Code {
		case "stale_target":
			writeAgentError(w, http.StatusGone, "stale_target", "")
		case "conversation_changed":
			writeAgentError(w, http.StatusConflict, "conversation_changed", "the referenced conversation no longer occupies this terminal pane")
		case "evidence_incomplete":
			writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "")
		case "agent_snapshot_unsupported":
			writeAgentError(w, http.StatusServiceUnavailable, "agent_snapshot_unsupported", "broker upgrade required for guarded agent snapshots")
		default:
			writeAgentError(w, http.StatusBadGateway, "snapshot_failed", "")
		}
		return
	}
	text := string(data)
	if format == "plain" {
		text = stripANSIText(text)
	}
	writeAgentJSON(w, http.StatusOK, map[string]any{
		"version":          agentAPIVersion,
		"realm":            realm.Name,
		"server":           ref.Authority.Server,
		"session_id":       ss.Authority.SessionID,
		"name":             ss.Name,
		"format":           format,
		"lines_requested":  lines,
		"width":            meta.Width,
		"height":           meta.Height,
		"pane_command":     ss.PaneCommand,
		"pane_path":        ss.PanePath,
		"alternate_screen": ss.AlternateScreen,
		"bounded":          bounded,
		"agent":            liveAgent,
		"text":             text,
	})
}
