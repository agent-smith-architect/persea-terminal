package frontdoor

import (
	"slices"
	"strings"
)

// composerOp is one change that a page made. Its ID is chosen when the change
// is first sent, so a repeat after a lost reply is the same operation.
type composerOp struct {
	OpID     string `json:"op_id"`
	Kind     string `json:"kind"`
	RecordID string `json:"record_id"`
	Scope    string `json:"scope"`
	// SeenRev is the revision the page had when the change was made, BaseRev the
	// draft revision that the box was showing.
	SeenRev uint64 `json:"seen_rev"`
	BaseRev uint64 `json:"base_rev"`
	// Supersedes names earlier operations on this draft without a reply. If one
	// of them wrote the stored draft, this operation follows it.
	Supersedes []string `json:"supersedes"`
	// Active: the box has focus and was edited in the last seconds.
	Active bool   `json:"active"`
	Text   string `json:"text"`
	// insert only.
	HistoryID string `json:"history_id"`
	State     string `json:"state"`
	At        int64  `json:"at"`
	// delete only.
	HistoryIDs []string `json:"history_ids"`
}

const (
	composerOpDraft  = "draft"
	composerOpInsert = "insert"
	composerOpDelete = "delete"

	composerApplied  = "applied"
	composerConflict = "conflict"
	composerTooOld   = "too_old"
	composerTooLarge = "too_large"
	composerFull     = "full"

	composerMaxOps        = 32
	composerMaxSupersedes = 16
)

func (op composerOp) valid() bool {
	ids := func(list []string) bool {
		return !slices.ContainsFunc(list, func(id string) bool { return !composerIDRE.MatchString(id) })
	}
	if !composerIDRE.MatchString(op.OpID) || op.SeenRev > composerMaxRevision || op.BaseRev > composerMaxRevision ||
		len(op.Supersedes) > composerMaxSupersedes || !ids(op.Supersedes) {
		return false
	}
	if op.Kind == composerOpDelete {
		return len(op.HistoryIDs) > 0 && len(op.HistoryIDs) <= composerMaxHistory && ids(op.HistoryIDs)
	}
	if !validDashboardScope(op.Scope) || op.RecordID != "" && !composerIDRE.MatchString(op.RecordID) {
		return false
	}
	if op.Kind == composerOpInsert {
		_, state := composerCertainty[op.State]
		return state && composerIDRE.MatchString(op.HistoryID) && op.At > 0 && strings.TrimSpace(op.Text) != ""
	}
	return op.Kind == composerOpDraft
}

// composerSessionLookup says what the latest inventories know of a scope: the
// name to follow after a restart ("" for none), and whether the session runs.
type composerSessionLookup func(scope string) (name string, live bool)

type composerOutcome struct {
	result  composerResult
	refresh bool
	// next is the state with this operation, nil when it changed nothing.
	next *composerFile
}

