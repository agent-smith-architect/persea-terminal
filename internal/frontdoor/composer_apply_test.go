package frontdoor

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// forgetApplied evicts every replay mark, as a full file does.
func (f *composerFixture) forgetApplied() {
	f.t.Helper()
	next := f.next()
	next.forget(&next.Applied, len(next.Applied))
	if err := f.commit(next); err != nil {
		f.t.Fatal(err)
	}
}

// One device saves A and never hears of it; another one saves B on top; the
// first one repeats A.
func TestComposerRepeatedSaveNeverReplacesANewerDraft(t *testing.T) {
	for _, forgotten := range []bool{false, true} {
		t.Run(fmt.Sprintf("forgotten=%v", forgotten), func(t *testing.T) {
			f := newComposerFixture(t)
			a := draftOp("a", 1, 0, 0, "A")
			if got := f.one(a); got.Status != composerApplied || got.DraftRev != 1 || got.RecordID == "" {
				t.Fatalf("first save: %+v", got)
			}
			if got := f.one(draftOp("b", 1, 1, 1, "B")); got.DraftRev != 2 {
				t.Fatalf("second device: %+v", got)
			}
			want := composerApplied
			if forgotten {
				f.forgetApplied()
				want = composerTooOld
			}
			rev := f.state.Rev
			repeat := f.send(a)
			if got := repeat.Results[0]; got.Status != want || got.DraftRev != 0 || !repeat.Refresh || f.draft(1) != "B" || f.state.Rev != rev {
				t.Fatalf("the repeat replaced the draft, or gave a base for it: %q %+v", f.draft(1), repeat)
			}
			f.expectListed()
		})
	}
}

// The file forgets which operations it applied when it is full, by count and by
// size. A repeat from before then must neither replace the newer draft nor hide
// it, and a save that an Insert superseded must not come back.
func TestComposerRepeatAfterTheMarksWereEvicted(t *testing.T) {
	t.Parallel()
	for name, fill := range map[string]func(f *composerFixture){
		"by count": func(f *composerFixture) {
			f.fill(composerMaxApplied, func(i int) composerOp { return deleteOp(fmt.Sprintf("x%d", i), "none") })
		},
		"by size": func(f *composerFixture) {
			session := 10
			for _, bytes := range []int{500 << 10, 50 << 10, 5 << 10} {
				ops := []composerOp{}
				for ; len(ops) < 20; session++ {
					ops = append(ops, draftOp(fmt.Sprintf("big%d", session), session, f.state.Rev, 0, escapeHeavy(bytes)))
				}
				if results := f.send(ops...).Results; results[0].Status != composerApplied || results[19].Status != composerFull {
					f.t.Fatalf("filling with %d bytes: %+v", bytes, results)
				}
			}
			mark := composerMark{ID: strings.Repeat("p", 64), Rev: f.state.Rev + 1}
			pad := make([]string, max(1, (composerFileMaxBytes-f.state.size())/(mark.size()+1)-1))
			for i := range pad {
				pad[i] = fmt.Sprintf("p%063d", i)
			}
			f.send(deleteOp("pad", pad...))
			// A deletion always has room, and its marks need some.
			for i := 0; i < 20 && f.state.applied("late"); i++ {
				f.send(deleteOp(fmt.Sprintf("x%d", i), fmt.Sprintf("none%d", i)))
			}
			if len(f.state.Applied) < 10 {
				f.t.Fatalf("only %d marks are left: more went than had to", len(f.state.Applied))
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newComposerFixture(t)
			f.send(draftOp("o0", 1, 0, 0, "start"), draftOp("p0", 2, 0, 0, "run"))
			f.send(draftOp("other", 1, 1, 1, "theirs"))
			a := draftOp("a", 1, 1, 1, "A")
			a.Active = true
			f.send(a) // takes the place of "theirs"
			f.send(draftOp("b", 1, f.state.Rev, f.state.Rev, "B"))
			// The save that this Insert supersedes is still on its way.
			late := draftOp("late", 2, 1, 1, "run the tests")
			late.Active = true
			insert := f.insertOp("i", 2, 1, 1, "h1", "run the tests", composerSent)
			insert.Supersedes = []string{"late"}
			f.send(insert)
			f.send(draftOp("p1", 2, f.state.Rev, f.state.Rev, "next"))
			f.send(draftOp("p2", 2, f.state.Rev, f.state.Rev, ""))
			fill(f)
			if f.state.applied("a") || f.state.applied("late") {
				t.Fatal("the marks are still there")
			}
			f.reopen()
			for _, op := range []composerOp{a, late} {
				if got := f.one(op); got.Status != composerTooOld {
					t.Fatalf("%s: %+v", op.OpID, got)
				}
			}
			if f.draft(1) != "B" || f.draft(2) != "" {
				t.Fatalf("drafts %q and %q", f.draft(1), f.draft(2))
			}
			if listed := f.listed(); !slices.Contains(listed, "not_sent:theirs") || slices.Contains(listed, "not_sent:B") {
				t.Fatalf("history %d entries", len(listed))
			}
			// What a page writes with the present state is not held up.
			if got := f.one(draftOp("now", 1, f.state.Rev, f.record(1).DraftRev, "B, and more")); got.Status != composerApplied {
				t.Fatalf("a new save: %+v", got)
			}
		})
	}
}

