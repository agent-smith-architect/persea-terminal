package broker

import (
	"strings"
	"testing"

	"persea-terminal/internal/proto"
)

func TestFirstLineAndTailBufferPreservesPreMarkerUnderHugeScrollback(t *testing.T) {
	t.Parallel()
	var buf firstLineAndTailBuffer
	buf.firstMax = 8192
	buf.tail.max = 256

	preLine := `PREM_TEST|{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}` + "\n"
	if _, err := buf.Write([]byte(preLine)); err != nil {
		t.Fatal(err)
	}
	// Overflow the tail buffer by 40x to prove the pre-capture marker line is
	// never evicted by tailLimitedBuffer.
	payload := strings.Repeat("scrollback line content 0123456789\n", 300)
	if _, err := buf.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	metaLine := `META_TEST|%1|80|24|0|300|$1|{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}` + "\n"
	if _, err := buf.Write([]byte(metaLine)); err != nil {
		t.Fatal(err)
	}

	if got := buf.firstLineString(); got != preLine {
		t.Fatalf("pre-capture marker line was lost under overflow: got %q want %q", got, preLine)
	}
	if !buf.tail.truncated {
		t.Fatalf("expected tail buffer to report truncation")
	}
	want := proto.Authority{SessionID: "$1"}
	cap, postMarker, err := parseAgentSnapshotCapture(buf.tail.String(), buf.tail.truncated, want, "META_TEST")
	if err != nil {
		t.Fatalf("parseAgentSnapshotCapture failed: %v", err)
	}
	if cap.PaneID != "%1" || cap.Width != 80 || cap.Height != 24 {
		t.Fatalf("unexpected capture metadata: %+v", cap)
	}
	wantMarker := `{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}`
	if postMarker != wantMarker {
		t.Fatalf("postMarker mismatch: got %q want %q", postMarker, wantMarker)
	}
}
