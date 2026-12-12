package frontdoor

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestControlTakeoverReclaimHandleFencesForeignOwner(t *testing.T) {
	front, _, addr, offer, incumbent, cleanup := f3StageOffer(t, "reclaim-fence", "P1-6 reclaim-fence", "reclaim")
	defer cleanup()

	// 1. A foreign reclaim_handle must be refused with 409 lease_owner_changed
	//    without consuming the offer or displacing the incumbent.
	wrongReclaim := strings.Repeat("Z", 43)
	got1, err := f3Post(addr, map[string]string{
		"request_id":     strings.Repeat("R", 43),
		"offer":          offer,
		"reclaim_handle": wrongReclaim,
	})
	if err != nil {
		t.Fatal(err)
	}
	var errPayload map[string]string
	_ = json.Unmarshal(got1.body, &errPayload)
	if got1.status != http.StatusConflict || errPayload["code"] != "lease_owner_changed" {
		t.Fatalf("wrong reclaim_handle status=%d body=%s, want 409 lease_owner_changed", got1.status, string(got1.body))
	}

	// 2. The incumbent lease must remain completely undisturbed.
	snap := front.leases.snapshot(f3Authority("reclaim-fence"))
	if snap.Owner.IsZero() {
		t.Fatal("foreign reclaim refusal cleared incumbent lease")
	}

	// 3. Using the exact incumbent handle in reclaim_handle succeeds on the same offer.
	front.leases.mu.Lock()
	incumbentHandle := front.leases.entries[authorityKey(f3Authority("reclaim-fence"))].owner.handle
	front.leases.mu.Unlock()
	if incumbentHandle == "" {
		t.Fatal("incumbent owner missing handle")
	}
	got2, err := f3Post(addr, map[string]string{
		"request_id":     strings.Repeat("S", 43),
		"offer":          offer,
		"reclaim_handle": incumbentHandle,
	})
	if err != nil {
		t.Fatal(err)
	}
	var okPayload map[string]string
	_ = json.Unmarshal(got2.body, &okPayload)
	if got2.status != http.StatusCreated || !validTakeoverToken(okPayload["handle"]) {
		t.Fatalf("matching reclaim_handle status=%d body=%s, want 201 + handle", got2.status, string(got2.body))
	}

	// 4. Even if a foreign owner replaces the incumbent between POST and WS dial,
	//    WS transferIfMatchingHandle fails closed with lease_held without displacing!
	foreignOwner := front.leases.newOwner(f3Authority("reclaim-fence"), "foreign-holder", true)
	foreignOwner.handle = strings.Repeat("F", 43)
	_ = front.leases.transfer(foreignOwner)
	_ = incumbent.Close()

	candidate, _, dialErr := f3DialTakeover(addr, okPayload["handle"])
	if dialErr != nil {
		t.Fatalf("dial raced reclaim: %v", dialErr)
	}
	reason := readWSCloseReasonSkippingText(t, candidate)
	_ = candidate.Close()
	if reason != "lease_held" {
		t.Fatalf("raced reclaim close reason=%q, want lease_held", reason)
	}
	afterSnap := front.leases.snapshot(f3Authority("reclaim-fence"))
	if afterSnap.Owner != foreignOwner.ref {
		t.Fatalf("raced reclaim displaced foreign owner: got %+v want %+v", afterSnap.Owner, foreignOwner.ref)
	}
}