// A replaced draft is listed even if an entry has the operation's ID already,
// or had it and was deleted.
func TestComposerReplacedDraftAlwaysFindsAPlace(t *testing.T) {
	for _, deleted := range []bool{false, true} {
		t.Run(fmt.Sprintf("deleted=%v", deleted), func(t *testing.T) {
			f := newComposerFixture(t)
			f.send(draftOp("o0", 1, 0, 0, "start"))
			f.send(draftOp("o1", 1, 1, 1, "B"))
			mine := draftOp("o2", 1, 1, 1, "mine")
			if got := f.one(mine); got.Status != composerConflict {
				t.Fatalf("%+v", got)
			}
			want := []string{"not_sent:mine", "not_sent:B"}
			if deleted {
				f.send(deleteOp("x", "o2"))
				want = want[1:]
			}
			f.forgetApplied()
			mine.SeenRev, mine.Active = f.state.Rev, true
			if got := f.one(mine); got.Status != composerApplied || f.draft(1) != "mine" {
				t.Fatalf("%+v", got)
			}
			f.expectListed(want...)
		})
	}
}

// A page clears or undoes what it wrote before it hears of the save. That save
// arrives last.
func TestComposerDelayedSaveNeverReversesAClearOrAnUndo(t *testing.T) {
	for name, tc := range map[string]struct {
		before []composerOp
		seen   uint64
		base   uint64
		text   string
	}{
		"clear, without a record": {nil, 0, 0, ""},
		"clear of an empty draft": {[]composerOp{draftOp("o0", 1, 0, 0, "x"), draftOp("o1", 1, 0, 1, "")}, 1, 1, ""},
		// The page wrote before it knew that another device had cleared it.
		"clear with an old base": {[]composerOp{draftOp("o0", 1, 0, 0, "x"), draftOp("o1", 1, 0, 1, "")}, 1, 0, ""},
		"undo":                   {[]composerOp{draftOp("o0", 1, 0, 0, "start")}, 1, 1, "start"},
		"undo with an old base":  {[]composerOp{draftOp("o0", 1, 0, 0, "start")}, 1, 0, "start"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newComposerFixture(t)
			for _, op := range tc.before {
				op.SeenRev = f.state.Rev
				f.send(op)
			}
			save := draftOp("save", 1, tc.seen, tc.base, "written, and taken back")
			save.Active = true
			back := draftOp("back", 1, tc.seen, tc.base, tc.text)
			back.Supersedes = []string{"save"}
			if got := f.one(back); got.Status != composerApplied {
				t.Fatalf("%+v", got)
			}
			f.reopen()
			if got := f.one(save); got.Status != composerApplied || got.DraftRev != 0 {
				t.Fatalf("the late save: %+v", got)
			}
			for _, r := range f.state.Records {
				if r.Draft != tc.text {
					t.Fatalf("draft %q", r.Draft)
				}
			}
			f.expectListed()
		})
	}
}

func TestComposerRepeatedInsertChangesNothing(t *testing.T) {
	f := newComposerFixture(t)
	insert := f.insertOp("o1", 1, 0, 0, "h1", "prompt", composerSent)
	f.send(insert)
	f.forgetApplied()
	rev := f.state.Rev
	if got := f.one(insert); got.Status != composerApplied || got.DraftRev != 1 || f.state.Rev != rev {
		t.Fatalf("repeat: %+v rev %d", got, f.state.Rev)
	}
}

func TestComposerRepeatOfTheStoredDraftKeepsItsBase(t *testing.T) {
	f := newComposerFixture(t)
	a := draftOp("a", 1, 0, 0, "A")
	f.send(a)
	f.forgetApplied()
	rev := f.state.Rev
	if got := f.one(a); got.Status != composerApplied || got.DraftRev != 1 || f.state.Rev != rev {
		t.Fatalf("repeat: %+v", got)
	}
}

