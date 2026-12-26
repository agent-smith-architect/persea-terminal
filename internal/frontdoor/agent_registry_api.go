package frontdoor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	agentRegistryRecoveryInterval        = 60 * time.Second
	agentRegistryRecoveryMaxAge          = 55 * time.Second
	agentRegistryLiveRecoveryInterval    = 10 * time.Second
	agentRegistryLiveRecoveryMaxAge      = 9 * time.Second
	agentRegistryLiveRecoveryBackoffStep = 10 * time.Second
	agentRegistryLiveRecoveryMaxBackoff  = 45 * time.Second
	agentRegistryLiveRecoveryMaxSteps    = 4
	agentRefDescriptorMaxBytes           = 128 << 10
)

var errBrokerAgentSnapshotUnsupported = errors.New("broker does not support guarded agent snapshots")

type publicAgentProvider struct {
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	Monogram string `json:"monogram"`
}

type publicAgentTerminal struct {
	Realm         string `json:"realm"`
	Server        string `json:"server"`
	Name          string `json:"name"`
	Alias         string `json:"alias,omitempty"`
	Ephemeral     bool   `json:"ephemeral,omitempty"`
	PanePath      string `json:"pane_path,omitempty"`
	PanePathLossy bool   `json:"pane_path_lossy,omitempty"`
	DraftScope    string `json:"draft_scope,omitempty"`
	Visits        int    `json:"visits"`
	FirstSeenAt   int64  `json:"first_seen_at"`
	LastSeenAt    int64  `json:"last_seen_at"`
	Alive         bool   `json:"alive"`
}

type publicAgentWorkspace struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Visits int    `json:"visits"`
}

type publicAgentLastWorkspace struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Deleted bool   `json:"deleted,omitempty"`
}

type publicAgentVisit struct {
	Visit        uint32              `json:"visit"`
	Server       string              `json:"server"`
	Terminal     string              `json:"terminal"`
	Alias        string              `json:"alias,omitempty"`
	Ephemeral    bool                `json:"ephemeral,omitempty"`
	StartedAt    string              `json:"started_at"`
	LastActiveAt string              `json:"last_active_at"`
	EndedAt      *string             `json:"ended_at,omitempty"`
	EndReason    string              `json:"end_reason,omitempty"`
	LaunchCWD    string              `json:"launch_cwd,omitempty"`
	Workspaces   []AgentWorkspaceRef `json:"workspaces,omitempty"`
}

type publicAgentCommands struct {
	Describe string `json:"describe"`
	Read     string `json:"read,omitempty"`
}

type publicAgentLiveView struct {
	State         string `json:"state"`
	Presence      string `json:"presence"`
	DraftScope    string `json:"draft_scope,omitempty"`
	Server        string `json:"server,omitempty"`
	Terminal      string `json:"terminal,omitempty"`
	Ephemeral     bool   `json:"ephemeral,omitempty"`
	PanePath      string `json:"pane_path,omitempty"`
	PanePathLossy bool   `json:"pane_path_lossy,omitempty"`
	Visit         uint32 `json:"visit,omitempty"`
}

type publicAgentLineageParent struct {
	Handle   string              `json:"handle"`
	Label    string              `json:"label"`
	Provider publicAgentProvider `json:"provider"`
}

type publicAgentLineage struct {
	ParentHandle  string                    `json:"parent_handle,omitempty"`
	ParentAgentID string                    `json:"parent_agent_id,omitempty"`
	Kind          string                    `json:"kind,omitempty"`
	Source        string                    `json:"source,omitempty"`
	RootHandle    string                    `json:"root_handle,omitempty"`
	ChildHandles  []string                  `json:"child_handles,omitempty"`
	Parent        *publicAgentLineageParent `json:"parent,omitempty"`
	HasAutoParent bool                      `json:"has_auto_parent,omitempty"`
}

// publicAgentSessionView is the unified projection returned by browser APIs,
// agent API listings, and detail endpoints.
type publicAgentSessionView struct {
	Handle            string                    `json:"handle"`
	Realm             string                    `json:"realm"`
	Provider          publicAgentProvider       `json:"provider"`
	AgentID           string                    `json:"agent_id"`
	Role              string                    `json:"role,omitempty"`
	Alias             string                    `json:"alias,omitempty"`
	Description       string                    `json:"description,omitempty"`
	Title             string                    `json:"title,omitempty"`
	LaunchCWD         string                    `json:"launch_cwd,omitempty"`
	Status            string                    `json:"status"` // "live" | "past" | "unknown"
	FirstSeenAt       int64                     `json:"first_seen_at"`
	LastActiveAt      int64                     `json:"last_active_at"`
	EndedAt           *int64                    `json:"ended_at,omitempty"`
	Revision          string                    `json:"revision"`
	Live              *publicAgentLiveView      `json:"live,omitempty"`
	Lineage           *publicAgentLineage       `json:"lineage,omitempty"`
	Terminals         []publicAgentTerminal     `json:"terminals"`
	Workspaces        []publicAgentWorkspace    `json:"workspaces"`
	CurrentWorkspaces []AgentWorkspaceRef       `json:"current_workspaces,omitempty"`
	LastWorkspace     *publicAgentLastWorkspace `json:"last_workspace,omitempty"`
	VisitCount        uint32                    `json:"visit_count"`
	HistoryTruncated  bool                      `json:"history_truncated,omitempty"`
	Visits            []publicAgentVisit        `json:"visits,omitempty"`
	Commands          publicAgentCommands       `json:"commands"`
}

// agentRefDescriptor is the exported JSON schema written to on-demand
// descriptor files and returned for Copy JSON. It deliberately omits private
// broker witnesses, authorities, draft scopes, and capability handles.
type agentRefDescriptor struct {
	Schema            string                    `json:"schema"`
	GeneratedAt       string                    `json:"generated_at"`
	Handle            string                    `json:"handle"`
	Realm             string                    `json:"realm"`
	Provider          publicAgentProvider       `json:"provider"`
	AgentID           string                    `json:"agent_id"`
	Role              string                    `json:"role,omitempty"`
	Alias             string                    `json:"alias,omitempty"`
	Description       string                    `json:"description,omitempty"`
	Title             string                    `json:"title,omitempty"`
	LaunchCWD         string                    `json:"launch_cwd,omitempty"`
	Status            string                    `json:"status"`
	LiveState         string                    `json:"live_state,omitempty"`
	FirstSeenAt       string                    `json:"first_seen_at"`
	LastActiveAt      string                    `json:"last_active_at"`
	EndedAt           *string                   `json:"ended_at,omitempty"`
	Lineage           *publicAgentLineage       `json:"lineage,omitempty"`
	CurrentTerminals  []publicAgentTerminal     `json:"current_terminals"`
	LastTerminal      *publicAgentTerminal      `json:"last_terminal,omitempty"`
	Terminals         []publicAgentTerminal     `json:"terminals"`
	CurrentWorkspaces []AgentWorkspaceRef       `json:"current_workspaces"`
	Workspaces        []publicAgentWorkspace    `json:"workspaces"`
	LastWorkspace     *publicAgentLastWorkspace `json:"last_workspace,omitempty"`
	VisitCount        uint32                    `json:"visit_count"`
	HistoryTruncated  bool                      `json:"history_truncated,omitempty"`
	Visits            []publicAgentVisit        `json:"visits"`
	Commands          publicAgentCommands       `json:"commands"`
}

func publicProviderInfo(kind string) publicAgentProvider {
	c := proto.CanonicalAgentKind(kind)
	switch c {
	case "antigravity":
		return publicAgentProvider{Kind: c, Label: "Antigravity", Monogram: "AG"}
	case "claude":
		return publicAgentProvider{Kind: c, Label: "Claude Code", Monogram: "CC"}
	case "codex":
		return publicAgentProvider{Kind: c, Label: "Codex", Monogram: "CX"}
	case "cursor":
		return publicAgentProvider{Kind: c, Label: "Cursor", Monogram: "CR"}
	case "grok-build":
		return publicAgentProvider{Kind: c, Label: "Grok Build", Monogram: "GB"}
	case "opencode":
		return publicAgentProvider{Kind: c, Label: "OpenCode", Monogram: "OC"}
	case "persea":
		return publicAgentProvider{Kind: c, Label: "Persea", Monogram: "PS"}
	default:
		words := strings.FieldsFunc(c, func(r rune) bool { return r == '-' || r == '_' })
		label := "Agent"
		mono := "AG"
		if len(words) > 0 {
			titled := make([]string, len(words))
			for i, w := range words {
				titled[i] = strings.ToUpper(w[:1]) + w[1:]
			}
			label = strings.Join(titled, " ")
			if len(words) >= 2 {
				mono = strings.ToUpper(words[0][:1] + words[1][:1])
			} else if len(c) >= 2 {
				mono = strings.ToUpper(c[:2])
			} else if len(c) == 1 {
				mono = strings.ToUpper(c)
			}
		}
		return publicAgentProvider{Kind: c, Label: label, Monogram: mono}
	}
}

func authorityDraftScopeString(a proto.Authority) string {
	b, err := json.Marshal([]any{
		a.Realm, a.Server, a.SelectorKind, a.SelectorValue, a.BootID, a.SessionID,
		a.UID, a.ServerPID, a.ServerStart, a.SessionCreated,
	})
	if err != nil {
		return ""
	}
	return string(b)
}

