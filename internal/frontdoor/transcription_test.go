package frontdoor

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"persea-terminal/internal/config"
)

const speechRoute = "/api/transcriptions"

func speechTestServer(t *testing.T, stt *config.SpeechToText) *Server {
	cfg := ergoFrontConfig(t)
	cfg.SpeechToText = stt
	dir := writeTestStaticBundle(t, `<html><head><meta name="persea-style-nonce" content="`+styleNoncePlaceholder+`"></head><body></body></html>`)
	s := newServer(cfg, dir, cfg.Ingress.CanonicalHost)
	t.Cleanup(s.clipboardImages.close)
	t.Cleanup(s.agentRegistry.close)
	return s
}

func testSpeechConfig() *config.SpeechToText {
	return &config.SpeechToText{Enabled: true, Provider: "openai", UnixSocket: "/run/private.sock", SocketGroup: "private", Path: "/v1/audio/transcriptions", Prompt: "hidden", MaxBytes: 64, MaxDurationSeconds: 300}
}

func remoteSpeechConfig(t *testing.T) *config.SpeechToText {
	return &config.SpeechToText{Enabled: true, Provider: "openai", EndpointURL: "https://voice.example.org", Path: "/custom", AllowRemote: true, BearerTokenFile: writeTestToken(t), MaxBytes: 64, MaxDurationSeconds: 300}
}

func speechRequest(t *testing.T, s *Server, media string, body io.Reader, mutate func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	return ergoRequest(t, s, "POST", speechRoute, media, body, func(r *http.Request) {
		policy := "local"
		if s.cfg.SpeechToText.AllowRemote {
			policy = "remote"
		}
		r.Header.Set("X-Persea-Speech-Policy", policy)
		if mutate != nil {
			mutate(r)
		}
	})
}

func loggedSpeechRequest(t *testing.T, s *Server, media, audio, outcome string, upstream int) *httptest.ResponseRecorder {
	t.Helper()
	var lines []string
	previous := frontLogf
	frontLogf = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	defer func() { frontLogf = previous }()
	rr := speechRequest(t, s, media, strings.NewReader(audio), nil)
	// Match the entire line so neither credentials, prompt, audio, transcript
	// nor provider error details can appear alongside the allowed fields.
	want := fmt.Sprintf(`^component=frontdoor event=transcription outcome=%q status=%d media_type=%q bytes=%d upload_ms=[0-9]+ provider_ms=[0-9]+ upstream_status=%d remote=%t$`,
		outcome, rr.Code, media, len(audio), upstream, s.cfg.SpeechToText.AllowRemote)
	if len(lines) != 1 || !regexp.MustCompile(want).MatchString(lines[0]) {
		t.Errorf("expected one metadata-only transcription log matching %s, got %d lines", want, len(lines))
	}
	return rr
}

func TestTranscriptionLogBeforeProvider(t *testing.T) {
	s := speechTestServer(t, remoteSpeechConfig(t))
	rr := loggedSpeechRequest(t, s, "audio/ogg", "invalid private audio", "invalid_audio", 0)
	assertSpeechFailure(t, rr, 422, "invalid_audio")
}

func assertSpeechFailure(t *testing.T, rr *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	assertBoundedRefusal(t, code, rr, status, "OggS")
	if rr.Header().Get("Content-Type") != "application/json" || strings.TrimSpace(rr.Body.String()) != `{"code":"`+code+`"}` {
		t.Errorf("want JSON error %q, got %q %q", code, rr.Header().Get("Content-Type"), rr.Body.String())
	}
}