// A draft save can overtake or trail the Insert that supersedes it.
func TestComposerInsertClearsTheDraftInEitherOrder(t *testing.T) {
	save := draftOp("o1", 1, 1, 1, "run the tests")
	next := func(insert composerOp) composerOp {
		op := draftOp("o3", 1, 1, 1, "next draft")
		op.Supersedes = []string{"o1", insert.OpID}
		return op
	}
	for name, order := range map[string]func(f *composerFixture, insert composerOp){
		"save first":               func(f *composerFixture, insert composerOp) { f.send(save); f.send(insert) },
		"insert first":             func(f *composerFixture, insert composerOp) { f.send(insert); f.send(save) },
		"one request":              func(f *composerFixture, insert composerOp) { f.send(save, insert) },
		"insert first, marks gone": func(f *composerFixture, insert composerOp) { f.send(insert); f.forgetApplied(); f.send(save) },
	} {
		t.Run(name, func(t *testing.T) {
			f := newComposerFixture(t)
			f.send(draftOp("o0", 1, 0, 0, "run"))
			insert := f.insertOp("o2", 1, 1, 1, "h1", "run the tests", composerSent)
			insert.Supersedes = []string{"o1"}
			order(f, insert)
			if f.draft(1) != "" {
				t.Fatalf("the inserted text is back in the draft: %q", f.draft(1))
			}
			f.expectListed("sent:run the tests")
			if strings.Contains(name, "gone") {
				return // what the page wrote then is refused as well
			}
			// Typed before the page heard of either.
			if got := f.one(next(insert)); got.Status != composerApplied || f.draft(1) != "next draft" {
				t.Fatalf("draft after the insert: %+v %q", got, f.draft(1))
			}
		})
	}
	t.Run("insert and next draft in one request", func(t *testing.T) {
		f := newComposerFixture(t)
		f.send(draftOp("o0", 1, 0, 0, "run"))
		insert := f.insertOp("o2", 1, 1, 1, "h1", "run the tests", composerSent)
		response := f.send(insert, next(insert))
		if f.draft(1) != "next draft" || f.state.Rev != 2 || response.Refresh {
			t.Fatalf("draft %q rev %d refresh %v", f.draft(1), f.state.Rev, response.Refresh)
		}
		f.expectListed("sent:run the tests")
	})
}

// A clear of an empty draft still advances its revision: a page that had not
// seen it must not put its older text back unnoticed.
func TestComposerInsertAdvancesAnEmptyDraft(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o0", 1, 0, 0, "x"))
	f.send(draftOp("o1", 1, 1, 1, ""))
	before := f.record(1).DraftRev
	f.send(f.insertOp("o2", 1, 2, before, "h1", "typed offline", composerSent))
	if after := f.record(1).DraftRev; after <= before {
		t.Fatalf("revision %d after %d", after, before)
	}
	if got := f.one(draftOp("o3", 1, before, before, "typed offline")); got.Status != composerConflict || f.draft(1) != "" {
		t.Fatalf("a late save filled the box again: %+v", got)
	}
}

func TestComposerInsertThatReachedNothingKeepsTheDraft(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o0", 1, 0, 0, "text"))
	response := f.send(f.insertOp("o1", 1, 1, 1, "h1", "text", composerNotSent))
	if f.draft(1) != "text" || response.Refresh {
		t.Fatalf("draft %q refresh %v", f.draft(1), response.Refresh)
	}
	f.expectListed("not_sent:text")
}

func TestComposerInsertOverAnotherDevicesDraft(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o0", 1, 0, 0, "A"))
	f.send(draftOp("o1", 1, 1, 1, "typed elsewhere"))
	response := f.send(f.insertOp("o2", 1, 1, 1, "h1", "A", composerSent))
	if f.draft(1) != "typed elsewhere" || !response.Refresh || response.Results[0].DraftRev != 0 {
		t.Fatalf("draft %q %+v", f.draft(1), response)
	}
	f.expectListed("sent:A")
}

func TestComposerInsertOutcomeOnlyBecomesMoreCertain(t *testing.T) {
	f := newComposerFixture(t)
	step := 0
	report := func(state string, want ...string) {
		t.Helper()
		step++
		f.send(f.insertOp(fmt.Sprintf("o%d", step), 1, f.state.Rev, f.state.Rev, "h1", "deploy", state))
		f.expectListed(want...)
	}
	report(composerUncertain, "uncertain:deploy")
	report(composerSent, "sent:deploy")
	report(composerUncertain, "sent:deploy")
	report(composerNotSent, "sent:deploy")
	f.send(deleteOp("x", "h1"))
	report(composerSent)
}