func sanitizeHandoffTextPart(raw string, maxRunes int) string {
	clean, ok := proto.SanitizeAgentText(raw, maxRunes)
	if !ok {
		return ""
	}
	clean = strings.ReplaceAll(clean, "`", "'")
	clean = strings.ReplaceAll(clean, "$(", "$ (")
	return strings.TrimSpace(clean)
}

func (s *Server) workspaceCatalog() map[string]string {
	if s.workspaces == nil || s.workspaceErr != nil {
		return nil
	}
	records, err := s.workspaces.list()
	if err != nil {
		return nil
	}
	out := make(map[string]string, len(records))
	for _, rec := range records {
		out[rec.WorkspaceID] = rec.Name
	}
	return out
}

func (s *Server) workspaceRefsBySession() map[string][]AgentWorkspaceRef {
	out := map[string][]AgentWorkspaceRef{}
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
			if !seen[key][rec.WorkspaceID] {
				seen[key][rec.WorkspaceID] = true
				out[key] = append(out[key], AgentWorkspaceRef{ID: rec.WorkspaceID, Name: rec.Name})
			}
		}
	}
	for key := range out {
		sort.Slice(out[key], func(i, j int) bool {
			if out[key][i].Name != out[key][j].Name {
				return out[key][i].Name < out[key][j].Name
			}
			return out[key][i].ID < out[key][j].ID
		})
	}
	return out
}

func (s *Server) activeAliasMap() map[string]string {
	out := map[string]string{}
	if s.aliases == nil || s.aliasErr != nil {
		return out
	}
	for _, rec := range s.aliases.list() {
		if rec.State == "active" {
			out[authorityKey(rec.Incarnation)] = rec.DisplayAlias
		}
	}
	return out
}

// observeRealmAgentInventory reconciles one broker inventory result into the
// durable agent registry and returns live summaries for enriching inventory
// projections.
func (s *Server) observeRealmAgentInventory(
	realm config.Realm,
	res realmInventoryResult,
	fetch realmFetch,
	aliasByAuth map[string]string,
	wsBySession map[string][]AgentWorkspaceRef,
	clearedHint *agentClearedHint,
) (map[string]agentLiveSummary, []agentUnresolvedPane, bool) {
	if s.agentRegistry == nil || s.agentRegistryErr != nil || res.err != nil {
		return nil, nil, false
	}
	completeServers := map[string]bool{}
	completeSessionServers := map[string]bool{}
	incompleteRealm := false
	var sessions []agentObservedSession
	for _, bs := range res.servers {
		if bs.Status == "ok" && bs.Error == "" {
			completeSessionServers[bs.Label] = true
			if !bs.AgentTruncated {
				completeServers[bs.Label] = true
			} else {
				incompleteRealm = true
			}
		} else if bs.Status != "no_server" {
			incompleteRealm = true
		}
		appendObserved := func(list []proto.Session, ephemeral bool) {
			for _, ss := range list {
				if !ss.Authority.Valid() || ss.Authority.Realm != realm.Name || ss.Authority.Server != bs.Label || ss.Authority.UID != realm.BrokerUID {
					continue
				}
				var witness *proto.AgentWitness
				if ss.AgentWitness != nil && ss.AgentWitness.Valid() {
					witness = ss.AgentWitness.Clone()
				}
				var workspaces []AgentWorkspaceRef
				if !ephemeral {
					workspaces = wsBySession[sessionMetadataKey(realm.Name, bs.Label, ss.Name)]
				}
				sessions = append(sessions, agentObservedSession{
					Server:        bs.Label,
					Terminal:      ss.Name,
					TerminalAlias: aliasByAuth[authorityKey(ss.Authority)],
					Ephemeral:     ephemeral,
					Authority:     ss.Authority,
					Agent:         bindAgentOccupant(ss.Agent),
					Witness:       witness,
					Workspaces:    workspaces,
				})
			}
		}
		appendObserved(bs.Sessions, false)
		appendObserved(bs.EphemeralSessions, true)
	}
	summaries, unresolved, accepted, err := s.agentRegistry.observeRealm(agentRealmObservation{
		Realm:                  realm.Name,
		BrokerUID:              realm.BrokerUID,
		Fetch:                  fetch,
		CompleteServers:        completeServers,
		CompleteSessionServers: completeSessionServers,
		IncompleteRealm:        incompleteRealm,
		Sessions:               sessions,
		ClearedHint:            clearedHint,
	})
	if err != nil {
		return nil, nil, false
	}
	return summaries, unresolved, accepted
}

func applyLiveSummaryToOccupant(occ *proto.AgentOccupant, auth proto.Authority, summaries map[string]agentLiveSummary) {
	if occ == nil || len(summaries) == 0 || occ.ID == "" {
		return
	}
	if sum, ok := summaries[agentSummaryKey(auth, occ.Kind, occ.ID)]; ok {
		occ.Handle = sum.Handle
		occ.Alias = sum.Alias
		occ.FirstSeenAt = sum.FirstSeenAt
		occ.LastActiveAt = sum.LastActiveAt
		occ.Revision = sum.Revision
		if sum.Lineage != nil {
			ln := *sum.Lineage
			occ.Lineage = &ln
		}
	}
}

func (s *Server) probeAgentPaneCtx(ctx context.Context, pane agentUnresolvedPane) string {
	realm, ok := s.findRealmConfig(pane.Authority.Realm)
	if !ok || realm.BrokerUID != pane.Authority.UID {
		return proto.AgentWitnessUnavailable
	}
	probeGen := pane.MarkerGen
	if probeGen == "" && pane.WitnessSource == proto.AgentWitnessSourceInferred && pane.ProcessPID > 0 && pane.ProcessStart > 0 {
		probeGen = fmt.Sprintf("proc-%d-%d", pane.ProcessPID, pane.ProcessStart)
	}
	if !proto.ValidAgentPaneID(pane.PaneID) || !proto.ValidAgentGen(probeGen) || !proto.ValidAgentKind(pane.Kind) || !proto.ValidAgentID(pane.AgentID) {
		return proto.AgentWitnessUnavailable
	}
	c, err := dialContext(ctx, realm.Socket, realm.BrokerUID)
	if err != nil {
		return proto.AgentWitnessUnavailable
	}
	defer c.Close()
	caps, err := helloCaps(c)
	if err != nil || !caps.HasCapability(proto.BrokerCapabilityAgentSnapshot) {
		return proto.AgentWitnessUnavailable
	}
	req := proto.Control{
		Type:      proto.ControlAgentProbe,
		Authority: &pane.Authority,
		Pane:      pane.PaneID,
		AgentGen:  probeGen,
		AgentKind: proto.CanonicalAgentKind(pane.Kind),
		AgentID:   pane.AgentID,
	}
	if err := writeControl(c, req); err != nil {
		return proto.AgentWitnessUnavailable
	}
	frame, err := proto.ReadFrame(c)
	if err != nil || frame.Type != proto.FrameControl {
		return proto.AgentWitnessUnavailable
	}
	reply, err := proto.DecodeControl(frame.Payload)
	if err != nil || reply.Type != proto.ControlAgentProbeOK {
		return proto.AgentWitnessUnavailable
	}
	return reply.Mode
}

type liveSessionLookupResult struct {
	aliveByAuth               map[string]bool
	nameByAuth                map[string]string
	aliasByAuth               map[string]string
	ephemeralByAuth           map[string]bool
	panePathByAuth            map[string]string
	panePathLossyByAuth       map[string]bool
	unavailableAuths          map[string]bool
	unavailableHandles        map[string]bool
	unavailableProbeKinds     map[string]bool
	inventoryUnavailableKinds map[string]bool
	inventoryUnavailableAny   bool
	allComplete               bool
}

func (l liveSessionLookupResult) completeForRecord(rec AgentRegistryRecord) bool {
	if !l.allComplete {
		return false
	}
	if l.unavailableHandles[rec.Handle] {
		return false
	}
	for _, v := range rec.Visits {
		if v.EndedAt == nil && l.unavailableAuths[authorityKey(v.Authority)] {
			return false
		}
	}
	return true
}

func emptyLiveSessionLookup() liveSessionLookupResult {
	return liveSessionLookupResult{
		aliveByAuth:               map[string]bool{},
		nameByAuth:                map[string]string{},
		aliasByAuth:               map[string]string{},
		ephemeralByAuth:           map[string]bool{},
		panePathByAuth:            map[string]string{},
		panePathLossyByAuth:       map[string]bool{},
		unavailableAuths:          map[string]bool{},
		unavailableHandles:        map[string]bool{},
		unavailableProbeKinds:     map[string]bool{},
		inventoryUnavailableKinds: map[string]bool{},
		allComplete:               false,
	}
}