// apply decides one operation on its own copy of the state. No text is lost:
// whatever leaves a draft without having been sent becomes a not_sent entry. An
// entry that has an operation's ID has that operation's own text; the draft that
// one replaces gets an ID of its own, which nothing can have used or deleted.
//
// A repeat does nothing: Applied has the operation, or the floor passed it when
// Applied forgot it. For that, each operation that is not refused is recorded
// with those it supersedes, also when the text stays as it is. A save that a
// clear or an undo superseded may still be on its way.
func (f composerFile) apply(op composerOp, now, cutoff int64, session composerSessionLookup) (composerOutcome, error) {
	at := slices.IndexFunc(f.Records, func(r composerRecord) bool { return op.RecordID != "" && r.RecordID == op.RecordID })
	if at < 0 && op.Kind != composerOpDelete {
		at = slices.IndexFunc(f.Records, func(r composerRecord) bool { return r.Scope == op.Scope })
	}
	answer := func(status string, refresh bool) composerOutcome {
		result := composerResult{OpID: op.OpID, Status: status}
		if at >= 0 {
			result.RecordID = f.Records[at].RecordID
			if f.Records[at].DraftOp == op.OpID {
				result.DraftRev = f.Records[at].DraftRev
			}
		}
		return composerOutcome{result: result, refresh: refresh}
	}

	if f.applied(op.OpID) || slices.ContainsFunc(f.Records, func(r composerRecord) bool { return r.DraftOp == op.OpID }) {
		return answer(composerApplied, true), nil
	}
	if op.Kind == composerOpDelete {
		// A deletion brings nothing back, however old it is.
		unknown := f.deleteEntries(op.HistoryIDs)
		return f.finish(op, answer(composerApplied, unknown), "", "")
	}
	if op.SeenRev < f.FloorRev || op.Kind == composerOpInsert && op.At < cutoff {
		return answer(composerTooOld, true), nil
	}
	if composerTextLen(op.Text) > composerTextMaxBytes {
		return answer(composerTooLarge, true), nil
	}

	created := false
	if at < 0 {
		if op.Kind == composerOpDraft && op.Text == "" {
			return f.finish(op, answer(composerApplied, false), "", "")
		}
		if name, live := session(op.Scope); op.RecordID == "" || live {
			id, err := newComposerID("r")
			if err != nil {
				return composerOutcome{}, err
			}
			f.Records = append(f.Records, composerRecord{RecordID: id, Scope: op.Scope, Name: name, TouchedAt: now})
			at, created = len(f.Records)-1, true
		}
	}
	if at < 0 {
		// The page's record is gone and so is its session: only the text is left.
		if op.Kind == composerOpDraft {
			f.addEntry(op.OpID, "", op.Text, composerNotSent, now)
			return f.finish(op, answer(composerConflict, true), op.OpID, "")
		}
		f.addEntry(op.HistoryID, "", op.Text, op.State, min(op.At, now))
		return f.finish(op, answer(composerApplied, true), op.HistoryID, "")
	}

	record := &f.Records[at]
	match := created || op.BaseRev == record.DraftRev || record.DraftOp != "" && slices.Contains(op.Supersedes, record.DraftOp)
	setDraft := func(text string) {
		record.Draft, record.DraftRev, record.DraftOp, record.TouchedAt = text, f.Rev, op.OpID, now
	}

	if op.Kind == composerOpInsert {
		f.addEntry(op.HistoryID, record.RecordID, op.Text, op.State, min(op.At, now))
		inserted := op.State != composerNotSent
		if inserted && match {
			setDraft("")
		}
		return f.finish(op, answer(composerApplied, inserted && !match), op.HistoryID, record.RecordID)
	}

	if op.Text == record.Draft && !(match && op.Text == "") {
		outcome := answer(composerApplied, false)
		outcome.result.DraftRev = record.DraftRev
		return f.finish(op, outcome, "", record.RecordID)
	}
	switch {
	case match:
		setDraft(op.Text)
		return f.finish(op, answer(composerApplied, false), "", record.RecordID)
	case op.Text == "":
		return f.finish(op, answer(composerConflict, true), "", record.RecordID)
	case op.Active:
		id, err := newComposerID("h")
		if err != nil {
			return composerOutcome{}, err
		}
		// As old as it was: being replaced does not extend how long it is stored.
		f.addEntry(id, record.RecordID, record.Draft, composerNotSent, record.TouchedAt)
		setDraft(op.Text)
		return f.finish(op, answer(composerApplied, true), id, record.RecordID)
	default:
		f.addEntry(op.OpID, record.RecordID, op.Text, composerNotSent, now)
		return f.finish(op, answer(composerConflict, true), op.OpID, record.RecordID)
	}
}

// addEntry lists a text unless it was deleted, and lets a known outcome replace
// an unknown one. Blank text has nothing to recover.
func (f *composerFile) addEntry(id, recordID, text, state string, at int64) {
	if strings.TrimSpace(text) == "" || f.deleted(id) {
		return
	}
	if i := f.entry(id); i >= 0 {
		if composerCertainty[state] > composerCertainty[f.History[i].State] {
			f.History[i].State, f.History[i].Rev = state, f.Rev
		}
		return
	}
	f.History = append(f.History, composerEntry{HistoryID: id, RecordID: recordID, Text: text, State: state, At: at, Rev: f.Rev})
}

// deleteEntries removes entries for good, and remembers every ID: an operation
// that adds one of them may still be on its way. It reports whether an ID was
// not known here, so that the page reads the list again.
func (f *composerFile) deleteEntries(ids []string) (unknown bool) {
	wanted := make(map[string]bool, len(ids))
	for _, id := range ids {
		wanted[id] = true
	}
	before := len(f.History)
	f.History = slices.DeleteFunc(f.History, func(e composerEntry) bool { return wanted[e.HistoryID] })
	unknown = before-len(f.History) < len(wanted)
	for _, m := range f.Deleted {
		delete(wanted, m.ID)
	}
	for _, id := range ids {
		if wanted[id] {
			f.Deleted = append(f.Deleted, composerMark{ID: id, Rev: f.Rev})
			delete(wanted, id)
		}
	}
	return unknown
}

// finish remembers the operation, and those it supersedes, and applies the
// limits. Without room the operation changes nothing.
func (f composerFile) finish(op composerOp, outcome composerOutcome, entryID, recordID string) (composerOutcome, error) {
	for _, id := range append([]string{op.OpID}, op.Supersedes...) {
		if !f.applied(id) {
			f.Applied = append(f.Applied, composerMark{ID: id, Rev: f.Rev})
		}
	}
	fits, evicted := f.fit(entryID, recordID, op.Kind == composerOpDelete)
	if !fits {
		return composerOutcome{result: composerResult{OpID: op.OpID, Status: composerFull}, refresh: true}, nil
	}
	outcome.refresh = outcome.refresh || evicted
	outcome.next = &f
	return outcome, nil
}
