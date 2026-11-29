// Package attachmentwire is the single translation boundary between the
// browser attachment transport and terminal.Frame. Server frames use a bounded
// JSON header followed by raw bytes; browser frames remain JSON with base64 input.
// The terminal package keeps its native Go JSON representation. Both wire
// directions represent uint64 values as decimal strings for JavaScript.
package attachmentwire

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"unicode/utf8"

	"persea-terminal/internal/terminal"
)

// MaxWireBytes is the smallest power-of-two envelope that carries a valid
// 2 MiB history even when every byte needs six-byte JSON escaping, plus the
// existing 256 KiB raw replay, the length prefix, and bounded frame metadata.
const MaxWireBytes = 16 << 20

// MaxHeaderBytes allows worst-case history escaping plus scalar metadata.
// The four-byte big-endian header length is checked before JSON is decoded.
const MaxHeaderBytes = 6*terminal.HistoryByteCap + 4096

type Direction uint8

const (
	ServerToBrowser Direction = iota + 1
	BrowserToServer
)

var serverTypes = map[terminal.FrameType]bool{
	terminal.FramePrepare: true,
	terminal.FrameCommit:  true,
	terminal.FrameLive:    true,
	terminal.FrameMode:    true,
	terminal.FrameEnd:     true,
}

var browserTypes = map[terminal.FrameType]bool{
	terminal.FrameReady:       true,
	terminal.FrameDefer:       true,
	terminal.FrameModeRequest: true,
	terminal.FrameInput:       true,
	terminal.FrameResize:      true,
	terminal.FrameHistory:     true,
}

func malformed(format string, args ...any) error {
	return fmt.Errorf("%w: %s", terminal.ErrMalformed, fmt.Sprintf(format, args...))
}

func directionAllows(direction Direction, frameType terminal.FrameType) bool {
	switch direction {
	case ServerToBrowser:
		return serverTypes[frameType]
	case BrowserToServer:
		return browserTypes[frameType]
	default:
		return false
	}
}

// Encode emits the browser wire representation of one already-typed frame.
func Encode(frame terminal.Frame, direction Direction) ([]byte, error) {
	if err := frame.Validate(); err != nil {
		return nil, err
	}
	if !directionAllows(direction, frame.Type) {
		return nil, malformed("frame %q is invalid for direction", frame.Type)
	}
	if frame.Type == terminal.FrameDefer && !validDeferReason(frame.Reason) {
		return nil, malformed("invalid DEFER reason %q", frame.Reason)
	}

	value := map[string]any{
		"version": frame.Version,
		"type":    frame.Type,
		"source":  frame.Source,
		"epoch":   strconv.FormatUint(frame.Epoch, 10),
	}
	if frame.Cut != 0 {
		value["cut"] = strconv.FormatUint(frame.Cut, 10)
	}
	var payload []byte
	switch frame.Type {
	case terminal.FramePrepare:
		value["kind"] = frame.Kind
		value["columns"] = frame.Columns
		value["rows"] = frame.Rows
		value["history"] = append([]string{}, frame.History...)
		value["truncated"] = frame.Truncated
		value["replay"] = len(frame.Replay)
		payload = frame.Replay
		if frame.Kind == terminal.CutHistory {
			value["request"] = strconv.FormatUint(frame.Request, 10)
			value["effective_history_rows"] = frame.EffectiveHistoryRows
		}
	case terminal.FrameResize:
		value["columns"] = frame.Columns
		value["rows"] = frame.Rows
	case terminal.FrameHistory:
		value["request"] = strconv.FormatUint(frame.Request, 10)
		value["history_rows"] = frame.HistoryRows
	case terminal.FrameLive:
		value["data"] = len(frame.Data)
		payload = frame.Data
	case terminal.FrameInput:
		value["data"] = base64.StdEncoding.EncodeToString(frame.Data)
	case terminal.FrameMode, terminal.FrameModeRequest:
		value["mode"] = frame.Mode
		if frame.Reason != "" {
			value["reason"] = frame.Reason
		}
	case terminal.FrameDefer, terminal.FrameEnd:
		value["reason"] = frame.Reason
	}

	if frame.Stream != "" {
		value["stream"] = frame.Stream
	}
	if frame.Resumed {
		value["resumed"] = true
	}
	if frame.Compacted {
		value["compacted"] = true
	}
	if frame.Position != nil {
		value["seq"] = strconv.FormatUint(frame.Position.Sequence, 10)
		value["offset"] = strconv.FormatUint(frame.Position.Offset, 10)
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, malformed("encode: %v", err)
	}
	if direction == ServerToBrowser {
		if len(raw) > MaxHeaderBytes || 4+len(raw)+len(payload) > MaxWireBytes {
			return nil, terminal.ErrSaturated
		}
		wire := make([]byte, 4+len(raw)+len(payload))
		binary.BigEndian.PutUint32(wire, uint32(len(raw)))
		copy(wire[4:], raw)
		copy(wire[4+len(raw):], payload)
		return wire, nil
	}
	if len(raw) > MaxWireBytes {
		return nil, terminal.ErrSaturated
	}
	return raw, nil
}