func (s *Server) cachedLiveSessionLookup(ctx context.Context, targetRealm string) liveSessionLookupResult {
	allowed := map[string]bool{}
	for _, r := range s.cfg.Realms {
		if s.agentRealmAllowed(ctx, r) {
			allowed[r.Name] = true
		}
	}
	alive, names := s.agentRegistry.cachedLiveAuths(targetRealm, allowed)
	aliases := map[string]string{}
	if len(alive) > 0 {
		for ak, al := range s.activeAliasMap() {
			if alive[ak] {
				aliases[ak] = al
			}
		}
	}
	return liveSessionLookupResult{
		aliveByAuth:               alive,
		nameByAuth:                names,
		aliasByAuth:               aliases,
		ephemeralByAuth:           map[string]bool{},
		panePathByAuth:            map[string]string{},
		panePathLossyByAuth:       map[string]bool{},
		unavailableAuths:          map[string]bool{},
		unavailableHandles:        map[string]bool{},
		unavailableProbeKinds:     map[string]bool{},
		inventoryUnavailableKinds: map[string]bool{},
		allComplete:               false,
	}
}

func (s *Server) liveSessionLookup(ctx context.Context, targetRealm string, probeUnresolved bool) liveSessionLookupResult {
	out := liveSessionLookupResult{
		aliveByAuth:               map[string]bool{},
		nameByAuth:                map[string]string{},
		aliasByAuth:               map[string]string{},
		ephemeralByAuth:           map[string]bool{},
		panePathByAuth:            map[string]string{},
		panePathLossyByAuth:       map[string]bool{},
		unavailableAuths:          map[string]bool{},
		unavailableHandles:        map[string]bool{},
		unavailableProbeKinds:     map[string]bool{},
		inventoryUnavailableKinds: map[string]bool{},
		allComplete:               true,
	}
	aliasByAuth := s.activeAliasMap()
	wsBySession := s.workspaceRefsBySession()

	var realms []config.Realm
	if targetRealm != "" {
		if r, ok := s.findRealmConfig(targetRealm); ok && s.agentRealmAllowed(ctx, r) {
			realms = []config.Realm{r}
		} else {
			out.allComplete = false
			return out
		}
	} else {
		for _, r := range s.cfg.Realms {
			if s.agentRealmAllowed(ctx, r) {
				realms = append(realms, r)
			}
		}
	}
	if len(realms) == 0 {
		return out
	}
	results := make([]realmInventoryResult, len(realms))
	var wg sync.WaitGroup
	wg.Add(len(realms))
	for i, realm := range realms {
		go func() {
			defer wg.Done()
			started := s.inventoryClock.Add(1)
			res := fetchRealmInventoryCtx(ctx, realm)
			res.fetch = realmFetch{started: started, ended: s.inventoryClock.Add(1)}
			results[i] = res
		}()
	}
	wg.Wait()
	for i, realm := range realms {
		res := results[i]
		if res.err != nil {
			out.allComplete = false
			continue
		}
		_, unresolved, accepted := s.observeRealmAgentInventory(realm, res, res.fetch, aliasByAuth, wsBySession, nil)
		if !accepted {
			out.allComplete = false
		}
		for _, bs := range res.servers {
			if bs.Status != "ok" || bs.Error != "" {
				out.allComplete = false
				continue
			}
			if bs.AgentTruncated {
				out.allComplete = false
			}
			recordLive := func(list []proto.Session, ephemeral bool) {
				for _, ss := range list {
					if !ss.Authority.Valid() {
						continue
					}
					ak := authorityKey(ss.Authority)
					if ss.AgentWitness != nil && ss.AgentWitness.Evidence == proto.AgentWitnessUnavailable {
						out.unavailableAuths[ak] = true
						if ss.Agent != nil && ss.Agent.Kind != "" {
							if canon := proto.CanonicalAgentKind(ss.Agent.Kind); canon != "" {
								out.inventoryUnavailableKinds[canon] = true
							} else {
								out.inventoryUnavailableAny = true
							}
						} else {
							out.inventoryUnavailableAny = true
						}
					}
					out.aliveByAuth[ak] = true
					out.ephemeralByAuth[ak] = ephemeral
					if ss.Name != "" {
						out.nameByAuth[ak] = ss.Name
					}
					if al := aliasByAuth[ak]; al != "" {
						out.aliasByAuth[ak] = al
					}
					if ss.PanePath != "" {
						out.panePathByAuth[ak] = ss.PanePath
						if ss.PanePathLossy {
							out.panePathLossyByAuth[ak] = true
						}
					}
				}
			}
			recordLive(bs.Sessions, false)
			recordLive(bs.EphemeralSessions, true)
		}
		if probeUnresolved && len(unresolved) > 0 {
			for _, u := range unresolved {
				ev := s.probeAgentPaneCtx(ctx, u)
				if ev == proto.AgentWitnessUnavailable {
					out.unavailableHandles[u.Handle] = true
					out.unavailableAuths[authorityKey(u.Authority)] = true
					if canon := proto.CanonicalAgentKind(u.Kind); canon != "" {
						out.unavailableProbeKinds[canon] = true
					}
				}
				s.agentRegistry.reconcilePaneProbe(u, ev)
			}
			s.agentRegistry.recordRealmProbed(realm.Name)
		}
	}
	return out
}

type projectedTerminalAgg struct {
	ak       string
	pub      publicAgentTerminal
	lastSeen time.Time
	maxVisit uint32
	hasOpen  bool
}

func buildPublicLineage(rec AgentRegistryRecord, linMap map[string]resolvedAgentLineage) *publicAgentLineage {
	hasAutoOverride := rec.ParentAgentID != "" && (rec.ManualParentHandle != "" || rec.LineageUnlinked)
	ln, ok := linMap[rec.Handle]
	hasLin := ok && (ln.ParentHandle != "" || ln.ParentAgentID != "" || len(ln.ChildHandles) > 0)
	if !hasLin && !hasAutoOverride {
		return nil
	}
	pub := &publicAgentLineage{
		ParentHandle:  ln.ParentHandle,
		ParentAgentID: ln.ParentAgentID,
		Kind:          ln.Kind,
		Source:        ln.Source,
		RootHandle:    ln.RootHandle,
		HasAutoParent: hasAutoOverride,
	}
	if len(ln.ChildHandles) > 0 {
		pub.ChildHandles = append([]string(nil), ln.ChildHandles...)
	}
	if ln.ParentHandle != "" {
		pub.Parent = &publicAgentLineageParent{
			Handle:   ln.ParentHandle,
			Label:    ln.ParentLabel,
			Provider: publicProviderInfo(ln.ParentKind),
		}
	}
	return pub
}

func projectAgentRecord(
	rec AgentRegistryRecord,
	includeVisits bool,
	includeDraftScope bool,
	live liveSessionLookupResult,
	wsBySession map[string][]AgentWorkspaceRef,
	wsCatalog map[string]string,
	linMap map[string]resolvedAgentLineage,
) publicAgentSessionView {
	view, _ := projectAgentRecordWithTerminals(rec, includeVisits, includeDraftScope, live, wsBySession, wsCatalog, linMap)
	return view
}

