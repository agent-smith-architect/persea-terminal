package frontdoor

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"persea-terminal/internal/proto"
)

func TestBrowserLivenessLogIncludesBoundedDiagnostics(t *testing.T) {
	origLogf := frontLogf
	defer func() { frontLogf = origLogf }()

	var (
		mu    sync.Mutex
		lines []string
	)
	frontLogf = func(format string, args ...any) {
		mu.Lock()
		lines = append(lines, fmt.Sprintf(format, args...))
		mu.Unlock()
	}

	broker := startFakeAttachBroker(t, false)
	front, addr := startFrontHTTP(t, broker.listener.Addr().String())
	front.browserProofTimeout = 150 * time.Millisecond
	a := proto.Authority{
		Realm:          "r",
		Server:         "s",
		UID:            uint32(os.Getuid()),
		SelectorKind:   "socket_name",
		SelectorValue:  "liveness-diag",
		BootID:         "b",
		ServerPID:      1,
		ServerStart:    2,
		SessionID:      "$diag",
		SessionCreated: 3,
	}
	handle, _ := front.handles.mint(a)
	ws := dialTerminalWS(t, front, addr, handle, "control")
	defer ws.Close()
	_ = readWSAttachment(t, ws)

	if reason := readWSCloseReason(t, ws); reason != "browser_liveness" {
		t.Fatalf("close reason = %q, want browser_liveness", reason)
	}

	mu.Lock()
	captured := append([]string(nil), lines...)
	mu.Unlock()

	found := false
	for _, line := range captured {
		if strings.Contains(line, `component=frontdoor event=terminal_failure code="browser_liveness" realm="r" server="s" session="$diag"`) {
			if !strings.Contains(line, `liveness_cause="proof_timer_expired"`) ||
				!strings.Contains(line, `conn_age_ms=`) ||
				!strings.Contains(line, `proof_age_ms=`) {
				t.Fatalf("browser_liveness log missing bounded diagnostics: %q", line)
			}
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("did not find browser_liveness terminal_failure log in %v", captured)
	}
}