// EncodeCoreJSON translates the exact JSON bytes emitted by terminal.Epoch.
func EncodeCoreJSON(raw []byte, direction Direction) ([]byte, error) {
	frame, err := terminal.DecodeFrame(raw)
	if err != nil {
		return nil, err
	}
	return Encode(frame, direction)
}

// Decode validates one browser wire frame and returns the canonical typed
// representation consumed by terminal.Epoch.HandleFrame. Server byte payloads
// borrow raw's storage; callers must not change raw while using the frame.
func Decode(raw []byte, direction Direction) (terminal.Frame, error) {
	if len(raw) == 0 || len(raw) > MaxWireBytes {
		return terminal.Frame{}, malformed("wire payload is empty or oversized")
	}
	var payload []byte
	if direction == ServerToBrowser {
		if len(raw) < 4 {
			return terminal.Frame{}, malformed("truncated header length")
		}
		headerLength := binary.BigEndian.Uint32(raw[:4])
		if headerLength == 0 || headerLength > MaxHeaderBytes || uint64(headerLength) > uint64(len(raw)-4) {
			return terminal.Frame{}, malformed("invalid header length")
		}
		payload = raw[4+int(headerLength):]
		raw = raw[4 : 4+int(headerLength)]
		if len(payload) > max(terminal.ReplayByteCap, terminal.MaxEgressBytes) {
			return terminal.Frame{}, malformed("oversized byte payload")
		}
	}
	if !utf8.Valid(raw) {
		return terminal.Frame{}, malformed("header is not valid UTF-8")
	}
	object, err := decodeObject(raw)
	if err != nil {
		return terminal.Frame{}, err
	}

	frameTypeText, err := requiredString(object, "type")
	if err != nil {
		return terminal.Frame{}, err
	}
	frameType := terminal.FrameType(frameTypeText)
	if !directionAllows(direction, frameType) {
		return terminal.Frame{}, malformed("frame %q is invalid for direction", frameType)
	}
	if err := validateKeys(object, frameType); err != nil {
		return terminal.Frame{}, err
	}
	if direction == ServerToBrowser && frameType != terminal.FrameLive && frameType != terminal.FramePrepare && len(payload) != 0 {
		return terminal.Frame{}, malformed("unexpected byte payload")
	}

	version, err := requiredInt(object, "version")
	if err != nil {
		return terminal.Frame{}, err
	}
	source, err := requiredString(object, "source")
	if err != nil {
		return terminal.Frame{}, err
	}
	epochText, err := requiredString(object, "epoch")
	if err != nil {
		return terminal.Frame{}, err
	}
	epoch, err := parseUint64(epochText, "epoch")
	if err != nil {
		return terminal.Frame{}, err
	}
	frame := terminal.Frame{Version: version, Type: frameType, Source: source, Epoch: epoch}

	if _, ok := object["cut"]; ok {
		cutText, err := requiredString(object, "cut")
		if err != nil {
			return terminal.Frame{}, err
		}
		frame.Cut, err = parseUint64(cutText, "cut")
		if err != nil {
			return terminal.Frame{}, err
		}
	}
	if _, ok := object["request"]; ok {
		requestText, err := requiredString(object, "request")
		if err != nil {
			return terminal.Frame{}, err
		}
		frame.Request, err = parseUint64(requestText, "request")
		if err != nil {
			return terminal.Frame{}, err
		}
	}
	if _, ok := object["seq"]; ok {
		position := terminal.StreamPosition{}
		for key, target := range map[string]*uint64{"seq": &position.Sequence, "offset": &position.Offset} {
			text, err := requiredString(object, key)
			if err != nil {
				return terminal.Frame{}, err
			}
			if *target, err = parseCount(text, key); err != nil {
				return terminal.Frame{}, err
			}
		}
		frame.Position = &position
	}
	if _, ok := object["stream"]; ok {
		if frame.Stream, err = requiredString(object, "stream"); err != nil {
			return terminal.Frame{}, err
		}
	}
	if _, ok := object["resumed"]; ok {
		if err = decodeField(object, "resumed", &frame.Resumed); err != nil {
			return terminal.Frame{}, err
		}
		if !frame.Resumed {
			return terminal.Frame{}, malformed("resumed is present only when true")
		}
	}
	if _, ok := object["compacted"]; ok {
		if err = decodeField(object, "compacted", &frame.Compacted); err != nil {
			return terminal.Frame{}, err
		}
		if !frame.Compacted {
			return terminal.Frame{}, malformed("compacted is present only when true")
		}
	}
	switch frameType {
	case terminal.FramePrepare:
		kind, err := requiredString(object, "kind")
		if err != nil {
			return terminal.Frame{}, err
		}
		frame.Kind = terminal.CutKind(kind)
		if frame.Columns, err = requiredInt(object, "columns"); err != nil {
			return terminal.Frame{}, err
		}
		if frame.Rows, err = requiredInt(object, "rows"); err != nil {
			return terminal.Frame{}, err
		}
		if frame.History, err = decodeHistory(object["history"]); err != nil {
			return terminal.Frame{}, err
		}
		if err = decodeField(object, "truncated", &frame.Truncated); err != nil {
			return terminal.Frame{}, err
		}
		if frame.Replay, err = binaryPayload(object, "replay", payload, 0, terminal.ReplayByteCap); err != nil {
			return terminal.Frame{}, err
		}
		if frame.Kind == terminal.CutHistory {
			if frame.EffectiveHistoryRows, err = requiredInt(object, "effective_history_rows"); err != nil {
				return terminal.Frame{}, err
			}
		}
	case terminal.FrameResize:
		if frame.Columns, err = requiredInt(object, "columns"); err != nil {
			return terminal.Frame{}, err
		}
		if frame.Rows, err = requiredInt(object, "rows"); err != nil {
			return terminal.Frame{}, err
		}
	case terminal.FrameHistory:
		if frame.HistoryRows, err = requiredInt(object, "history_rows"); err != nil {
			return terminal.Frame{}, err
		}
	case terminal.FrameLive:
		if frame.Data, err = binaryPayload(object, "data", payload, 1, terminal.MaxEgressBytes); err != nil {
			return terminal.Frame{}, err
		}
	case terminal.FrameInput:
		encoded, err := requiredString(object, "data")
		if err != nil {
			return terminal.Frame{}, err
		}
		if frame.Data, err = decodeBase64(encoded, "data"); err != nil {
			return terminal.Frame{}, err
		}
	case terminal.FrameMode, terminal.FrameModeRequest:
		mode, err := requiredString(object, "mode")
		if err != nil {
			return terminal.Frame{}, err
		}
		frame.Mode = terminal.Mode(mode)
		if _, ok := object["reason"]; ok {
			frame.Reason, err = requiredString(object, "reason")
			if err != nil {
				return terminal.Frame{}, err
			}
		}
	case terminal.FrameDefer, terminal.FrameEnd:
		frame.Reason, err = requiredString(object, "reason")
		if err != nil {
			return terminal.Frame{}, err
		}
		if frameType == terminal.FrameDefer && !validDeferReason(frame.Reason) {
			return terminal.Frame{}, malformed("invalid DEFER reason %q", frame.Reason)
		}
	}
	if err := frame.Validate(); err != nil {
		return terminal.Frame{}, err
	}
	return frame, nil
}