func projectAgentRecordWithTerminals(
	rec AgentRegistryRecord,
	includeVisits bool,
	includeDraftScope bool,
	live liveSessionLookupResult,
	wsBySession map[string][]AgentWorkspaceRef,
	wsCatalog map[string]string,
	linMap map[string]resolvedAgentLineage,
) (publicAgentSessionView, []projectedTerminalAgg) {
	effStatus := "past"
	if rec.Status == "live" {
		if rec.Unverified {
			effStatus = "unknown"
		} else {
			effStatus = "live"
		}
	}

	// Aggregate terminals (newest first, up to 8) and workspaces with visit counts.
	// Terminal liveness and aggregation are strictly incarnation-bound (authorityKey),
	// never joined on mutable session names, so a recreated or renamed same-name
	// terminal is never confused with an ended historical session.
	termMap := map[string]*projectedTerminalAgg{}
	wsMap := map[string]*publicAgentWorkspace{}
	var latestLiveVisit *AgentVisitRecord
	openLiveVisits := 0

	for i := range rec.Visits {
		v := &rec.Visits[i]
		isOpen := v.EndedAt == nil
		if isOpen {
			openLiveVisits++
			latestLiveVisit = v
		}
		ak := authorityKey(v.Authority)
		visitAlive := live.aliveByAuth[ak]
		visitName := v.Terminal
		visitAlias := v.TerminalAlias
		if visitAlive {
			if liveName := live.nameByAuth[ak]; liveName != "" {
				visitName = liveName
			}
			if liveAl := live.aliasByAuth[ak]; liveAl != "" {
				visitAlias = liveAl
			}
		}
		visitLast := v.LastActiveAt
		if v.EndedAt != nil && v.EndedAt.After(visitLast) {
			visitLast = *v.EndedAt
		}
		visitEphemeral := v.Ephemeral
		if visitAlive {
			if eph, known := live.ephemeralByAuth[ak]; known {
				visitEphemeral = eph
			}
		}
		agg, ok := termMap[ak]
		if !ok {
			agg = &projectedTerminalAgg{
				ak:       ak,
				lastSeen: visitLast,
				maxVisit: v.Visit,
				pub: publicAgentTerminal{
					Realm:       rec.Realm,
					Server:      v.Server,
					Name:        visitName,
					Alias:       visitAlias,
					Ephemeral:   visitEphemeral,
					Visits:      0,
					FirstSeenAt: v.StartedAt.Unix(),
					LastSeenAt:  visitLast.Unix(),
					Alive:       visitAlive,
				},
			}
			termMap[ak] = agg
		}
		agg.pub.Visits++
		if isOpen {
			agg.hasOpen = true
		}
		if v.Visit >= agg.maxVisit {
			agg.maxVisit = v.Visit
			agg.pub.Ephemeral = visitEphemeral
		}
		if v.StartedAt.Unix() < agg.pub.FirstSeenAt {
			agg.pub.FirstSeenAt = v.StartedAt.Unix()
		}
		if visitLast.After(agg.lastSeen) {
			agg.lastSeen = visitLast
			agg.pub.LastSeenAt = visitLast.Unix()
		}
		if visitAlive {
			agg.pub.Alive = true
			agg.pub.Name = visitName
			agg.pub.Ephemeral = visitEphemeral
			if pp := live.panePathByAuth[ak]; pp != "" {
				agg.pub.PanePath = pp
				agg.pub.PanePathLossy = live.panePathLossyByAuth[ak]
			}
			if visitAlias != "" {
				agg.pub.Alias = visitAlias
			}
			if includeDraftScope && v.Authority.Valid() {
				agg.pub.DraftScope = authorityDraftScopeString(v.Authority)
			}
		} else if !agg.pub.Alive && visitAlias != "" {
			agg.pub.Alias = visitAlias
		}
		for _, w := range v.Workspaces {
			wsEntry, wok := wsMap[w.ID]
			if !wok {
				wsEntry = &publicAgentWorkspace{ID: w.ID, Name: w.Name, Visits: 0}
				wsMap[w.ID] = wsEntry
			}
			wsEntry.Visits++
			if w.Name != "" {
				wsEntry.Name = w.Name
			}
		}
	}

	aggs := make([]projectedTerminalAgg, 0, len(termMap))
	for _, agg := range termMap {
		aggs = append(aggs, *agg)
	}
	// Deterministic full-precision ordering: sub-second lastSeen DESC, highest
	// visit number DESC, then authority key ASC (never dependent on map order).
	sort.Slice(aggs, func(i, j int) bool {
		if !aggs[i].lastSeen.Equal(aggs[j].lastSeen) {
			return aggs[i].lastSeen.After(aggs[j].lastSeen)
		}
		if aggs[i].maxVisit != aggs[j].maxVisit {
			return aggs[i].maxVisit > aggs[j].maxVisit
		}
		return aggs[i].ak < aggs[j].ak
	})
	// Cap summary terminals to 8 while returning the full sorted aggregate
	// slice so buildAgentRefDescriptor never drops a live open terminal behind
	// 8+ newer closed incarnations.
	summaryCount := len(aggs)
	if summaryCount > 8 {
		summaryCount = 8
	}
	terminals := make([]publicAgentTerminal, summaryCount)
	for i := 0; i < summaryCount; i++ {
		terminals[i] = aggs[i].pub
	}

	workspaces := make([]publicAgentWorkspace, 0, len(wsMap))
	for _, w := range wsMap {
		workspaces = append(workspaces, *w)
	}
	sort.Slice(workspaces, func(i, j int) bool {
		if workspaces[i].Visits != workspaces[j].Visits {
			return workspaces[i].Visits > workspaces[j].Visits
		}
		return workspaces[i].Name < workspaces[j].Name
	})

	// Current workspaces come strictly from live workspace membership; when a
	// terminal is no longer in any workspace, return an empty slice rather than
	// falling back to accumulated historical memberships.
	var currentWorkspaces []AgentWorkspaceRef
	if latestLiveVisit != nil {
		k := sessionMetadataKey(rec.Realm, latestLiveVisit.Server, latestLiveVisit.Terminal)
		if cur := wsBySession[k]; len(cur) > 0 {
			currentWorkspaces = append([]AgentWorkspaceRef(nil), cur...)
		}
	}

	var endedUnix *int64
	if rec.EndedAt != nil && !rec.EndedAt.IsZero() {
		ts := rec.EndedAt.Unix()
		endedUnix = &ts
	}

	cmds := publicAgentCommands{
		Describe: fmt.Sprintf("persea-terminal agent describe %s --json", rec.Handle),
	}
	// Only emit actionable guarded read commands when the open live visit is
	// backed by a read-eligible hook fence (suppress for process/inferred witnesses).
	visitReadEligible := latestLiveVisit != nil && (latestLiveVisit.ReadEligible || (latestLiveVisit.WitnessSource == "" && latestLiveVisit.MarkerGen != ""))
	if effStatus == "live" && openLiveVisits == 1 && visitReadEligible && latestLiveVisit.PaneID != "" && latestLiveVisit.MarkerGen != "" {
		cmds.Read = fmt.Sprintf("persea-terminal agent read %s --lines 80", rec.Handle)
	}

	var liveView *publicAgentLiveView
	if effStatus == "live" && latestLiveVisit != nil {
		state := rec.LiveState
		if state == "" {
			state = proto.AgentStateUnknown
		}
		presence := rec.LivePresence
		if presence == "" {
			presence = proto.AgentPresenceReported
		}
		liveAK := authorityKey(latestLiveVisit.Authority)
		liveEphemeral := latestLiveVisit.Ephemeral
		if eph, known := live.ephemeralByAuth[liveAK]; known {
			liveEphemeral = eph
		}
		lv := &publicAgentLiveView{
			State:         state,
			Presence:      presence,
			Server:        latestLiveVisit.Server,
			Terminal:      latestLiveVisit.Terminal,
			Ephemeral:     liveEphemeral,
			PanePath:      live.panePathByAuth[liveAK],
			PanePathLossy: live.panePathLossyByAuth[liveAK],
			Visit:         latestLiveVisit.Visit,
		}
		if includeDraftScope && latestLiveVisit.Authority.Valid() {
			lv.DraftScope = authorityDraftScopeString(latestLiveVisit.Authority)
		}
		liveView = lv
	}

	var visits []publicAgentVisit
	if includeVisits {
		visits = make([]publicAgentVisit, 0, len(rec.Visits))
		for _, v := range rec.Visits {
			pv := publicAgentVisit{
				Visit:        v.Visit,
				Server:       v.Server,
				Terminal:     v.Terminal,
				Alias:        v.TerminalAlias,
				Ephemeral:    v.Ephemeral,
				StartedAt:    v.StartedAt.UTC().Format(time.RFC3339),
				LastActiveAt: v.LastActiveAt.UTC().Format(time.RFC3339),
				EndReason:    v.EndReason,
				LaunchCWD:    v.LaunchCWD,
				Workspaces:   v.Workspaces,
			}
			if v.EndedAt != nil && !v.EndedAt.IsZero() {
				s := v.EndedAt.UTC().Format(time.RFC3339)
				pv.EndedAt = &s
			}
			visits = append(visits, pv)
		}
	}

	var lastWorkspace *publicAgentLastWorkspace
	if ref, hasWS, deleted := resolveRecordLastWorkspace(&rec, wsCatalog); hasWS {
		lastWorkspace = &publicAgentLastWorkspace{
			ID:      ref.ID,
			Name:    ref.Name,
			Deleted: deleted,
		}
	}

	return publicAgentSessionView{
		Handle:            rec.Handle,
		Realm:             rec.Realm,
		Provider:          publicProviderInfo(rec.Kind),
		AgentID:           rec.AgentID,
		Role:              rec.Role,
		Alias:             rec.Alias,
		Description:       rec.Description,
		Title:             rec.Title,
		LaunchCWD:         rec.LaunchCWD,
		Status:            effStatus,
		FirstSeenAt:       rec.FirstSeenAt.Unix(),
		LastActiveAt:      rec.LastActiveAt.Unix(),
		EndedAt:           endedUnix,
		Revision:          strconv.FormatUint(rec.Revision, 10),
		Live:              liveView,
		Lineage:           buildPublicLineage(rec, linMap),
		Terminals:         terminals,
		Workspaces:        workspaces,
		CurrentWorkspaces: currentWorkspaces,
		LastWorkspace:     lastWorkspace,
		VisitCount:        rec.VisitCount,
		HistoryTruncated:  rec.HistoryTruncated,
		Visits:            visits,
		Commands:          cmds,
	}, aggs
}

