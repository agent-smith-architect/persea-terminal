package frontdoor

import (
	"slices"

	"persea-terminal/internal/proto"
)

// composerSessionKey is what a session keeps across a tmux restart, and what a
// record must share with it to follow it: another user's session, or one on
// another tmux socket, is a different place for the text.
type composerSessionKey struct {
	realm, server, selectorKind, selectorValue, name string
	uid                                              uint32
}

func composerKey(a proto.Authority, name string) composerSessionKey {
	return composerSessionKey{a.Realm, a.Server, a.SelectorKind, a.SelectorValue, name, a.UID}
}

// followableSessionName is the name a record may follow. An ephemeral session
// has none: its name is random and gone with it.
func followableSessionName(name string) string {
	if !validDashboardSessionName(name) || proto.ReservedEphemeralSessionName(name) {
		return ""
	}
	return name
}

// reconcile records what an inventory saw: the current name of each live
// session, and the new incarnation of each session that a restart replaced.
// Without room for a merge that session's records stay as they are, and an
// error means that nothing changed at all.
func (s *composerStore) reconcile(live []aliasSession, complete map[string]bool) (blocked int, err error) {
	if s == nil {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.availableLocked() != nil {
		return 0, errComposerUnavailable
	}
	names := map[string]string{}
	for _, session := range live {
		if session.Authority.Valid() {
			names[authorityKey(session.Authority)] = followableSessionName(session.Name)
		}
	}
	next := s.next()
	changed := false
	stale := map[composerSessionKey][]string{}
	for i := range next.Records {
		r := &next.Records[i]
		a, ok := dashboardScopeAuthority(r.Scope)
		if !ok {
			continue
		}
		if name, running := names[authorityKey(a)]; running {
			changed = changed || r.Name != name
			r.Name = name
		} else if r.Name != "" && complete[a.Realm+"\x00"+a.Server] {
			key := composerKey(a, r.Name)
			stale[key] = append(stale[key], r.RecordID)
		}
	}
	for _, session := range live {
		a := session.Authority
		ids := stale[composerKey(a, session.Name)]
		if len(ids) == 0 || !a.Valid() {
			continue
		}
		scope, ok := dashboardScope(a)
		if !ok {
			continue
		}
		merged, err := next.clone().follow(ids, scope)
		if err != nil {
			return blocked, err
		}
		if merged == nil {
			blocked++
			continue
		}
		next, changed = *merged, true
	}
	if !changed {
		return blocked, nil
	}
	return blocked, s.commit(next)
}

// follow gives the live scope to the stale record with the newest draft
// revision and joins the others into it. The live record's draft is what the
// operator writes now, so it wins; each other draft becomes a not_sent entry.
// nil means that the result has no room.
//
// Every text keeps the time it was last touched: moving it must not extend how
// long it is stored.
func (f composerFile) follow(stale []string, scope string) (*composerFile, error) {
	index := func(id string) int {
		return slices.IndexFunc(f.Records, func(r composerRecord) bool { return r.RecordID == id })
	}
	keep := index(stale[0])
	for _, id := range stale[1:] {
		if i := index(id); f.Records[i].DraftRev > f.Records[keep].DraftRev {
			keep = i
		}
	}
	kept := f.Records[keep]
	others := slices.DeleteFunc(slices.Clone(stale), func(id string) bool { return id == kept.RecordID })
	recovered := []composerRecord{}
	result := kept
	result.Scope, result.DraftRev, result.DraftOp = scope, f.Rev, ""
	if i := slices.IndexFunc(f.Records, func(r composerRecord) bool { return r.Scope == scope }); i >= 0 {
		others = append(others, f.Records[i].RecordID)
		if current := f.Records[i]; current.Draft != "" {
			recovered = append(recovered, kept)
			result.Draft, result.TouchedAt = current.Draft, current.TouchedAt
			// The page that writes it goes on from this revision, unless pages
			// of the kept record could take it for theirs.
			if current.DraftRev != kept.DraftRev {
				result.DraftRev, result.DraftOp = current.DraftRev, current.DraftOp
			}
			f.Records[i].Draft = ""
		}
	}
	lastEntry := ""
	for _, id := range others {
		i := index(id)
		recovered = append(recovered, f.Records[i])
		for j := range f.History {
			if f.History[j].RecordID == id {
				f.History[j].RecordID = kept.RecordID
			}
		}
		f.removeRecord(i)
	}
	for _, r := range recovered {
		if r.Draft == result.Draft {
			continue
		}
		id, err := newComposerID("h")
		if err != nil {
			return nil, err
		}
		f.addEntry(id, kept.RecordID, r.Draft, composerNotSent, r.TouchedAt)
		lastEntry = id
	}
	f.Records[index(kept.RecordID)] = result
	if fits, _ := f.fit(lastEntry, kept.RecordID, false); !fits {
		return nil, nil
	}
	return &f, nil
}

// rename records the name that Keep gave a session, so that its draft follows
// it even if no inventory sees it before the next restart.
func (s *composerStore) rename(a proto.Authority, name string) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.availableLocked() != nil {
		return errComposerUnavailable
	}
	next := s.next()
	changed := false
	for i := range next.Records {
		r := &next.Records[i]
		if known, ok := dashboardScopeAuthority(r.Scope); ok && authorityKey(known) == authorityKey(a) && r.Name != followableSessionName(name) {
			r.Name, changed = followableSessionName(name), true
		}
	}
	if !changed {
		return nil
	}
	return s.commit(next)
}
