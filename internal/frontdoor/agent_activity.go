package frontdoor

import (
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	agentActivityLeaseTTL   = 20 * time.Second
	agentHumanQuietWindow   = 10 * time.Second
	agentHumanTakeoverPause = 10 * time.Minute
	agentBadgeMaxEntries    = 1024
	agentHumanMaxEntries    = 2048
)

// AgentActivityView is the public live lease snapshot surfaced on dashboard
// inventory rows and the Agent API overview.
type AgentActivityView struct {
	AgentID     string `json:"agent_id"`
	StartedAt   int64  `json:"started_at"`
	LastWriteAt int64  `json:"last_write_at"`
	ExpiresAt   int64  `json:"expires_at"`
}

type sessionActivityStatus struct {
	AgentActive *AgentActivityView
	HumanActive bool
	HumanPaused bool
	PausedUntil int64
}

type agentBadgeEntry struct {
	agentID     string
	startedAt   time.Time
	lastWriteAt time.Time
	expiresAt   time.Time
}

type humanExclusionEntry struct {
	lastInputAt time.Time
	pausedUntil time.Time
}

type sessionWriteSlot struct {
	mu   sync.Mutex
	refs int
}

type agentActivityTracker struct {
	mu                 sync.Mutex
	now                func() time.Time
	humanEpoch         uint64
	humanOverflowUntil time.Time
	agentBadges        map[string]*agentBadgeEntry
	humanExclusions    map[string]*humanExclusionEntry

	gateMu    sync.Mutex
	writeGate map[string]*sessionWriteSlot
}

func newAgentActivityTracker(now func() time.Time) *agentActivityTracker {
	if now == nil {
		now = time.Now
	}
	return &agentActivityTracker{
		now:             now,
		agentBadges:     map[string]*agentBadgeEntry{},
		humanExclusions: map[string]*humanExclusionEntry{},
		writeGate:       map[string]*sessionWriteSlot{},
	}
}

func sanitizeAgentID(id string) string {
	id = strings.TrimSpace(id)
	if id == "" || !utf8.ValidString(id) {
		return "agent"
	}
	var b strings.Builder
	count := 0
	for _, r := range id {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			continue
		}
		if count >= 64 {
			break
		}
		b.WriteRune(r)
		count++
	}
	if b.Len() == 0 {
		return "agent"
	}
	return b.String()
}

// acquireSessionWrite serializes agent input admission + broker delivery for a
// session key and returns a release closure along with the current humanEpoch.
// Lock ordering: callers acquire writeGate slots BEFORE agentActivityTracker.mu
// (never hold mu while blocking on a sessionWriteSlot).
func (t *agentActivityTracker) acquireSessionWrite(key string) (func(), uint64) {
	if t == nil || key == "" {
		return func() {}, 0
	}
	t.gateMu.Lock()
	slot := t.writeGate[key]
	if slot == nil {
		slot = &sessionWriteSlot{}
		t.writeGate[key] = slot
	}
	slot.refs++
	t.gateMu.Unlock()

	slot.mu.Lock()
	t.mu.Lock()
	epoch := t.humanEpoch
	t.mu.Unlock()

	return func() {
		slot.mu.Unlock()
		t.gateMu.Lock()
		slot.refs--
		if slot.refs == 0 && t.writeGate[key] == slot {
			delete(t.writeGate, key)
		}
		t.gateMu.Unlock()
	}, epoch
}

// waitSessionWritesSettled blocks until every currently in-flight agent write
// on any of the given keys has completed, ensuring Take over and Protect only
// return success after earlier admitted writes have settled.
func (t *agentActivityTracker) waitSessionWritesSettled(keys ...string) {
	if t == nil {
		return
	}
	seen := map[string]bool{}
	for _, key := range keys {
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		t.gateMu.Lock()
		slot := t.writeGate[key]
		if slot != nil {
			slot.refs++
		}
		t.gateMu.Unlock()
		if slot == nil {
			continue
		}
		slot.mu.Lock()
		slot.mu.Unlock()
		t.gateMu.Lock()
		slot.refs--
		if slot.refs == 0 && t.writeGate[key] == slot {
			delete(t.writeGate, key)
		}
		t.gateMu.Unlock()
	}
}

