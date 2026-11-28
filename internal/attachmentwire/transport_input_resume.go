package attachmentwire

import (
	"bytes"
	"fmt"
)

// Input resume requests let a paused Control page ask the broker whether it
// has caught up enough to resume typing without sending a real keystroke.
//
// Browser to server: "PERSEA-INPUT-RESUME/1 REQUEST".
// Server to browser: "PERSEA-INPUT-RESUME/1 RESUMED" (typing pause cleared)
// or "PERSEA-INPUT-RESUME/1 STILL_PAUSED" (page is still behind; pause stays
// active without extending the broker's quiet timer).
//
// Like liveness, refusal and input-result frames, these are reserved text
// transport frames and are not counted for attachment flow control.
const TransportInputResumePrefix = "PERSEA-INPUT-RESUME/1 "

type TransportInputResumeKind uint8

const (
	TransportInputResumeRequest TransportInputResumeKind = iota + 1
	TransportInputResumeResumed
	TransportInputResumeStillPaused
)

// EncodeTransportInputResume encodes one input-resume request or reply.
func EncodeTransportInputResume(kind TransportInputResumeKind, direction Direction) ([]byte, error) {
	switch kind {
	case TransportInputResumeRequest:
		if direction != BrowserToServer {
			return nil, fmt.Errorf("transport input resume protocol violation")
		}
		return []byte(TransportInputResumePrefix + "REQUEST"), nil
	case TransportInputResumeResumed:
		if direction != ServerToBrowser {
			return nil, fmt.Errorf("transport input resume protocol violation")
		}
		return []byte(TransportInputResumePrefix + "RESUMED"), nil
	case TransportInputResumeStillPaused:
		if direction != ServerToBrowser {
			return nil, fmt.Errorf("transport input resume protocol violation")
		}
		return []byte(TransportInputResumePrefix + "STILL_PAUSED"), nil
	default:
		return nil, fmt.Errorf("transport input resume protocol violation")
	}
}

// DecodeTransportInputResume recognizes the reserved input-resume namespace.
// Once the prefix is present, only the canonical verb for the given direction
// is accepted.
func DecodeTransportInputResume(raw []byte, direction Direction) (TransportInputResumeKind, bool, error) {
	if !bytes.HasPrefix(raw, []byte(TransportInputResumePrefix)) {
		return 0, false, nil
	}
	verb := string(raw[len(TransportInputResumePrefix):])
	switch verb {
	case "REQUEST":
		if direction == BrowserToServer {
			return TransportInputResumeRequest, true, nil
		}
	case "RESUMED":
		if direction == ServerToBrowser {
			return TransportInputResumeResumed, true, nil
		}
	case "STILL_PAUSED":
		if direction == ServerToBrowser {
			return TransportInputResumeStillPaused, true, nil
		}
	}
	return 0, true, fmt.Errorf("transport input resume protocol violation")
}