func TestComposerDraftConflicts(t *testing.T) {
	setup := func(t *testing.T) *composerFixture {
		f := newComposerFixture(t)
		f.send(draftOp("o0", 1, 0, 0, "start"))
		f.clock = f.clock.Add(time.Hour)
		f.send(draftOp("o1", 1, 1, 1, "theirs"))
		f.clock = f.clock.Add(time.Hour)
		return f
	}
	t.Run("in the background, theirs stays", func(t *testing.T) {
		f := setup(t)
		response := f.send(draftOp("o2", 1, 1, 1, "mine"))
		if got := response.Results[0]; got.Status != composerConflict || got.DraftRev != 0 || !response.Refresh || f.draft(1) != "theirs" {
			t.Fatalf("%+v %q", response, f.draft(1))
		}
		f.expectListed("not_sent:mine")
		if f.state.History[0].HistoryID != "o2" {
			t.Fatalf("recovery ID %q", f.state.History[0].HistoryID)
		}
	})
	t.Run("in the background, a clear stays too", func(t *testing.T) {
		f := setup(t)
		f.send(draftOp("clear", 1, 2, 2, ""))
		if got := f.one(draftOp("o2", 1, 1, 1, "mine")); got.Status != composerConflict || f.draft(1) != "" {
			t.Fatalf("%+v %q", got, f.draft(1))
		}
		f.expectListed("not_sent:mine")
	})
	t.Run("while typing, mine wins", func(t *testing.T) {
		f := setup(t)
		touched := f.record(1).TouchedAt
		op := draftOp("o2", 1, 1, 1, "mine")
		op.Active = true
		response := f.send(op)
		if got := response.Results[0]; got.Status != composerApplied || got.DraftRev != f.state.Rev || !response.Refresh || f.draft(1) != "mine" {
			t.Fatalf("%+v %q", response, f.draft(1))
		}
		f.expectListed("not_sent:theirs")
		if e := f.state.History[0]; e.HistoryID == "o2" || e.At != touched {
			t.Fatalf("the replaced draft must keep its age: %+v", e)
		}
	})
	t.Run("same text is no conflict", func(t *testing.T) {
		f := setup(t)
		if got := f.one(draftOp("o2", 1, 1, 1, "theirs")); got.Status != composerApplied || got.DraftRev != 2 || f.record(1).DraftRev != 2 {
			t.Fatalf("%+v", got)
		}
		f.expectListed()
	})
	t.Run("a stale clear keeps their draft", func(t *testing.T) {
		f := setup(t)
		if got := f.one(draftOp("o2", 1, 1, 1, "")); got.Status != composerConflict || f.draft(1) != "theirs" {
			t.Fatalf("%+v %q", got, f.draft(1))
		}
	})
	t.Run("an unanswered save is no conflict", func(t *testing.T) {
		f := setup(t)
		op := draftOp("o2", 1, 1, 1, "typed on")
		op.Supersedes = []string{"o1"}
		if got := f.one(op); got.Status != composerApplied || f.draft(1) != "typed on" {
			t.Fatalf("%+v %q", got, f.draft(1))
		}
		f.expectListed()
	})
}

func TestComposerForgottenDeletionsStillHold(t *testing.T) {
	f := newComposerFixture(t)
	f.send(f.insertOp("o1", 1, 0, 0, "h1", "deleted prompt", composerSent))
	seen := f.state.Rev
	f.send(deleteOp("x", "h1"))
	for i := 0; len(f.state.Deleted) < composerMaxDeleted || f.state.deleted("h1"); i++ {
		ids := make([]string, composerMaxHistory)
		for j := range ids {
			ids[j] = fmt.Sprintf("other-%d-%d", i, j)
		}
		f.send(deleteOp(fmt.Sprintf("x%d", i), ids...))
	}
	if len(f.state.Deleted) != composerMaxDeleted || f.state.FloorRev == 0 {
		t.Fatalf("%d tombstones, floor %d", len(f.state.Deleted), f.state.FloorRev)
	}
	rev := f.state.Rev
	if got := f.one(f.insertOp("late", 1, seen, 0, "h1", "deleted prompt", composerSent)); got.Status != composerTooOld {
		t.Fatalf("a deleted prompt came back: %+v", got)
	}
	if got := f.one(draftOp("late2", 1, seen, 0, "old draft")); got.Status != composerTooOld || f.state.Rev != rev {
		t.Fatalf("an old draft: %+v", got)
	}
	// A page's deletion is never too old.
	if got := f.one(deleteOp("late3", "h9")); got.Status != composerApplied || !f.state.deleted("h9") {
		t.Fatalf("an old deletion: %+v", got)
	}
}