// invalidateAgentBadges atomically bumps humanEpoch (preventing any in-flight
// write from creating a badge on completion) and clears existing agent badges
// for keys so a newly protected session immediately stops advertising an active
// agent.
func (t *agentActivityTracker) invalidateAgentBadges(keys ...string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.humanEpoch++
	for _, key := range keys {
		if key != "" {
			delete(t.agentBadges, key)
		}
	}
	t.mu.Unlock()
}

func (t *agentActivityTracker) pruneBadgesLocked(now time.Time) {
	if len(t.agentBadges) < agentBadgeMaxEntries {
		return
	}
	for k, e := range t.agentBadges {
		if e.expiresAt.IsZero() || !now.Before(e.expiresAt) {
			delete(t.agentBadges, k)
		}
	}
	if len(t.agentBadges) >= agentBadgeMaxEntries {
		var oldestKey string
		var oldestTime time.Time
		for k, e := range t.agentBadges {
			if oldestKey == "" || e.lastWriteAt.Before(oldestTime) {
				oldestKey, oldestTime = k, e.lastWriteAt
			}
		}
		if oldestKey != "" {
			delete(t.agentBadges, oldestKey)
		}
	}
}

func (t *agentActivityTracker) pruneHumansLocked(now time.Time) {
	if len(t.humanExclusions) < agentHumanMaxEntries {
		return
	}
	for k, e := range t.humanExclusions {
		quiet := !e.lastInputAt.IsZero() && now.Sub(e.lastInputAt) < agentHumanQuietWindow
		paused := !e.pausedUntil.IsZero() && now.Before(e.pausedUntil)
		if !quiet && !paused {
			delete(t.humanExclusions, k)
		}
	}
}

func (t *agentActivityTracker) setHumanEntryLocked(key string, now time.Time, pauseUntil time.Time) {
	entry := t.humanExclusions[key]
	if entry == nil {
		t.pruneHumansLocked(now)
		if len(t.humanExclusions) >= agentHumanMaxEntries {
			// Never discard a live human pause or quiet window; fail closed
			// globally until this exclusion expires and capacity frees up.
			failUntil := now.Add(agentHumanQuietWindow)
			if pauseUntil.After(failUntil) {
				failUntil = pauseUntil
			}
			if failUntil.After(t.humanOverflowUntil) {
				t.humanOverflowUntil = failUntil
			}
			return
		}
		entry = &humanExclusionEntry{}
		t.humanExclusions[key] = entry
	}
	entry.lastInputAt = now
	if !pauseUntil.IsZero() && pauseUntil.After(entry.pausedUntil) {
		entry.pausedUntil = pauseUntil
	}
}

// recordHumanInput marks that the human operator just typed into the session
// through the browser terminal and immediately clears any active agent badge.
func (t *agentActivityTracker) recordHumanInput(realm, server, idOrName string) {
	if t == nil || realm == "" || server == "" || idOrName == "" {
		return
	}
	key := sessionMetadataKey(realm, server, idOrName)
	t.recordHumanInputKey(key)
}

func (t *agentActivityTracker) recordHumanInputKey(key string) {
	if t == nil || key == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	t.humanEpoch++
	delete(t.agentBadges, key)
	t.setHumanEntryLocked(key, now, time.Time{})
}

// humanTakeover clears any active agent lease and pauses agent writes on the
// session for duration so the operator can work undisturbed.
func (t *agentActivityTracker) humanTakeover(realm, server, idOrName string, duration time.Duration) {
	if t == nil || realm == "" || server == "" || idOrName == "" {
		return
	}
	t.humanTakeoverKey(sessionMetadataKey(realm, server, idOrName), duration)
}

func (t *agentActivityTracker) humanTakeoverKey(key string, duration time.Duration) {
	if t == nil || key == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	t.humanEpoch++
	delete(t.agentBadges, key)
	t.setHumanEntryLocked(key, now, now.Add(duration))
}

func (t *agentActivityTracker) clearHumanPause(realm, server, idOrName string) {
	if t == nil || realm == "" || server == "" || idOrName == "" {
		return
	}
	t.clearHumanPauseKey(sessionMetadataKey(realm, server, idOrName))
}

