package frontdoor

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type AudioClip struct {
	MediaType string
	Data      []byte
}

type Transcript struct {
	Text           string `json:"text"`
	upstreamStatus int
}

type Transcriber interface {
	Transcribe(context.Context, AudioClip) (Transcript, error)
}

type speechCapability struct {
	Enabled            bool     `json:"enabled"`
	MaxBytes           int      `json:"max_bytes"`
	MaxDurationSeconds int      `json:"max_duration_seconds"`
	Mode               string   `json:"mode"`
	Streaming          bool     `json:"streaming"`
	MediaTypes         []string `json:"media_types"`
	Remote             bool     `json:"remote"`
}

func (s *Server) speechCapability() *speechCapability {
	stt := s.cfg.SpeechToText
	if stt == nil || s.transcriber == nil || !s.cfg.Ingress.PeerUIDConfigured {
		return nil
	}
	return &speechCapability{
		Enabled: true, MaxBytes: stt.MaxBytes, MaxDurationSeconds: stt.MaxDurationSeconds,
		Mode: "utterance", Streaming: false, Remote: stt.AllowRemote,
		MediaTypes: []string{"audio/webm", "audio/ogg", "audio/mp4", "audio/wav"},
	}
}

const (
	uploadDeadline        = 75 * time.Second
	transcriptionDeadline = 200 * time.Second
	responseDeadline      = 280 * time.Second
	maxTranscript         = 128 << 10
)

type transcriptionFailure struct {
	code           string
	retrySeconds   int
	upstreamStatus int
}

func (e transcriptionFailure) Error() string { return e.code }

var transcriptionStatuses = map[string]int{
	"invalid_audio_request": 400, "audio_upload_incomplete": 400,
	"audio_upload_timeout": 408, "speech_policy_changed": 409, "audio_too_large": 413,
	"unsupported_audio": 415, "invalid_audio": 422, "transcription_busy": 429,
	"transcription_provider_error": 502, "transcription_configuration": 502,
	"transcription_unavailable": 503, "transcription_timeout": 504,
}

func writeTranscriptionFailure(w http.ResponseWriter, f transcriptionFailure) (string, int) {
	status, ok := transcriptionStatuses[f.code]
	if !ok {
		status, f.code = 502, "transcription_provider_error"
	}
	if (status == 429 || status == 503) && f.retrySeconds > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(min(f.retrySeconds, 60)))
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": f.code})
	return f.code, status
}

// ParseMediaType alone also accepts repeated parameters and RFC 2231
// continuations. Only one simple codecs declaration is meaningful here.
var audioDeclaration = regexp.MustCompile(`(?i)^audio/[a-z0-9]+([ \t]*;[ \t]*codecs[ \t]*=[ \t]*("[a-z0-9.]+"|[a-z0-9.]+))?$`)

func canonicalAudioType(value string) string {
	if !audioDeclaration.MatchString(value) {
		return ""
	}
	media, params, err := mime.ParseMediaType(value)
	if err != nil {
		return ""
	}
	codec := strings.ToLower(params["codecs"])
	switch media {
	case "audio/webm", "audio/ogg":
		if codec == "" || codec == "opus" {
			return media
		}
	case "audio/mp4":
		switch codec {
		case "", "aac", "mp4a.40.2", "mp4a.40.5", "mp4a.40.29":
			return media
		}
	case "audio/wav":
		if codec == "" || codec == "pcm" || codec == "1" {
			return media
		}
	}
	return ""
}

func validAudioLength(r *http.Request) bool {
	// Go uses -1 for an unknown body length. A literal negative declaration
	// is never valid, even for an upload with no known length.
	values := r.Header.Values("Content-Length")
	if len(values) == 0 {
		return r.ContentLength == -1 || r.ContentLength > 0
	}
	n, err := strconv.ParseUint(values[0], 10, 63)
	return len(values) == 1 && err == nil && n > 0 && int64(n) == r.ContentLength
}

// This recognizes containers only. The provider decodes and limits duration.
func (a AudioClip) validContainer() bool {
	b := a.Data
	if len(b) < 4 {
		return false
	}
	switch a.MediaType {
	case "audio/webm":
		return string(b[:4]) == "\x1a\x45\xdf\xa3"
	case "audio/ogg":
		return string(b[:4]) == "OggS"
	case "audio/mp4":
		size := binary.BigEndian.Uint32(b)
		return size >= 16 && int64(size) <= int64(len(b)) && size%4 == 0 && string(b[4:8]) == "ftyp"
	case "audio/wav":
		return len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE"
	}
	return false
}