func validDeferReason(reason string) bool {
	switch reason {
	case "ACTIVE_CONTACT_OR_SCROLL_GESTURE", "INTERSECTING_DOM_SELECTION", "AFFECTED_XTERM_SELECTION", "VISIBLE_ANCHOR_WOULD_BE_EVICTED":
		return true
	default:
		return false
	}
}

func decodeHistory(raw json.RawMessage) ([]string, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('[') {
		return nil, malformed("history must be an array")
	}
	rows := []string{}
	total := 0
	for decoder.More() {
		if len(rows) == terminal.HistoryRowCap {
			return nil, terminal.ErrSaturated
		}
		token, err := decoder.Token()
		row, ok := token.(string)
		if err != nil || !ok || len(row) > terminal.HistoryRowByteCap {
			return nil, malformed("invalid history row")
		}
		total += len(row) + 1
		if total > terminal.HistoryByteCap {
			return nil, terminal.ErrSaturated
		}
		rows = append(rows, row)
	}
	if token, err = decoder.Token(); err != nil || token != json.Delim(']') {
		return nil, malformed("unterminated history")
	}
	return rows, nil
}

func decodeObject(raw []byte) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil, malformed("wire frame must be a JSON object")
	}
	object := make(map[string]json.RawMessage)
	for decoder.More() {
		// PREPARE is the largest schema: 13 fields with a history request,
		// plus stream, resumed, seq and offset. Reject excess fields before
		// allocating an unbounded malformed index.
		if len(object) == 17 {
			return nil, malformed("too many wire fields")
		}
		keyToken, err := decoder.Token()
		if err != nil {
			return nil, malformed("invalid object key: %v", err)
		}
		key, ok := keyToken.(string)
		if !ok {
			return nil, malformed("object key is not a string")
		}
		if _, duplicate := object[key]; duplicate {
			return nil, malformed("duplicate field %q", key)
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return nil, malformed("invalid field %q: %v", key, err)
		}
		object[key] = value
	}
	if token, err = decoder.Token(); err != nil || token != json.Delim('}') {
		return nil, malformed("unterminated wire object")
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		return nil, malformed("trailing JSON")
	}
	return object, nil
}

