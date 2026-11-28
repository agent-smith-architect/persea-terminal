package attachmentwire

import "testing"

func TestTransportInputResumeRoundTripAndDirection(t *testing.T) {
	for _, tc := range []struct {
		kind      TransportInputResumeKind
		direction Direction
		opposite  Direction
		wire      string
	}{
		{TransportInputResumeRequest, BrowserToServer, ServerToBrowser, "PERSEA-INPUT-RESUME/1 REQUEST"},
		{TransportInputResumeResumed, ServerToBrowser, BrowserToServer, "PERSEA-INPUT-RESUME/1 RESUMED"},
		{TransportInputResumeStillPaused, ServerToBrowser, BrowserToServer, "PERSEA-INPUT-RESUME/1 STILL_PAUSED"},
	} {
		encoded, err := EncodeTransportInputResume(tc.kind, tc.direction)
		if err != nil || string(encoded) != tc.wire {
			t.Fatalf("encode=%q err=%v want %q", encoded, err, tc.wire)
		}
		kind, recognized, err := DecodeTransportInputResume(encoded, tc.direction)
		if err != nil || !recognized || kind != tc.kind {
			t.Fatalf("decode %q = %v %t %v", encoded, kind, recognized, err)
		}
		if _, recognized, err := DecodeTransportInputResume(encoded, tc.opposite); !recognized || err == nil {
			t.Fatalf("wrong-direction decode of %q recognized=%t err=%v", encoded, recognized, err)
		}
		if _, err := EncodeTransportInputResume(tc.kind, tc.opposite); err == nil {
			t.Fatalf("wrong-direction encode of %v succeeded", tc.kind)
		}
	}
	for _, bad := range []string{"", "request", "RESUMED ", "STILL_PAUSED extra", "UNKNOWN"} {
		for _, dir := range []Direction{BrowserToServer, ServerToBrowser} {
			if _, recognized, err := DecodeTransportInputResume([]byte(TransportInputResumePrefix+bad), dir); !recognized || err == nil {
				t.Fatalf("decoded %q dir=%v: recognized=%t err=%v", bad, dir, recognized, err)
			}
		}
	}
	for _, other := range []string{`{"type":"LIVE"}`, "PERSEA-INPUT/1 1", "PERSEA-INPUT-RESUME/2 REQUEST"} {
		for _, dir := range []Direction{BrowserToServer, ServerToBrowser} {
			if _, recognized, err := DecodeTransportInputResume([]byte(other), dir); recognized || err != nil {
				t.Fatalf("%q dir=%v recognized=%t err=%v", other, dir, recognized, err)
			}
		}
	}
}