// After a backup was put back the revision is lower than what pages have seen.
// Nothing that they wrote for the later state is taken.
func TestComposerRefusesPagesThatKnowALaterState(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o0", 1, 0, 0, "start"))
	for name, request := range map[string]composerRequest{
		"page":      {KnownRev: 2, Ops: []composerOp{draftOp("o1", 1, 1, 1, "x")}},
		"operation": {KnownRev: 1, Ops: []composerOp{draftOp("o1", 1, 1, 1, "x"), draftOp("o2", 1, 2, 1, "y")}},
	} {
		request.StoreGen = f.state.StoreGen
		if _, err := f.apply(request, noComposerSession); !errors.Is(err, errComposerGeneration) || f.draft(1) != "start" || f.state.Rev != 1 {
			t.Fatalf("%s: %v, draft %q", name, err, f.draft(1))
		}
	}
}

func TestComposerInsertPastRetentionIsTooOld(t *testing.T) {
	f := newComposerFixture(t)
	op := f.insertOp("o1", 1, 0, 0, "h1", "old", composerSent)
	op.At = f.clock.Add(-31 * 24 * time.Hour).UnixMilli()
	if got := f.one(op); got.Status != composerTooOld {
		t.Fatalf("%+v", got)
	}
	op.At, op.OpID = f.clock.Add(time.Hour).UnixMilli(), "o2"
	f.send(op)
	if f.state.History[0].At != f.at() {
		t.Fatal("a clock that runs ahead extends the retention")
	}
}

func TestComposerRecordIdentity(t *testing.T) {
	f := newComposerFixture(t)
	first := f.one(draftOp("o1", 1, 0, 0, "one"))
	if again := f.one(draftOp("o2", 1, 1, 1, "two")); again.RecordID != first.RecordID {
		t.Fatalf("the scope did not find its record: %+v", again)
	}
	// The record's ID wins over the scope that a page still has.
	moved := draftOp("o3", 2, 2, 2, "three")
	moved.RecordID = first.RecordID
	if got := f.one(moved); got.RecordID != first.RecordID || f.draft(1) != "three" || len(f.state.Records) != 1 {
		t.Fatalf("%+v %+v", got, f.state.Records)
	}
	lookup := func(live bool) composerSessionLookup {
		return func(string) (string, bool) { return "main", live }
	}
	send := func(op composerOp, live bool) composerResult {
		t.Helper()
		response, err := f.apply(composerRequest{StoreGen: f.state.StoreGen, KnownRev: f.state.Rev, Ops: []composerOp{op}}, lookup(live))
		if err != nil {
			t.Fatal(err)
		}
		return response.Results[0]
	}
	gone := draftOp("o4", 5, 3, 3, "session is gone")
	gone.RecordID = "rgone"
	if got := send(gone, false); got.Status != composerConflict || got.RecordID != "" || len(f.state.Records) != 1 {
		t.Fatalf("%+v", got)
	}
	goneInsert := f.insertOp("o5", 5, 3, 3, "h5", "sent before", composerSent)
	goneInsert.RecordID = "rgone"
	if got := send(goneInsert, false); got.Status != composerApplied || got.RecordID != "" {
		t.Fatalf("%+v", got)
	}
	f.expectListed("not_sent:session is gone", "sent:sent before")
	if slices.ContainsFunc(f.state.History, func(e composerEntry) bool { return e.RecordID != "" }) {
		t.Fatalf("%+v", f.state.History)
	}
	live := draftOp("o6", 5, 3, 3, "session runs")
	live.RecordID = "rgone"
	if got := send(live, true); got.Status != composerApplied || got.RecordID == "" || got.RecordID == "rgone" || f.record(5).Name != "main" || f.draft(5) != "session runs" {
		t.Fatalf("%+v", got)
	}
	if got := f.one(draftOp("o7", 6, f.state.Rev, 0, "")); got.Status != composerApplied || got.RecordID != "" || len(f.state.Records) != 2 {
		t.Fatalf("an empty draft made a record: %+v", got)
	}
}