func buildAgentRefDescriptor(
	rec AgentRegistryRecord,
	live liveSessionLookupResult,
	wsBySession map[string][]AgentWorkspaceRef,
	wsCatalog map[string]string,
	linMap map[string]resolvedAgentLineage,
	now time.Time,
	omitLaunchPaths bool,
) agentRefDescriptor {
	view, termAggs := projectAgentRecordWithTerminals(rec, true, false, live, wsBySession, wsCatalog, linMap)
	cmds := view.Commands
	status := "ended"
	liveState := ""
	if view.Status == "live" {
		if !live.completeForRecord(rec) {
			// Incomplete or discarded live refresh cannot corroborate a
			// previously live agent: downgrade to unknown and suppress
			// actionable read commands across both describe and materialized
			// descriptor files.
			status = "unknown"
			cmds.Read = ""
		} else {
			status = "live"
			if view.Live != nil {
				liveState = view.Live.State
			}
		}
	} else if view.Status == "unknown" {
		status = "unknown"
		cmds.Read = ""
	}
	var endedStr *string
	if rec.EndedAt != nil && !rec.EndedAt.IsZero() {
		s := rec.EndedAt.UTC().Format(time.RFC3339)
		endedStr = &s
	}
	curTerms := make([]publicAgentTerminal, 0)
	if status == "live" {
		for _, agg := range termAggs {
			if agg.hasOpen && agg.pub.Alive {
				curTerms = append(curTerms, agg.pub)
			}
		}
	}
	terminals := append([]publicAgentTerminal(nil), view.Terminals...)
	if omitLaunchPaths {
		for i := range curTerms {
			curTerms[i].PanePath = ""
			curTerms[i].PanePathLossy = false
		}
		for i := range terminals {
			terminals[i].PanePath = ""
			terminals[i].PanePathLossy = false
		}
	}
	var lastTerm *publicAgentTerminal
	if len(terminals) > 0 {
		cp := terminals[0]
		lastTerm = &cp
	}
	curWS := view.CurrentWorkspaces
	if curWS == nil {
		curWS = []AgentWorkspaceRef{}
	}
	launchCWD := rec.LaunchCWD
	visits := append([]publicAgentVisit(nil), view.Visits...)
	if omitLaunchPaths {
		launchCWD = ""
		for i := range visits {
			visits[i].LaunchCWD = ""
		}
	}
	return agentRefDescriptor{
		Schema:            "persea.agent-session/v1",
		GeneratedAt:       now.UTC().Format(time.RFC3339),
		Handle:            rec.Handle,
		Realm:             rec.Realm,
		Provider:          view.Provider,
		AgentID:           rec.AgentID,
		Role:              rec.Role,
		Alias:             rec.Alias,
		Description:       rec.Description,
		Title:             rec.Title,
		LaunchCWD:         launchCWD,
		Status:            status,
		LiveState:         liveState,
		FirstSeenAt:       rec.FirstSeenAt.UTC().Format(time.RFC3339),
		LastActiveAt:      rec.LastActiveAt.UTC().Format(time.RFC3339),
		EndedAt:           endedStr,
		Lineage:           view.Lineage,
		CurrentTerminals:  curTerms,
		LastTerminal:      lastTerm,
		Terminals:         terminals,
		CurrentWorkspaces: curWS,
		Workspaces:        view.Workspaces,
		LastWorkspace:     view.LastWorkspace,
		VisitCount:        rec.VisitCount,
		HistoryTruncated:  rec.HistoryTruncated,
		Visits:            visits,
		Commands:          cmds,
	}
}

func formatAgentRefHandoffText(desc agentRefDescriptor, stagedPath, expiresAt string, crossRealm bool) string {
	tmuxName := ""
	tmuxIsLast := false
	if desc.Status == "live" && len(desc.CurrentTerminals) > 0 {
		tmuxName = desc.CurrentTerminals[0].Name
	} else if desc.LastTerminal != nil {
		tmuxName = desc.LastTerminal.Name
		tmuxIsLast = desc.Status != "live"
	}
	expiresDate := ""
	if expiresAt != "" {
		if t, err := time.Parse(time.RFC3339, expiresAt); err == nil {
			expiresDate = t.UTC().Format("2006-01-02")
		} else if len(expiresAt) >= 10 && agentRefDateRE.MatchString(expiresAt[:10]) {
			expiresDate = expiresAt[:10]
		}
	}
	return formatAgentRefLine(agentRefLineFields{
		Handle:      desc.Handle,
		Realm:       desc.Realm,
		Kind:        desc.Provider.Kind,
		Role:        desc.Role,
		Name:        desc.Alias,
		Tmux:        tmuxName,
		TmuxIsLast:  tmuxIsLast,
		SID:         desc.AgentID,
		JSONPath:    stagedPath,
		ExpiresDate: expiresDate,
		CrossRealm:  crossRealm,
		DescribeCmd: desc.Commands.Describe,
	})
}

func parseSinceDuration(raw string) (time.Duration, bool) {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return 0, true
	}
	if strings.HasSuffix(s, "d") {
		days, err := strconv.Atoi(strings.TrimSuffix(s, "d"))
		if err != nil || days <= 0 || days > 3650 {
			return 0, false
		}
		return time.Duration(days) * 24 * time.Hour, true
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 || d > 3650*24*time.Hour {
		return 0, false
	}
	return d, true
}

func parseAgentIfMatchRevision(raw string) (*uint64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, true
	}
	s = strings.TrimPrefix(s, "W/")
	s = strings.Trim(s, `"`)
	rev, err := strconv.ParseUint(s, 10, 64)
	if err != nil || rev == 0 {
		return nil, false
	}
	return &rev, true
}

func (s *Server) agentRegistryReady(w http.ResponseWriter) bool {
	if s.agentRegistry == nil || s.agentRegistryErr != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return false
	}
	return true
}

func (s *Server) agentRegistryPeerUIDFilter(r *http.Request) *uint32 {
	if peer, ok := agentPeerFromContext(r.Context()); ok {
		uid := peer.uid
		return &uid
	}
	return nil
}

// listAgentSessions serves both GET /api/agent-sessions (browser) and
// GET /api/agent/v1/agent-sessions (agent API / CLI).
func (s *Server) listAgentSessions(w http.ResponseWriter, r *http.Request) {
	if !s.agentRegistryReady(w) {
		return
	}
	q := r.URL.Query()
	for k, vals := range q {
		switch k {
		case "status", "q", "workspace", "last_workspace", "terminal", "terminal_incarnation", "kind", "role", "realm", "since", "limit", "cursor", "refresh", "lineage":
			if len(vals) != 1 {
				writeAgentError(w, http.StatusBadRequest, "invalid_request", "duplicate query parameter "+k)
				return
			}
		default:
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "unsupported query parameter "+k)
			return
		}
	}
	status := strings.ToLower(strings.TrimSpace(q.Get("status")))
	if status == "" {
		status = "all"
	}
	if status != "live" && status != "past" && status != "ended" && status != "all" {
		writeAgentError(w, http.StatusBadRequest, "invalid_status", "status must be live, past, or all")
		return
	}
	lineageOnly := false
	if rawLin := strings.TrimSpace(q.Get("lineage")); rawLin != "" {
		if rawLin == "1" || rawLin == "true" {
			lineageOnly = true
		} else if rawLin != "0" && rawLin != "false" {
			writeAgentError(w, http.StatusBadRequest, "invalid_lineage", "lineage must be 0 or 1")
			return
		}
	}
	since, ok := parseSinceDuration(q.Get("since"))
	if !ok {
		writeAgentError(w, http.StatusBadRequest, "invalid_since", "invalid since duration")
		return
	}
	maxLim := 100
	limit := 50
	if lineageOnly {
		maxLim = 500
		limit = 500
	}
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		n, err := strconv.Atoi(rawLim)
		if err != nil || n < 1 || n > maxLim {
			writeAgentError(w, http.StatusBadRequest, "invalid_limit", fmt.Sprintf("limit must be between 1 and %d", maxLim))
			return
		}
		limit = n
	}

	// Refresh live inventory so terminal `alive` flags and recent transitions
	// are fresh. When refresh=0 is requested, reuse the registry's cached
	// incarnation-pinned live authorities so past-agent terminal liveness stays
	// accurate without triggering extra broker round-trips.
	var live liveSessionLookupResult
	if q.Get("refresh") != "0" {
		live = s.liveSessionLookup(r.Context(), strings.TrimSpace(q.Get("realm")), false)
	} else {
		live = s.cachedLiveSessionLookup(r.Context(), strings.TrimSpace(q.Get("realm")))
	}
	wsBySession := s.workspaceRefsBySession()
	wsCatalog := s.workspaceCatalog()

	isBrowser := !strings.HasPrefix(r.URL.Path, "/api/agent/v1/")
	peerUID := s.agentRegistryPeerUIDFilter(r)
	termInc := strings.TrimSpace(q.Get("terminal_incarnation"))
	if termInc != "" {
		if !isBrowser || len(termInc) > 512 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "invalid terminal_incarnation parameter")
			return
		}
	}

	items, linMap, nextCursor, counts, err := s.agentRegistry.list(agentRegistryFilter{
		Realm:               strings.TrimSpace(q.Get("realm")),
		BrokerUID:           peerUID,
		Status:              status,
		Kind:                strings.TrimSpace(q.Get("kind")),
		Role:                strings.TrimSpace(q.Get("role")),
		Workspace:           strings.TrimSpace(q.Get("workspace")),
		LastWorkspace:       strings.TrimSpace(q.Get("last_workspace")),
		Terminal:            strings.TrimSpace(q.Get("terminal")),
		TerminalIncarnation: termInc,
		WorkspaceCatalog:    wsCatalog,
		Query:               strings.TrimSpace(q.Get("q")),
		Since:               since,
		Limit:               limit,
		Cursor:              strings.TrimSpace(q.Get("cursor")),
		LineageOnly:         lineageOnly,
	})
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	projected := make([]publicAgentSessionView, 0, len(items))
	for _, rec := range items {
		projected = append(projected, projectAgentRecord(rec, false, isBrowser, live, wsBySession, wsCatalog, linMap))
	}
	resp := map[string]any{
		"items":  projected,
		"counts": counts,
	}
	if nextCursor != "" {
		resp["next_cursor"] = nextCursor
	}
	writeAgentJSON(w, http.StatusOK, resp)
}