func TestTranscriptionCapabilities(t *testing.T) {
	for _, stt := range []*config.SpeechToText{nil, testSpeechConfig(), remoteSpeechConfig(t)} {
		s := speechTestServer(t, stt)
		get := func(path string) *httptest.ResponseRecorder { return ergoRequest(t, s, "GET", path, "", nil, nil) }
		api := get("/api/capabilities")
		var caps map[string]json.RawMessage
		if api.Code != 200 || json.Unmarshal(api.Body.Bytes(), &caps) != nil {
			t.Fatal("capabilities unavailable")
		}
		want := ""
		if stt != nil {
			want = `{"enabled":true,"max_bytes":64,"max_duration_seconds":300,"mode":"utterance","streaming":false,"media_types":["audio/webm","audio/ogg","audio/mp4","audio/wav"],"remote":false}`
			if stt.AllowRemote {
				want = strings.Replace(want, `"remote":false`, `"remote":true`, 1)
			}
		}
		if string(caps["speech_to_text"]) != want {
			t.Errorf("capability mismatch %s", caps["speech_to_text"])
		}
		for _, p := range []string{"/", "/terminal?engine=unified-dev", "/workspace", "/file", "/index.html", "/api/capabilities", "/api/csrf", "//terminal"} {
			rr := get(p)
			eligible := stt != nil && (p == "/" || strings.HasPrefix(p, "/terminal") || p == "/workspace")
			policy := "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=()"
			if eligible {
				policy = strings.Replace(policy, "microphone=()", "microphone=(self)", 1)
			}
			if rr.Header().Get("Permissions-Policy") != policy {
				t.Errorf("%s policy %s", p, rr.Header().Get("Permissions-Policy"))
			}
			if strings.Contains(rr.Body.String(), "persea-speech-to-text") != eligible {
				t.Errorf("%s unexpected meta", p)
			}
			if eligible {
				if !strings.Contains(rr.Body.String(), `<meta name="persea-speech-to-text" content="`+html.EscapeString(want)+`">`) {
					t.Errorf("%s meta differs", p)
				}
				nonce := documentNonce(t, rr)
				csp := strings.Replace(baseContentSecurityPolicy, "style-src 'self'", "style-src 'self' 'nonce-"+nonce+"'", 1)
				if strings.HasPrefix(p, "/terminal") {
					csp += "; style-src-attr 'unsafe-inline'"
				}
				if rr.Header().Get("Content-Security-Policy") != csp {
					t.Errorf("%s CSP drift", p)
				}
			}
		}
		if stt == nil {
			if got := ergoRequest(t, s, "POST", speechRoute, "audio/ogg", strings.NewReader("OggS"), nil); got.Code != 405 && got.Code != 404 {
				t.Fatal("unexpected route")
			}
		}
	}
}
func writeTestToken(t *testing.T) string {
	p := t.TempDir() + "/test-token"
	if err := os.WriteFile(p, []byte("synthetic-token\n"), 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestTranscriptionIngress(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	for _, tc := range append(ergoMutationRedCases(s.cfg),
		ergoRedCase{"host", 403, func(r *http.Request) { r.Host = "other" }},
		ergoRedCase{"forwarded", 403, func(r *http.Request) { r.Header.Set("X-Forwarded-Host", "other") }},
		ergoRedCase{"tailscale", 403, func(r *http.Request) { r.Header.Set("Tailscale-Other", "unknown") }},
		ergoRedCase{"metadata", 403, func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") }},
		ergoRedCase{"duplicate", 403, func(r *http.Request) { r.Header.Add("X-Persea-CSRF", ergoCSRF) }},
	) {
		if tc.status != 403 {
			continue
		}
		rr := ergoRequest(t, s, "POST", speechRoute, "audio/ogg", strings.NewReader("OggS"), tc.mutate)
		assertBoundedRefusal(t, tc.name, rr, 403, "OggS")
	}
	agent := httptest.NewRecorder()
	ar := httptest.NewRequest("POST", speechRoute, nil)
	s.agentSocketHandler().ServeHTTP(agent, ar.WithContext(context.WithValue(ar.Context(), agentPeerKey{}, agentPeerIdentity{uid: uint32(os.Getuid())})))
	if agent.Code != 404 {
		t.Fatalf("agent route %d", agent.Code)
	}
	s.cfg.Ingress.PeerUIDConfigured = false
	r := httptest.NewRequest("POST", speechRoute, nil).WithContext(context.Background())
	r.Host = s.listen
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, r)
	if w.Code != 405 && w.Code != 404 {
		t.Errorf("fallback route %d", w.Code)
	}
}

type transcribeFunc func(context.Context, AudioClip) (Transcript, error)

func (f transcribeFunc) Transcribe(ctx context.Context, c AudioClip) (Transcript, error) {
	return f(ctx, c)
}

func TestTranscriptionSpeechPolicy(t *testing.T) {
	for _, tc := range []struct {
		policy, stale string
		cfg           *config.SpeechToText
	}{
		{"local", "remote", testSpeechConfig()},
		{"remote", "local", remoteSpeechConfig(t)},
	} {
		t.Run(tc.policy, func(t *testing.T) {
			s := speechTestServer(t, tc.cfg)
			s.transcriptionLimiter.now = func() time.Time { return time.Unix(5, 0) }
			calls := 0
			s.transcriber = transcribeFunc(func(context.Context, AudioClip) (Transcript, error) {
				calls++
				return Transcript{Text: "ok"}, nil
			})
			for name, values := range map[string][]string{
				"missing": nil, "empty": {""}, "duplicate": {tc.policy, tc.policy},
				"conflicting": {tc.policy, tc.stale}, "joined": {tc.policy + ", " + tc.stale},
				"invalid": {"unknown"}, "case": {strings.ToUpper(tc.policy)}, "space": {tc.policy + " "},
				"mismatch": {tc.stale},
			} {
				t.Run(name, func(t *testing.T) {
					body := strings.NewReader("OggS")
					rr := ergoRequest(t, s, "POST", speechRoute, "audio/ogg", body, func(r *http.Request) {
						for _, value := range values {
							r.Header.Add("X-Persea-Speech-Policy", value)
						}
					})
					if body.Len() != len("OggS") || calls != 0 {
						t.Errorf("policy refusal read audio or reached the provider (%d calls)", calls)
					}
					assertSpeechFailure(t, rr, 409, "speech_policy_changed")
				})
			}
			// With the clock frozen, the entire initial burst must still be available.
			for range 4 {
				rr := speechRequest(t, s, "audio/ogg", strings.NewReader("OggS"), nil)
				if rr.Code != 200 {
					t.Fatalf("matching policy refused with %d", rr.Code)
				}
			}
			if calls != 4 {
				t.Errorf("got %d provider calls, want 4", calls)
			}
		})
	}
}

func TestTranscriptionAudio(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	var sent AudioClip
	s.transcriber = transcribeFunc(func(ctx context.Context, c AudioClip) (Transcript, error) {
		sent = c
		return Transcript{Text: "hello"}, nil
	})
	for _, tc := range []struct {
		media, data string
		status      int
		mutate      func(*http.Request)
	}{
		{"audio/webm;codecs=opus", "\x1a\x45\xdf\xa3", 200, nil},
		{"audio/ogg; codecs=\"opus\"", "OggS", 200, nil},
		{"audio/mp4;codecs=mp4a.40.2", "\x00\x00\x00\x10ftypM4A xxxx", 200, nil},
		{"audio/wav; codecs=1", "RIFFxxxxWAVE", 200, nil},
		{"audio/ogg", "OggS" + strings.Repeat("x", 60), 200, func(r *http.Request) { r.ContentLength = -1 }},
		{"audio/ogg", "OggS" + strings.Repeat("x", 61), 413, func(r *http.Request) { r.ContentLength = -1 }},
		{"audio/ogg", "OggS" + strings.Repeat("x", 61), 413, nil},
		{"audio/ogg", "OggS", 400, func(r *http.Request) { r.URL.ForceQuery = true }},
		{"audio/ogg", "OggS", 400, func(r *http.Request) { r.URL.RawQuery = "a=b" }},
		{"audio/ogg", "OggS", 400, func(r *http.Request) { r.Header.Add("Content-Type", "audio/ogg") }},
		{"audio/ogg", "OggS", 400, func(r *http.Request) { r.Header.Set("Content-Encoding", "") }},
		{"audio/ogg", "", 400, nil},
		{"", "OggS", 400, nil},
		{"audio/ogg", "RIFFxxxxWAVE", 422, nil},
		{"audio/mp4", "xxxxftyp", 422, nil},
		{"audio/ogg;codecs=opus;codecs=opus", "OggS", 415, nil},
		{"audio/ogg;codecs*=utf-8''opus", "OggS", 415, nil},
		{"audio/ogg;codecs=vorbis", "OggS", 415, nil},
		{"audio/ogg;charset=utf-8", "OggS", 415, nil},
		{"audio/mp4;codecs=avc1", "fake", 415, nil},
		{"video/webm", "fake", 415, nil},
	} {
		sent = AudioClip{}
		s.transcriptionLimiter.at = time.Time{}
		rr := speechRequest(t, s, tc.media, strings.NewReader(tc.data), tc.mutate)
		if rr.Code != tc.status || rr.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s %d expected %d", tc.media, rr.Code, tc.status)
		}
		if tc.status == 200 {
			if string(sent.Data) != tc.data || sent.MediaType != strings.Split(tc.media, ";")[0] || rr.Body.String() != "{\"text\":\"hello\"}\n" {
				t.Errorf("bad audio relay for %s", tc.media)
			}
		} else if sent.MediaType != "" {
			t.Errorf("invalid %s forwarded", tc.media)
		}
	}
}

func TestTranscriptionAdmission(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	now := time.Unix(5, 0)
	s.transcriptionLimiter.now = func() time.Time { return now }
	started := make(chan struct{}, 2)
	finish := make(chan struct{})
	s.transcriber = transcribeFunc(func(ctx context.Context, clip AudioClip) (Transcript, error) {
		started <- struct{}{}
		<-finish
		return Transcript{}, nil
	})
	post := func() *httptest.ResponseRecorder {
		return speechRequest(t, s, "audio/ogg", strings.NewReader("OggS"), nil)
	}
	done := make(chan int, 2)
	for range 2 {
		go func() { done <- post().Code }()
	}
	for range 2 {
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			close(finish)
			t.Fatal("two jobs did not start")
		}
	}
	rr := post()
	if rr.Code != 429 || rr.Header().Get("Retry-After") != "1" {
		t.Error("third concurrent job admitted")
	}
	close(finish)
	if <-done != 200 || <-done != 200 || s.uploadInFlightCount != 0 || s.uploadInFlightBytes != 0 {
		t.Fatal("upload release")
	}
	s.maxUploadInFlightBytes = 3
	if post().Code != 429 {
		t.Fatal("shared budget not charged")
	}
	s.maxUploadInFlightBytes = 0
	if post().Code != 429 {
		t.Fatal("burst not limited")
	}
	now = now.Add(time.Second)
	if post().Code != 200 {
		t.Fatal("no refill")
	}
}