func (t *agentActivityTracker) clearHumanPauseKey(key string) {
	if t == nil || key == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.humanExclusions, key)
}

// checkAgentWriteAllowed returns (true, 0) when an agent may send input, or
// (false, retryAfterMs) when a human recently typed, explicitly paused agents,
// or the human-exclusion table failed closed at capacity.
func (t *agentActivityTracker) checkAgentWriteAllowed(realm, server, idOrName string) (bool, int64) {
	if t == nil {
		return true, 0
	}
	return t.checkAgentWriteAllowedKey(sessionMetadataKey(realm, server, idOrName))
}

func (t *agentActivityTracker) checkAgentWriteAllowedKey(key string) (bool, int64) {
	if t == nil || key == "" {
		return true, 0
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	var until time.Time
	if !t.humanOverflowUntil.IsZero() && now.Before(t.humanOverflowUntil) {
		until = t.humanOverflowUntil
	}
	if entry := t.humanExclusions[key]; entry != nil {
		if !entry.lastInputAt.IsZero() {
			quietEnd := entry.lastInputAt.Add(agentHumanQuietWindow)
			if now.Before(quietEnd) && quietEnd.After(until) {
				until = quietEnd
			}
		}
		if !entry.pausedUntil.IsZero() && now.Before(entry.pausedUntil) && entry.pausedUntil.After(until) {
			until = entry.pausedUntil
		}
	}
	if until.IsZero() {
		return true, 0
	}
	retryMs := until.Sub(now).Milliseconds()
	if retryMs < 1 {
		retryMs = 1
	}
	return false, retryMs
}

func (t *agentActivityTracker) recordAgentWrite(realm, server, idOrName, agentID string) {
	if t == nil || realm == "" || server == "" || idOrName == "" {
		return
	}
	t.mu.Lock()
	epoch := t.humanEpoch
	t.mu.Unlock()
	t.recordAgentWriteIfUnchanged([]string{sessionMetadataKey(realm, server, idOrName)}, agentID, epoch)
}

func (t *agentActivityTracker) recordAgentWriteIfUnchanged(keys []string, agentID string, expectedEpoch uint64) {
	if t == nil || len(keys) == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.humanEpoch != expectedEpoch {
		return
	}
	now := t.now()
	cleanID := sanitizeAgentID(agentID)
	for _, key := range keys {
		if key == "" {
			continue
		}
		entry := t.agentBadges[key]
		if entry == nil {
			t.pruneBadgesLocked(now)
			entry = &agentBadgeEntry{}
			t.agentBadges[key] = entry
		}
		if entry.expiresAt.IsZero() || !now.Before(entry.expiresAt) || entry.agentID != cleanID {
			entry.startedAt = now
		}
		entry.agentID = cleanID
		entry.lastWriteAt = now
		entry.expiresAt = now.Add(agentActivityLeaseTTL)
	}
}

func (t *agentActivityTracker) status(realm, server, idOrName string) sessionActivityStatus {
	if t == nil || realm == "" || server == "" || idOrName == "" {
		return sessionActivityStatus{}
	}
	return t.statusKey(sessionMetadataKey(realm, server, idOrName))
}

func (t *agentActivityTracker) statusKey(key string) sessionActivityStatus {
	if t == nil || key == "" {
		return sessionActivityStatus{}
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	var out sessionActivityStatus
	if badge := t.agentBadges[key]; badge != nil && !badge.expiresAt.IsZero() && now.Before(badge.expiresAt) {
		out.AgentActive = &AgentActivityView{
			AgentID:     badge.agentID,
			StartedAt:   badge.startedAt.UnixMilli(),
			LastWriteAt: badge.lastWriteAt.UnixMilli(),
			ExpiresAt:   badge.expiresAt.UnixMilli(),
		}
	}
	if entry := t.humanExclusions[key]; entry != nil {
		if !entry.lastInputAt.IsZero() && now.Sub(entry.lastInputAt) < agentHumanQuietWindow {
			out.HumanActive = true
		}
		if !entry.pausedUntil.IsZero() && now.Before(entry.pausedUntil) {
			out.HumanPaused = true
			out.PausedUntil = entry.pausedUntil.UnixMilli()
		}
	}
	return out
}