func (s *Server) getAgentSessionDetail(w http.ResponseWriter, r *http.Request) {
	if !s.agentRegistryReady(w) {
		return
	}
	handle := strings.TrimSpace(r.PathValue("handle"))
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	rec, found, err := s.agentRegistry.get(handle)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	if !found {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	if peerUID := s.agentRegistryPeerUIDFilter(r); peerUID != nil && rec.BrokerUID != *peerUID {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	live := s.liveSessionLookup(r.Context(), rec.Realm, false)
	if refreshed, ok, gerr := s.agentRegistry.get(handle); gerr == nil && ok {
		rec = refreshed
	}
	wsBySession := s.workspaceRefsBySession()
	wsCatalog := s.workspaceCatalog()
	linMap := s.agentRegistry.lineageMap()
	isBrowser := !strings.HasPrefix(r.URL.Path, "/api/agent/v1/")
	view := projectAgentRecord(rec, true, isBrowser, live, wsBySession, wsCatalog, linMap)
	writeAgentJSON(w, http.StatusOK, view)
}

func (s *Server) patchAgentSession(w http.ResponseWriter, r *http.Request) {
	if !s.agentRegistryReady(w) {
		return
	}
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	handle := strings.TrimSpace(r.PathValue("handle"))
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	expectedRev, ok := parseAgentIfMatchRevision(r.Header.Get("If-Match"))
	if !ok {
		writeAgentError(w, http.StatusBadRequest, "invalid_if_match", "invalid If-Match revision")
		return
	}
	var body struct {
		Alias        *string `json:"alias"`
		Description  *string `json:"description"`
		ParentHandle *string `json:"parent_handle"`
		LineageKind  *string `json:"lineage_kind"`
	}
	if err := decodeBoundedJSON(w, r, 4096, &body); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeAgentError(w, http.StatusRequestEntityTooLarge, "request_too_large", "")
			return
		}
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		return
	}
	if body.Alias == nil && body.Description == nil && body.ParentHandle == nil && body.LineageKind == nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "alias, description, or lineage field is required")
		return
	}
	if (body.ParentHandle != nil || body.LineageKind != nil) && expectedRev == nil {
		writeAgentError(w, http.StatusPreconditionRequired, "if_match_required", "If-Match revision header is required for lineage updates")
		return
	}
	peerUID := s.agentRegistryPeerUIDFilter(r)
	updated, err := s.agentRegistry.annotate(handle, expectedRev, peerUID, body.Alias, body.Description, body.ParentHandle, body.LineageKind)
	if err != nil {
		switch {
		case errors.Is(err, errAgentRegistryNotFound), errors.Is(err, errAgentRegistryForbidden):
			writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		case errors.Is(err, errAgentRegistryInvalidLineage):
			writeAgentError(w, http.StatusBadRequest, "invalid_lineage", err.Error())
		case errors.Is(err, errAgentRegistryValidation):
			code := "invalid_description"
			if strings.Contains(err.Error(), "alias") {
				code = "invalid_alias"
			}
			writeAgentError(w, http.StatusBadRequest, code, err.Error())
		case errors.Is(err, errAgentRegistryConflict):
			wsBySession := s.workspaceRefsBySession()
			wsCatalog := s.workspaceCatalog()
			linMap := s.agentRegistry.lineageMap()
			isBrowser := !strings.HasPrefix(r.URL.Path, "/api/agent/v1/")
			live := s.cachedLiveSessionLookup(r.Context(), updated.Realm)
			view := projectAgentRecord(updated, false, isBrowser, live, wsBySession, wsCatalog, linMap)
			writeAgentJSON(w, http.StatusConflict, map[string]any{
				"error":  "revision_conflict",
				"record": view,
			})
		case errors.Is(err, errAgentRegistryFull):
			writeAgentError(w, http.StatusInsufficientStorage, "registry_full", "")
		default:
			writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		}
		return
	}
	wsBySession := s.workspaceRefsBySession()
	wsCatalog := s.workspaceCatalog()
	linMap := s.agentRegistry.lineageMap()
	isBrowser := !strings.HasPrefix(r.URL.Path, "/api/agent/v1/")
	live := s.cachedLiveSessionLookup(r.Context(), updated.Realm)
	view := projectAgentRecord(updated, true, isBrowser, live, wsBySession, wsCatalog, linMap)
	writeAgentJSON(w, http.StatusOK, view)
}

