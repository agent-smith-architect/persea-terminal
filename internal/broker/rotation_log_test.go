package broker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"persea-terminal/internal/unifiedjournal"
)

func TestRotationLogsStructuredCompletion(t *testing.T) {
	// Swaps package-global brokerLogf; do not mark parallel.
	origLogf := brokerLogf
	defer func() { brokerLogf = origLogf }()

	var mu sync.Mutex
	var lines []string
	brokerLogf = func(format string, args ...any) {
		mu.Lock()
		lines = append(lines, fmt.Sprintf(format, args...))
		mu.Unlock()
	}
	rotationOKLines := func(sessionID string) []string {
		mu.Lock()
		defer mu.Unlock()
		sessionFilter := fmt.Sprintf("session=%q", sessionID)
		var matched []string
		for _, line := range lines {
			if strings.Contains(line, "event=rotation_ok") && strings.Contains(line, sessionFilter) {
				matched = append(matched, line)
			}
		}
		return matched
	}
	clearLines := func() {
		mu.Lock()
		lines = nil
		mu.Unlock()
	}

	t.Run("automatic_rotation_reports_predecessor_pressure", func(t *testing.T) {
		clearLines()
		fixture := newAdoptionFixture(t, 4)
		sessionID := fixture.startPaneCommand(t, "rot-log-auto", `sh -c 'stty -echo; printf "ROT-LOG-READY\n"; while :; do sleep 1; done'`)
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		pollUntil(t, 10*time.Second, "pre-rotation marker", func() bool {
			return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("ROT-LOG-READY"))
		})
		before, err := fixture.effects.readRotationPressure(adoption.Key)
		if err != nil {
			t.Fatalf("readRotationPressure before: %v", err)
		}
		if before.logical <= 0 || before.logicalCap <= 0 || before.physical <= 0 || before.physicalCap <= 0 {
			t.Fatalf("expected positive predecessor pressure before rotation, got %+v", before)
		}
		var sealed unifiedRotationPressure
		var sealedErr error
		var sawSealed bool
		fixture.effects.mu.Lock()
		fixture.effects.rotationEdge = func(session, edge string) {
			if session == sessionID && edge == "predecessor_sealed" {
				sealed, sealedErr = fixture.effects.readRotationPressure(adoption.Key)
				sawSealed = true
			}
		}
		fixture.effects.mu.Unlock()
		if err := fixture.effects.rotateSession(ctx, sessionID); err != nil {
			t.Fatalf("rotateSession: %v", err)
		}
		if !sawSealed || sealedErr != nil {
			t.Fatalf("expected sealed pressure snapshot: saw=%t err=%v", sawSealed, sealedErr)
		}
		// physical_bytes tracks realm.physicalTotal, which includes the materialized successor.
		if sealed.logical != before.logical || sealed.physical < before.physical {
			t.Fatalf("unexpected sealed pressure transition: before=%+v sealed=%+v", before, sealed)
		}
		want := fmt.Sprintf("component=broker event=rotation_ok realm=%q server=%q session=%q refit=false logical_bytes=%d logical_cap=%d physical_bytes=%d physical_cap=%d",
			fixture.cfg.Realm, fixture.server.Label, sessionID, sealed.logical, sealed.logicalCap, sealed.physical, sealed.physicalCap)
		got := rotationOKLines(sessionID)
		if len(got) != 1 || got[0] != want {
			t.Fatalf("rotation_ok lines=%q want exactly [%q]", got, want)
		}
	})

	t.Run("pressure_error_logs_negative_one_on_refit", func(t *testing.T) {
		clearLines()
		fixture := newAdoptionFixture(t, 4)
		sessionID := fixture.startPaneCommand(t, "rot-log-refit", `sh -c 'stty -echo; printf "REFIT-LOG-READY\n"; while :; do sleep 1; done'`)
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		pollUntil(t, 10*time.Second, "pre-refit marker", func() bool {
			return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("REFIT-LOG-READY"))
		})
		detail, err := details(fixture.server, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		authority, err := incarnation(fixture.server)
		if err != nil {
			t.Fatal(err)
		}
		authority.Realm, authority.Server, authority.SessionID, authority.SessionCreated = fixture.cfg.Realm, fixture.server.Label, detail.ID, detail.Created
		source, err := buildSourceWitness(ctx, fixture.server, authority.BootID, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		fixture.effects.mu.Lock()
		fixture.effects.rotationPressure = func(unifiedjournal.PaneKey) (unifiedRotationPressure, error) {
			return unifiedRotationPressure{}, errors.New("pressure read failed")
		}
		fixture.effects.mu.Unlock()
		if err := fixture.effects.refitSession(ctx, authority, source, source.Columns+5, strings.Repeat("p", 43)); err != nil {
			t.Fatalf("refitSession should not fail on pressure read error: %v", err)
		}
		want := fmt.Sprintf("component=broker event=rotation_ok realm=%q server=%q session=%q refit=true logical_bytes=-1 logical_cap=-1 physical_bytes=-1 physical_cap=-1",
			fixture.cfg.Realm, fixture.server.Label, sessionID)
		got := rotationOKLines(sessionID)
		if len(got) != 1 || got[0] != want {
			t.Fatalf("rotation_ok lines=%q want exactly [%q]", got, want)
		}
	})
}