func (s *Server) transcribeAudio(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	capability := s.speechCapability()
	if capability == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	// Log only canonical metadata. A canceled client may leave without a response.
	outcome, status := "canceled", 0
	var media string
	var n, upstreamStatus int
	var uploadTime, providerTime time.Duration
	defer func() {
		frontLogf("component=frontdoor event=transcription outcome=%q status=%d media_type=%q bytes=%d upload_ms=%d provider_ms=%d upstream_status=%d remote=%t",
			outcome, status, media, n, uploadTime.Milliseconds(), providerTime.Milliseconds(), upstreamStatus, capability.Remote)
	}()
	fail := func(code string) { outcome, status = writeTranscriptionFailure(w, transcriptionFailure{code: code}) }
	// An open document may still describe a previous transport policy.
	expectedPolicy := "local"
	if capability.Remote {
		expectedPolicy = "remote"
	}
	if policy, ok := one(r.Header, "X-Persea-Speech-Policy"); !ok || policy != expectedPolicy {
		fail("speech_policy_changed")
		return
	}
	types := r.Header.Values("Content-Type")
	if r.URL.RawQuery != "" || r.URL.ForceQuery || len(types) != 1 || len(r.Header.Values("Content-Encoding")) != 0 || !validAudioLength(r) {
		fail("invalid_audio_request")
		return
	}
	media = canonicalAudioType(types[0])
	if media == "" {
		if typ, _, err := mime.ParseMediaType(types[0]); err != nil || !strings.Contains(typ, "/") {
			fail("invalid_audio_request")
			return
		}
		fail("unsupported_audio")
		return
	}
	limit := capability.MaxBytes
	if r.ContentLength > int64(limit) {
		fail("audio_too_large")
		return
	}
	busy := func() {
		outcome, status = writeTranscriptionFailure(w, transcriptionFailure{code: "transcription_busy", retrySeconds: 1})
	}
	if !s.transcriptionLimiter.allowRate(4, 1) {
		busy()
		return
	}
	select {
	case s.transcriptionSlots <- struct{}{}:
		defer func() { <-s.transcriptionSlots }()
	default:
		busy()
		return
	}
	size := limit
	if r.ContentLength >= 0 {
		size = int(r.ContentLength)
	}
	// A single buffer, one overflow byte and room for multipart framing.
	release, ok := s.admitUploadBytes(int64(size) + 1 + (16 << 10))
	if !ok {
		busy()
		return
	}
	defer release()
	controller := http.NewResponseController(w)
	now := time.Now()
	_ = controller.SetWriteDeadline(now.Add(responseDeadline))
	_ = controller.SetReadDeadline(now.Add(uploadDeadline))
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if s.transcriptionShutdown != nil {
		stop := context.AfterFunc(s.transcriptionShutdown, cancel)
		defer stop()
	}
	// Interrupt a stalled body on shutdown. Wait for the callback before
	// returning so it can never set a deadline on a reused connection.
	interrupted := make(chan struct{})
	stopRead := context.AfterFunc(ctx, func() { _ = controller.SetReadDeadline(time.Now()); close(interrupted) })
	body := http.MaxBytesReader(w, r.Body, int64(size))
	buf := make([]byte, size+1)
	// Require a clean EOF even for chunked uploads. ReadFull would turn
	// both a complete short body and a truncated chunk into UnexpectedEOF.
	var err error
	for err == nil {
		var count int
		count, err = body.Read(buf[n:])
		n += count
	}
	uploadTime = time.Since(now)
	if !stopRead() {
		<-interrupted
	}
	if s.transcriptionShutdown != nil && s.transcriptionShutdown.Err() != nil {
		fail("transcription_unavailable")
		return
	}
	var large *http.MaxBytesError
	var timeout net.Error
	switch {
	case errors.As(err, &large):
		fail("audio_too_large")
		return
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout():
		fail("audio_upload_timeout")
		return
	case errors.Is(err, context.Canceled):
		return
	// A transport read error can itself cancel the request context.
	// Report truncation while a half-closed client can still read the reply.
	case err != io.EOF || int64(n) < r.ContentLength:
		fail("audio_upload_incomplete")
		return
	case n == 0:
		fail("invalid_audio_request")
		return
	case ctx.Err() != nil:
		return
	}
	clip := AudioClip{MediaType: media, Data: buf[:n]}
	if !clip.validContainer() {
		fail("invalid_audio")
		return
	}
	upstream, stop := context.WithTimeout(ctx, transcriptionDeadline)
	defer stop()
	start := time.Now()
	transcript, err := s.transcriber.Transcribe(upstream, clip)
	providerTime = time.Since(start)
	var failure transcriptionFailure
	if err == nil {
		upstreamStatus = transcript.upstreamStatus
		if upstreamStatus == 0 {
			upstreamStatus = http.StatusOK
		}
	} else if errors.As(err, &failure) {
		upstreamStatus = failure.upstreamStatus
	}
	if ctx.Err() != nil {
		if r.Context().Err() == nil {
			fail("transcription_unavailable")
		}
		return
	}
	if errors.Is(upstream.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		fail("transcription_timeout")
		return
	}
	if err != nil {
		outcome, status = writeTranscriptionFailure(w, failure)
		return
	}
	if len(transcript.Text) > maxTranscript || !utf8.ValidString(transcript.Text) {
		fail("transcription_provider_error")
		return
	}
	outcome, status = "ok", http.StatusOK
	_ = json.NewEncoder(w).Encode(transcript)
}