func (s *Server) deleteAgentSession(w http.ResponseWriter, r *http.Request) {
	if !s.agentRegistryReady(w) {
		return
	}
	handle := strings.TrimSpace(r.PathValue("handle"))
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	expectedRev, ok := parseAgentIfMatchRevision(r.Header.Get("If-Match"))
	if !ok {
		writeAgentError(w, http.StatusBadRequest, "invalid_if_match", "invalid If-Match revision")
		return
	}
	rec, found, err := s.agentRegistry.get(handle)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	if !found {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	// Refresh target realm with background-pane probing before deletion and
	// require complete fresh negative evidence so an agent that resumed during
	// a broker outage can never be deleted.
	live := s.liveSessionLookup(r.Context(), rec.Realm, true)
	recKind := proto.CanonicalAgentKind(rec.Kind)
	if !live.allComplete || live.inventoryUnavailableAny || live.inventoryUnavailableKinds[recKind] || live.unavailableHandles[handle] || live.unavailableProbeKinds[recKind] {
		writeAgentError(w, http.StatusServiceUnavailable, "broker_unavailable", "unable to verify agent liveness before removal")
		return
	}
	if err := s.agentRegistry.deletePast(handle, expectedRev, nil); err != nil {
		switch {
		case errors.Is(err, errAgentRegistryNotFound):
			writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		case errors.Is(err, errAgentRegistryLive):
			writeAgentError(w, http.StatusConflict, "agent_live", "cannot remove a live or unverified agent")
		case errors.Is(err, errAgentRegistryConflict):
			writeAgentError(w, http.StatusConflict, "revision_conflict", "")
		default:
			writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		}
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func mapAgentRefStageErrorCode(code string) string {
	switch code {
	case proto.ImageRefusalImagesDisabled, "staging_disabled", "file_staging_disabled", "image_staging_disabled":
		return "staging_disabled"
	case proto.ImageRefusalCapacity, "staging_quota_exceeded", "quota_exceeded":
		return "staging_quota_exceeded"
	case proto.ImageRefusalTooLarge, "staging_too_large", "payload_too_large", "file_too_large":
		return "staging_too_large"
	case "staging_busy":
		return "staging_busy"
	default:
		return "staging_unavailable"
	}
}

// materializeAgentSessionRef builds a fresh persea.agent-session/v1 descriptor
// on demand and stages it as a private realm-owned .json file via the existing
// broker file stager (`imageStager.stageFile`). Cross-realm staging requires a
// server-resolved destination binding AND explicit operator confirmation
// (`allow_cross_realm: true`) and omits launch directories.
func (s *Server) materializeAgentSessionRef(w http.ResponseWriter, r *http.Request) {
	if !s.agentRegistryReady(w) {
		return
	}
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	handle := strings.TrimSpace(r.PathValue("handle"))
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	var req struct {
		DestinationSource string `json:"destination_source"`
		DestinationRealm  string `json:"destination_realm"`
		AllowCrossRealm   bool   `json:"allow_cross_realm"`
		SkipFile          bool   `json:"skip_file"`
	}
	if err := decodeBoundedJSON(w, r, 4096, &req); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeAgentError(w, http.StatusRequestEntityTooLarge, "request_too_large", "")
			return
		}
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		return
	}
	req.DestinationSource = strings.TrimSpace(req.DestinationSource)
	req.DestinationRealm = strings.TrimSpace(req.DestinationRealm)
	if req.DestinationSource != "" && req.DestinationRealm != "" {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "specify at most one of destination_source or destination_realm")
		return
	}

	rec, found, err := s.agentRegistry.get(handle)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	if !found {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	// Validate the source record's broker UID still matches the configured realm.
	srcRealm, ok := s.findRealmConfig(rec.Realm)
	if !ok || rec.BrokerUID != srcRealm.BrokerUID {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}

	// Refresh live status for the agent's realm so the exported descriptor is fresh.
	live := s.liveSessionLookup(r.Context(), rec.Realm, false)
	if refreshed, ok, gerr := s.agentRegistry.get(handle); gerr == nil && ok {
		rec = refreshed
	}
	wsBySession := s.workspaceRefsBySession()

	// Resolve verified destination realm.
	destRealmName := rec.Realm
	var boundAuth proto.Authority
	viaBinding := false
	if req.DestinationSource != "" {
		operator := ""
		if id, ok := identity(r); ok {
			operator = id.operator
		}
		if !sourceBindingRE.MatchString(req.DestinationSource) {
			writeAgentError(w, http.StatusBadRequest, "invalid_destination_source", "")
			return
		}
		auth, bindErr := s.bindings.resolveActive(operator, req.DestinationSource)
		if bindErr != nil {
			writeAgentError(w, http.StatusForbidden, "target_forbidden", "destination terminal binding is not currently active")
			return
		}
		destRealmName = auth.Realm
		boundAuth = auth
		viaBinding = true
	} else if req.DestinationRealm != "" {
		destRealmName = req.DestinationRealm
	}
	destRealm, ok := s.findRealmConfig(destRealmName)
	if !ok {
		writeAgentError(w, http.StatusBadRequest, "invalid_destination_realm", "")
		return
	}
	if viaBinding && boundAuth.UID != destRealm.BrokerUID {
		writeAgentError(w, http.StatusForbidden, "target_forbidden", "destination terminal binding does not match realm ownership")
		return
	}
	crossRealm := destRealm.Name != rec.Realm
	if crossRealm && !req.SkipFile {
		if !viaBinding {
			writeAgentError(w, http.StatusForbidden, "cross_realm_binding_required", "cross-realm staging requires a live destination terminal binding")
			return
		}
		if !req.AllowCrossRealm {
			writeAgentError(w, http.StatusForbidden, "cross_realm_confirmation_required", "explicit confirmation is required before staging an agent descriptor into another realm")
			return
		}
	}

	linMap := s.agentRegistry.lineageMap()
	wsCatalog := s.workspaceCatalog()
	desc := buildAgentRefDescriptor(rec, live, wsBySession, wsCatalog, linMap, time.Now().UTC(), crossRealm)
	rawJSON, err := json.MarshalIndent(desc, "", "  ")
	if err != nil || len(rawJSON) > agentRefDescriptorMaxBytes {
		writeAgentError(w, http.StatusInternalServerError, "descriptor_failed", "")
		return
	}
	rawJSON = append(rawJSON, '\n')

	stagedPath := ""
	expiresAt := ""
	degradedReason := ""
	if !req.SkipFile {
		releaseUpload, admitted := s.admitUploadBytes(int64(len(rawJSON)))
		if !admitted {
			degradedReason = "staging_busy"
		} else {
			defer releaseUpload()
			result, stageErr := requestRealmFileStageWithTimeout(r.Context(), destRealm, ".json", rawJSON, s.brokerFileStageDuration())
			if stageErr != nil {
				degradedReason = "staging_unavailable"
			} else if result.Type == proto.ControlFileRefused {
				degradedReason = mapAgentRefStageErrorCode(result.Code)
			} else if result.Type == proto.ControlFileStaged && validStagedFile(result, destRealm, ".json", s.cfg.ImageStagingRoot) {
				stagedPath = result.Path
				expiresAt = result.ExpiresAt
			} else {
				degradedReason = "staging_unavailable"
			}
		}
	}

	text := formatAgentRefHandoffText(desc, stagedPath, expiresAt, crossRealm)
	resp := map[string]any{
		"handle":            rec.Handle,
		"destination_realm": destRealm.Name,
		"file_staged":       stagedPath != "",
		"text":              text,
		"descriptor":        desc,
	}
	if stagedPath != "" {
		resp["path"] = stagedPath
		resp["expires_at"] = expiresAt
		writeAgentJSON(w, http.StatusCreated, resp)
		return
	}
	if degradedReason != "" {
		resp["degraded_reason"] = degradedReason
	}
	writeAgentJSON(w, http.StatusOK, resp)
}

// agentOccupancyNotify handles socket-only best-effort lifecycle hints from
// `persea-terminal agent mark` so short-lived conversations and immediate exits
// are reconciled without waiting for the next browser poll.
func (s *Server) agentOccupancyNotify(w http.ResponseWriter, r *http.Request) {
	peer, ok := agentPeerFromContext(r.Context())
	if !ok {
		writeAgentError(w, http.StatusForbidden, "forbidden", "")
		return
	}
	if !s.agentRegistryReady(w) {
		return
	}
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	var payload struct {
		Version    int    `json:"version"`
		Event      string `json:"event"`
		PaneID     string `json:"pane_id"`
		Generation string `json:"generation"`
		Server     string `json:"server"`
		SessionID  string `json:"session_id"`
	}
	if err := decodeBoundedJSON(w, r, 1024, &payload); err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		return
	}
	if payload.Version != 1 || (payload.Event != "published" && payload.Event != "cleared") {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		return
	}
	if payload.PaneID != "" && !proto.ValidAgentPaneID(payload.PaneID) {
		writeAgentError(w, http.StatusBadRequest, "invalid_pane", "")
		return
	}
	if payload.Generation != "" && !proto.ValidAgentGen(payload.Generation) {
		writeAgentError(w, http.StatusBadRequest, "invalid_generation", "")
		return
	}
	if payload.Server != "" {
		if _, ok := workspaceLabel(payload.Server); !ok {
			writeAgentError(w, http.StatusBadRequest, "invalid_server", "")
			return
		}
	}
	if payload.SessionID != "" && (len(payload.SessionID) < 2 || len(payload.SessionID) > 32 || payload.SessionID[0] != '$') {
		writeAgentError(w, http.StatusBadRequest, "invalid_session_id", "")
		return
	}

	eligibleRealms := make([]config.Realm, 0, len(s.cfg.Realms))
	for _, realm := range s.cfg.Realms {
		if realm.BrokerUID == peer.uid {
			eligibleRealms = append(eligibleRealms, realm)
		}
	}
	// Only accelerate closure when non-empty session_id, pane_id, and
	// marker generation witnesses are supplied AND the caller's UID uniquely
	// maps to one realm (prevents cross-realm ambiguity when one UID owns
	// multiple realms); otherwise act strictly as an ordinary reconciliation trigger.
	var clearedHint *agentClearedHint
	if payload.Event == "cleared" && len(eligibleRealms) == 1 && payload.SessionID != "" && payload.PaneID != "" && payload.Generation != "" {
		clearedHint = &agentClearedHint{
			Server:    payload.Server,
			SessionID: payload.SessionID,
			PaneID:    payload.PaneID,
			MarkerGen: payload.Generation,
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	aliasByAuth := s.activeAliasMap()
	wsBySession := s.workspaceRefsBySession()
	reconciled := 0
	for _, realm := range eligibleRealms {
		s.agentRegistry.resetRealmRecoveryBackoff(realm.Name)
		started := s.inventoryClock.Add(1)
		res := fetchRealmInventoryCtx(ctx, realm)
		if res.err != nil {
			continue
		}
		res.fetch = realmFetch{started: started, ended: s.inventoryClock.Add(1)}
		s.observeRealmAgentInventory(realm, res, res.fetch, aliasByAuth, wsBySession, clearedHint)
		s.agentRegistry.resetRealmRecoveryBackoff(realm.Name)
		reconciled++
	}
	writeAgentJSON(w, http.StatusOK, map[string]any{"ok": true, "reconciled_realms": reconciled})
}

func (s *Server) fetchGuardedAgentSnapshotCtx(
	ctx context.Context,
	a proto.Authority,
	paneID string,
	markerGen string,
	kind string,
	agentID string,
	depth int,
) (proto.Control, []byte, bool, error) {
	realm, ok := s.findRealmConfig(a.Realm)
	if !ok || realm.BrokerUID != a.UID {
		return proto.Control{Code: "stale_target"}, nil, false, errors.New("unknown realm")
	}
	if !proto.ValidAgentPaneID(paneID) || !proto.ValidAgentGen(markerGen) || !proto.ValidAgentKind(kind) || !proto.ValidAgentID(agentID) {
		return proto.Control{Code: "evidence_incomplete"}, nil, false, errors.New("incomplete agent witness")
	}
	c, err := dialContext(ctx, realm.Socket, realm.BrokerUID)
	if err != nil {
		return proto.Control{}, nil, false, err
	}
	defer c.Close()
	caps, err := helloCaps(c)
	if err != nil {
		return proto.Control{}, nil, false, err
	}
	if !caps.HasCapability(proto.BrokerCapabilityAgentSnapshot) {
		return proto.Control{Code: "agent_snapshot_unsupported"}, nil, false, errBrokerAgentSnapshotUnsupported
	}
	req := proto.Control{
		Type:      proto.ControlAgentSnapshot,
		Authority: &a,
		Pane:      paneID,
		AgentGen:  markerGen,
		AgentKind: proto.CanonicalAgentKind(kind),
		AgentID:   agentID,
		Depth:     depth,
	}
	if err := writeControl(c, req); err != nil {
		return proto.Control{}, nil, false, err
	}
	return readSnapshot(c)
}

// agentDescribeHandle resolves a short registry handle (`ag_...`) strictly
// read-only, refreshing its realm's live inventory and reporting current
// status (`live` | `ended` | `unknown`), resolution (`matched` |
// `moved_terminal` | `ambiguous` | `ended` | `evidence_incomplete`), metadata,
// and visit history.
func (s *Server) agentDescribeHandle(w http.ResponseWriter, r *http.Request, handle string) {
	if !s.agentRegistryReady(w) {
		return
	}
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusBadRequest, "invalid_ref", "malformed agent handle")
		return
	}
	rec, found, err := s.agentRegistry.get(handle)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	if !found {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	realm, rok := s.findRealmConfig(rec.Realm)
	if !rok || rec.BrokerUID != realm.BrokerUID || !s.agentRealmAllowed(r.Context(), realm) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	prevVisitCount := rec.VisitCount
	live := s.liveSessionLookup(r.Context(), rec.Realm, true)
	if refreshed, ok, gerr := s.agentRegistry.get(handle); gerr == nil && ok {
		rec = refreshed
	}
	wsBySession := s.workspaceRefsBySession()
	wsCatalog := s.workspaceCatalog()
	linMap := s.agentRegistry.lineageMap()
	desc := buildAgentRefDescriptor(rec, live, wsBySession, wsCatalog, linMap, time.Now().UTC(), false)

	resolution := "ended"
	if desc.Status == "unknown" {
		resolution = "evidence_incomplete"
	} else if desc.Status == "live" {
		if len(desc.CurrentTerminals) > 1 {
			resolution = "ambiguous"
		} else if rec.VisitCount > prevVisitCount && prevVisitCount > 0 {
			resolution = "moved_terminal"
		} else {
			resolution = "matched"
		}
	}

	recComplete := live.completeForRecord(rec)
	resp := map[string]any{
		"version":            agentAPIVersion,
		"schema":             desc.Schema,
		"handle":             desc.Handle,
		"realm":              desc.Realm,
		"status":             desc.Status,
		"resolution":         resolution,
		"conversation_match": desc.Status == "live" && resolution != "ambiguous" && recComplete,
		"provider":           desc.Provider,
		"agent_id":           desc.AgentID,
		"role":               desc.Role,
		"alias":              desc.Alias,
		"description":        desc.Description,
		"title":              desc.Title,
		"launch_cwd":         desc.LaunchCWD,
		"live_state":         desc.LiveState,
		"first_seen_at":      desc.FirstSeenAt,
		"last_active_at":     desc.LastActiveAt,
		"ended_at":           desc.EndedAt,
		"current_terminals":  desc.CurrentTerminals,
		"last_terminal":      desc.LastTerminal,
		"terminals":          desc.Terminals,
		"current_workspaces": desc.CurrentWorkspaces,
		"workspaces":         desc.Workspaces,
		"visit_count":        desc.VisitCount,
		"history_truncated":  desc.HistoryTruncated,
		"visits":             desc.Visits,
		"commands":           desc.Commands,
		"observed_at":        desc.GeneratedAt,
	}
	if desc.Lineage != nil {
		resp["lineage"] = desc.Lineage
	}
	if desc.Commands.Read != "" && recComplete {
		resp["snapshot_command"] = desc.Commands.Read
	}
	writeAgentJSON(w, http.StatusOK, resp)
}

// agentSnapshotHandle performs a conversation-guarded read-only terminal output
// capture for a short registry handle (`ag_...`), supporting optional `--visit`
// disambiguation when a conversation has multiple concurrent live visits.
func (s *Server) agentSnapshotHandle(w http.ResponseWriter, r *http.Request, handle string, visitNum uint32, lines int, format string) {
	if !s.agentRegistryReady(w) {
		return
	}
	if !proto.ValidAgentHandle(handle) {
		writeAgentError(w, http.StatusBadRequest, "invalid_ref", "malformed agent handle")
		return
	}
	rec, found, err := s.agentRegistry.get(handle)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "agent_registry_unavailable", "")
		return
	}
	if !found {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	realm, rok := s.findRealmConfig(rec.Realm)
	if !rok || rec.BrokerUID != realm.BrokerUID || !s.agentRealmAllowed(r.Context(), realm) {
		writeAgentError(w, http.StatusNotFound, "agent_not_found", "")
		return
	}
	live := s.liveSessionLookup(r.Context(), rec.Realm, true)
	if refreshed, ok, gerr := s.agentRegistry.get(handle); gerr == nil && ok {
		rec = refreshed
	}
	if !live.completeForRecord(rec) || rec.Unverified {
		writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "unable to verify current agent occupancy")
		return
	}
	if rec.Status != "live" {
		writeAgentError(w, http.StatusGone, "agent_ended", "this agent session has ended; output is only available while live")
		return
	}
	var openVisits []AgentVisitRecord
	for _, v := range rec.Visits {
		if v.EndedAt == nil {
			openVisits = append(openVisits, v)
		}
	}
	if len(openVisits) == 0 {
		writeAgentError(w, http.StatusGone, "agent_ended", "this agent session has no live terminal visit")
		return
	}
	var chosen AgentVisitRecord
	if visitNum > 0 {
		matched := false
		for _, v := range openVisits {
			if v.Visit == visitNum {
				chosen = v
				matched = true
				break
			}
		}
		if !matched {
			writeAgentError(w, http.StatusGone, "visit_not_live", "requested visit is not currently live")
			return
		}
	} else if len(openVisits) > 1 {
		writeAgentError(w, http.StatusConflict, "multiple_live_visits", "conversation is live in multiple terminals; pass --visit N")
		return
	} else {
		chosen = openVisits[0]
	}
	if !chosen.ReadEligible && !(chosen.WitnessSource == "" && chosen.MarkerGen != "") {
		writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "guarded output snapshots require a hook-fenced marker witness")
		return
	}
	if !proto.ValidAgentPaneID(chosen.PaneID) || !proto.ValidAgentGen(chosen.MarkerGen) {
		writeAgentError(w, http.StatusServiceUnavailable, "evidence_incomplete", "corroborated pane and marker generation witness required")
		return
	}

	meta, data, bounded, err := s.fetchGuardedAgentSnapshotCtx(
		r.Context(),
		chosen.Authority,
		chosen.PaneID,
		chosen.MarkerGen,
		rec.Kind,
		rec.AgentID,
		lines,
	)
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
		"handle":           rec.Handle,
		"visit":            chosen.Visit,
		"realm":            rec.Realm,
		"server":           chosen.Server,
		"session_id":       chosen.Authority.SessionID,
		"name":             chosen.Terminal,
		"format":           format,
		"lines_requested":  lines,
		"width":            meta.Width,
		"height":           meta.Height,
		"alternate_screen": meta.Alternate,
		"bounded":          bounded || meta.Truncated,
		"frozen_at":        meta.FrozenAt,
		"text":             text,
	})
}