func validateKeys(object map[string]json.RawMessage, frameType terminal.FrameType) error {
	required := []string{"version", "type", "source", "epoch"}
	optional := []string{}
	switch frameType {
	case terminal.FramePrepare:
		required = append(required, "cut", "kind", "columns", "rows", "history", "truncated", "replay")
		kind, err := requiredString(object, "kind")
		if err != nil {
			return err
		}
		if terminal.CutKind(kind) == terminal.CutHistory {
			required = append(required, "request", "effective_history_rows")
		}
		optional = append(optional, "stream", "resumed", "compacted")
	case terminal.FrameReady, terminal.FrameCommit:
		required = append(required, "cut")
	case terminal.FrameDefer:
		required = append(required, "cut", "reason")
	case terminal.FrameLive:
		required = append(required, "cut", "data")
	case terminal.FrameModeRequest:
		required = append(required, "mode")
	case terminal.FrameMode:
		required = append(required, "mode")
		optional = append(optional, "reason")
	case terminal.FrameInput:
		required = append(required, "data")
	case terminal.FrameResize:
		required = append(required, "columns", "rows")
	case terminal.FrameHistory:
		required = append(required, "request", "history_rows")
	case terminal.FrameEnd:
		required = append(required, "reason")
	default:
		return malformed("unknown frame type %q", frameType)
	}
	if frameType == terminal.FramePrepare || frameType == terminal.FrameLive {
		// A position is both fields or neither.
		_, seq := object["seq"]
		_, offset := object["offset"]
		if seq != offset {
			return malformed("position needs seq and offset")
		}
		optional = append(optional, "seq", "offset")
	}
	allowed := make(map[string]bool, len(required)+len(optional))
	for _, key := range append(required, optional...) {
		allowed[key] = true
	}
	for _, key := range required {
		if _, ok := object[key]; !ok {
			return malformed("missing field %q", key)
		}
	}
	for key := range object {
		if !allowed[key] {
			return malformed("unexpected field %q", key)
		}
	}
	return nil
}

func decodeField(object map[string]json.RawMessage, key string, target any) error {
	if bytes.Equal(bytes.TrimSpace(object[key]), []byte("null")) {
		return malformed("null field %q", key)
	}
	if err := json.Unmarshal(object[key], target); err != nil {
		return malformed("invalid field %q: %v", key, err)
	}
	return nil
}

func binaryPayload(object map[string]json.RawMessage, key string, payload []byte, minimum, maximum int) ([]byte, error) {
	length, err := requiredInt(object, key)
	if err != nil || length < minimum || length > maximum || length != len(payload) {
		return nil, malformed("invalid %s byte length", key)
	}
	return payload, nil
}

func requiredString(object map[string]json.RawMessage, key string) (string, error) {
	var value string
	if err := decodeField(object, key, &value); err != nil {
		return "", err
	}
	return value, nil
}

func requiredInt(object map[string]json.RawMessage, key string) (int, error) {
	var value int
	if err := decodeField(object, key, &value); err != nil {
		return 0, err
	}
	return value, nil
}

// parseCount is parseUint64 that also accepts zero.
func parseCount(value, name string) (uint64, error) {
	if value == "0" {
		return 0, nil
	}
	return parseUint64(value, name)
}

func parseUint64(value, name string) (uint64, error) {
	if value == "" || value[0] == '0' || len(value) > 20 {
		return 0, malformed("%s is not a canonical positive uint64", name)
	}
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil || parsed == 0 || strconv.FormatUint(parsed, 10) != value {
		return 0, malformed("%s is not a canonical positive uint64", name)
	}
	return parsed, nil
}

func decodeBase64(value, name string) ([]byte, error) {
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil || base64.StdEncoding.EncodeToString(decoded) != value {
		return nil, malformed("%s is not canonical padded base64", name)
	}
	return decoded, nil
}