func TestTranscriptionDeadlineAndCancellation(t *testing.T) {
	for _, mode := range []string{"slow", "disconnect", "shutdown"} {
		t.Run(mode, func(t *testing.T) {
			started, canceled := make(chan struct{}), make(chan struct{})
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				close(started)
				if mode == "slow" {
					time.Sleep(150 * time.Millisecond)
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"text":"ok"}`)
					return
				}
				select {
				case <-r.Context().Done():
					close(canceled)
				case <-time.After(5 * time.Second):
				}
			}))
			defer upstream.Close()
			cfg := testSpeechConfig()
			cfg.EndpointURL, cfg.UnixSocket, cfg.SocketGroup = upstream.URL, "", ""
			s := speechTestServer(t, cfg)
			shutdown, stop := context.WithCancel(context.Background())
			defer stop()
			s.transcriptionShutdown = shutdown
			socket := shortTestDir(t) + "/http"
			ln, err := net.Listen("unix", socket)
			if err != nil {
				t.Fatal(err)
			}
			srv := &http.Server{Handler: s.handler(), ReadTimeout: 100 * time.Millisecond, WriteTimeout: 100 * time.Millisecond,
				ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
					return context.WithValue(ctx, ingressKey{}, ingressIdentity{uid: s.cfg.Ingress.PeerUID})
				}}
			go func() { _ = srv.Serve(ln) }()
			defer srv.Close()
			client := &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", socket)
			}}}
			defer client.CloseIdleConnections()
			ctx, abort := context.WithCancel(context.Background())
			defer abort()
			req, _ := http.NewRequestWithContext(ctx, "POST", "http://localhost"+speechRoute, &slowChunkReader{data: []byte("OggSxxxx"), chunk: 2, delay: 40 * time.Millisecond})
			req.Header.Set("X-Forwarded-Host", s.cfg.Ingress.CanonicalHost)
			req.Header.Set("X-Forwarded-Proto", "http")
			req.Header.Set("Tailscale-User-Login", s.cfg.Ingress.OperatorLogin)
			req.Header.Set("Origin", externalOrigin(s.cfg.Ingress))
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			req.Header.Set("Cookie", csrfCookie+"="+ergoCSRF)
			req.Header.Set("X-Persea-CSRF", ergoCSRF)
			req.Header.Set("X-Persea-Speech-Policy", "local")
			req.Header.Set("Content-Type", "audio/ogg")
			done := make(chan int, 1)
			go func() {
				resp, err := client.Do(req)
				if err != nil {
					done <- 0
					return
				}
				defer resp.Body.Close()
				_, _ = io.Copy(io.Discard, resp.Body)
				done <- resp.StatusCode
			}()
			select {
			case <-started:
			case status := <-done:
				t.Fatalf("upstream not reached %d", status)
			case <-time.After(3 * time.Second):
				t.Fatal("upload stuck")
			}
			if mode == "slow" {
				if status := <-done; status != 200 {
					t.Errorf("deadline %d", status)
				}
				return
			}
			if mode == "shutdown" {
				stop()
			} else {
				abort()
			}
			select {
			case <-canceled:
			case <-time.After(2 * time.Second):
				t.Fatal("upstream not canceled")
			}
			if status := <-done; mode == "shutdown" && status != 503 {
				t.Errorf("shutdown status %d", status)
			}
		})
	}
}

type speechDeadlineRecorder struct {
	*httptest.ResponseRecorder
	read, write time.Time
}

func (w *speechDeadlineRecorder) SetReadDeadline(at time.Time) error  { w.read = at; return nil }
func (w *speechDeadlineRecorder) SetWriteDeadline(at time.Time) error { w.write = at; return nil }

func TestTranscriptionDeadlineValues(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	var deadline time.Time
	s.transcriber = transcribeFunc(func(ctx context.Context, _ AudioClip) (Transcript, error) {
		deadline, _ = ctx.Deadline()
		return Transcript{}, context.DeadlineExceeded
	})
	r := httptest.NewRequest("POST", speechRoute, strings.NewReader("OggS"))
	r.Header.Set("X-Persea-Speech-Policy", "local")
	r.Header.Set("Content-Type", "audio/ogg")
	id := ingressIdentity{uid: s.cfg.Ingress.PeerUID, operator: s.cfg.Ingress.OperatorLogin, origin: externalOrigin(s.cfg.Ingress)}
	r = r.WithContext(context.WithValue(r.Context(), ingressKey{}, id))
	w := &speechDeadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	before := time.Now()
	s.transcribeAudio(w, r)
	after := time.Now()
	for span, at := range map[time.Duration]time.Time{75 * time.Second: w.read, 280 * time.Second: w.write, 200 * time.Second: deadline} {
		if at.Before(before.Add(span)) || at.After(after.Add(span)) {
			t.Errorf("incorrect deadline for %s", span)
		}
	}
	assertBoundedRefusal(t, "timeout", w.ResponseRecorder, 504, "OggS")
	if !strings.Contains(w.Body.String(), "transcription_timeout") {
		t.Error("wrong timeout code")
	}
}

type truncatedClip struct{ cancel context.CancelFunc }

func (c truncatedClip) Read(p []byte) (int, error) {
	// net/http cancels the request context on a socket read error, even
	// when the client only closed its write side and can read the reply.
	c.cancel()
	return copy(p, "OggS"), io.ErrUnexpectedEOF
}

func TestTranscriptionUploadFailures(t *testing.T) {
	for _, tc := range []struct {
		name   string
		body   io.Reader
		length int64
		status int
		code   string
	}{
		{"truncated chunk", io.MultiReader(strings.NewReader("OggS"), iotest.ErrReader(io.ErrUnexpectedEOF)), -1, 400, "audio_upload_incomplete"},
		{"before first byte", iotest.ErrReader(io.ErrUnexpectedEOF), -1, 400, "audio_upload_incomplete"},
		{"midstream", io.MultiReader(strings.NewReader("OggS"), iotest.ErrReader(io.ErrClosedPipe)), -1, 400, "audio_upload_incomplete"},
		{"short", strings.NewReader("OggS"), 8, 400, "audio_upload_incomplete"},
		{"missing bytes", strings.NewReader(""), 8, 400, "audio_upload_incomplete"},
		{"empty chunked", strings.NewReader(""), -1, 400, "invalid_audio_request"},
		{"empty declared", strings.NewReader(""), 0, 400, "invalid_audio_request"},
		{"invalid length", strings.NewReader("OggS"), -2, 400, "invalid_audio_request"},
		{"oversize", strings.NewReader(strings.Repeat("x", 65)), -1, 413, "audio_too_large"},
		{"timeout", io.MultiReader(strings.NewReader("OggS"), iotest.ErrReader(os.ErrDeadlineExceeded)), 8, 408, "audio_upload_timeout"},
		{"deadline", iotest.ErrReader(context.DeadlineExceeded), -1, 408, "audio_upload_timeout"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := speechTestServer(t, testSpeechConfig())
			s.transcriber = transcribeFunc(func(context.Context, AudioClip) (Transcript, error) {
				t.Fatal("failed upload reached provider")
				return Transcript{}, nil
			})
			rr := speechRequest(t, s, "audio/ogg", tc.body, func(r *http.Request) {
				r.ContentLength = tc.length
			})
			assertSpeechFailure(t, rr, tc.status, tc.code)
			if len(s.transcriptionSlots) != 0 || s.uploadInFlightCount != 0 || s.uploadInFlightBytes != 0 {
				t.Error("upload admission was not released")
			}
		})
	}
}

func TestTranscriptionInvalidDeclarations(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	s.transcriber = transcribeFunc(func(context.Context, AudioClip) (Transcript, error) {
		t.Error("malformed request reached provider")
		return Transcript{}, nil
	})
	for _, tc := range []struct{ header, value string }{
		{"Content-Type", ""},
		{"Content-Type", "bad type"},
		{"Content-Length", "-1"},
		{"Content-Length", "bad"},
	} {
		rr := speechRequest(t, s, "audio/ogg", strings.NewReader("OggS"), func(r *http.Request) {
			r.Header.Set(tc.header, tc.value)
		})
		assertSpeechFailure(t, rr, 400, "invalid_audio_request")
	}
}

func TestTranscriptionCanceledUpload(t *testing.T) {
	s := speechTestServer(t, testSpeechConfig())
	s.transcriber = transcribeFunc(func(context.Context, AudioClip) (Transcript, error) {
		t.Error("canceled upload reached provider")
		return Transcript{}, nil
	})
	speechRequest(t, s, "audio/ogg", strings.NewReader("OggS"), func(r *http.Request) {
		ctx, cancel := context.WithCancel(r.Context())
		*r = *r.WithContext(ctx)
		cancel()
	})
	rr := speechRequest(t, s, "audio/ogg", nil, func(r *http.Request) {
		ctx, cancel := context.WithCancel(r.Context())
		*r = *r.WithContext(ctx)
		r.Body = io.NopCloser(truncatedClip{cancel})
		r.ContentLength = 8
	})
	assertSpeechFailure(t, rr, 400, "audio_upload_incomplete")
	shutdown, stop := context.WithCancel(t.Context())
	s.transcriptionShutdown = shutdown
	stop()
	rr = speechRequest(t, s, "audio/ogg", strings.NewReader("OggS"), nil)
	assertSpeechFailure(t, rr, 503, "transcription_unavailable")
}