// maintainAgentRegistry coalesces lifecycle flushes, performs periodic
// low-frequency recovery scans for realms not recently observed by any client,
// retries transient persistence failures with bounded backoff, and flushes
// cleanly before shutdown.
func (s *Server) maintainAgentRegistry(ctx context.Context) {
	if s.agentRegistry == nil || s.agentRegistryErr != nil {
		return
	}
	recovery := time.NewTicker(agentRegistryLiveRecoveryInterval)
	defer recovery.Stop()
	var flushTimer *time.Timer
	var flushC <-chan time.Time
	degraded := false
	retryDelay := agentRegistryLifecycleFlushDelay

	scheduleFlush := func(d time.Duration) {
		if flushTimer != nil {
			return
		}
		flushTimer = time.NewTimer(d)
		flushC = flushTimer.C
	}
	stopFlushTimer := func() {
		if flushTimer != nil {
			if !flushTimer.Stop() {
				select {
				case <-flushTimer.C:
				default:
				}
			}
			flushTimer = nil
			flushC = nil
		}
	}
	defer stopFlushTimer()

	runFlush := func(force bool) {
		err := s.agentRegistry.flushIfDue(force)
		if err != nil {
			if !degraded {
				degraded = true
				frontLogf("component=frontdoor event=agent_registry_persist_degraded err=%q", err.Error())
			}
			if !force {
				scheduleFlush(retryDelay)
				retryDelay *= 2
				if retryDelay > agentRegistryRecoveryInterval {
					retryDelay = agentRegistryRecoveryInterval
				}
			}
			return
		}
		if degraded {
			degraded = false
			frontLogf("component=frontdoor event=agent_registry_persist_recovered")
		}
		retryDelay = agentRegistryLifecycleFlushDelay
	}

	for {
		select {
		case <-ctx.Done():
			runFlush(true)
			return
		case <-s.agentRegistry.notifyFlush:
			scheduleFlush(agentRegistryLifecycleFlushDelay)
		case <-flushC:
			flushTimer = nil
			flushC = nil
			runFlush(false)
		case <-recovery.C:
			s.runAgentRegistryRecoveryPass(ctx)
			runFlush(false)
		}
	}
}

func (s *Server) runAgentRegistryRecoveryPass(ctx context.Context) {
	if s.agentRegistry == nil || s.agentRegistryErr != nil {
		return
	}
	aliasByAuth := s.activeAliasMap()
	wsBySession := s.workspaceRefsBySession()
	for _, realm := range s.cfg.Realms {
		maxAge := s.agentRegistry.realmRecoveryMaxAge(realm.Name)
		if !s.agentRegistry.realmNeedsRecovery(realm.Name, maxAge) {
			continue
		}
		scanCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		started := s.inventoryClock.Add(1)
		res := fetchRealmInventoryCtx(scanCtx, realm)
		if res.err == nil {
			res.fetch = realmFetch{started: started, ended: s.inventoryClock.Add(1)}
			_, unresolved, _ := s.observeRealmAgentInventory(realm, res, res.fetch, aliasByAuth, wsBySession, nil)
			if len(unresolved) > 0 {
				for _, u := range unresolved {
					ev := s.probeAgentPaneCtx(scanCtx, u)
					s.agentRegistry.reconcilePaneProbe(u, ev)
				}
				s.agentRegistry.recordRealmProbed(realm.Name)
			}
		} else {
			s.agentRegistry.resetRealmRecoveryBackoff(realm.Name)
		}
		cancel()
	}
}
