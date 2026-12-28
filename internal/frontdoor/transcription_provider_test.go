package frontdoor

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
)

func TestTranscriptionGateway(t *testing.T) {
	for _, tc := range []struct {
		mime, ext, data, model, language, prompt string
	}{
		{"audio/webm", "webm", "\x1a\x45\xdf\xa3data", "", "", ""},
		{"audio/ogg", "ogg", "OggSdata", "cohere-transcribe-2-nano", "", ""},
		{"audio/mp4", "mp4", "\x00\x00\x00\x10ftypM4A xxxx", "", "auto", ""},
		{"audio/wav", "wav", "RIFFxxxxWAVE", "other-model", "de", "Eine Frage"},
	} {
		t.Run(tc.ext, func(t *testing.T) {
			dir := shortTestDir(t)
			cfg := testSpeechConfig()
			cfg.UnixSocket, cfg.Model, cfg.Language, cfg.Prompt = dir+"/gw", tc.model, tc.language, tc.prompt
			cfg.BearerTokenCredential = config.SpeechTokenCredential
			t.Setenv("CREDENTIALS_DIRECTORY", dir)
			if err := os.WriteFile(dir+"/"+config.SpeechTokenCredential, []byte("synthetic-example-for-local-gateway\n"), 0400); err != nil {
				t.Fatal(err)
			}
			ln, err := net.Listen("unix", cfg.UnixSocket)
			if err != nil {
				t.Fatal(err)
			}
			gateway := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.RequestURI() != "/v1/audio/transcriptions" || r.ContentLength <= int64(len(tc.data)) ||
					!reflect.DeepEqual(r.Header.Values("Authorization"), []string{"Bearer synthetic-example-for-local-gateway"}) ||
					r.Header.Get("Cookie") != "" || r.Header.Get("X-Persea-CSRF") != "" ||
					r.Header.Get("X-Persea-Speech-Policy") != "" || len(r.Header.Values("Content-Encoding")) != 0 {
					t.Error("gateway request metadata")
				}
				media, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
				if err != nil || media != "multipart/form-data" || len(params["boundary"]) == 0 || len(params["boundary"]) > 70 {
					t.Error("gateway boundary")
					return
				}
				m, err := r.MultipartReader()
				if err != nil {
					t.Error(err)
					return
				}
				fields := map[string]string{}
				for {
					part, err := m.NextPart()
					if err == io.EOF {
						break
					}
					if err != nil {
						t.Error(err)
						return
					}
					key := part.FormName()
					if _, ok := fields[key]; ok {
						t.Error("duplicate field")
					}
					if key == "file" && (part.FileName() != "dictation."+tc.ext || part.Header.Get("Content-Type") != tc.mime) {
						t.Error("invalid audio part")
					}
					data, err := io.ReadAll(part)
					if err != nil {
						t.Error(err)
						return
					}
					fields[key] = string(data)
				}
				expected := map[string]string{"response_format": "json", "file": tc.data}
				for k, v := range map[string]string{"model": tc.model, "language": tc.language, "prompt": tc.prompt} {
					if v != "" {
						expected[k] = v
					}
				}
				if !reflect.DeepEqual(fields, expected) {
					t.Error("unexpected multipart fields")
				}
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.Header().Set("X-Voice-Model", "private")
				_, _ = io.WriteString(w, `{"text":"Grüße","other":"private"}`)
			})}
			go func() { _ = gateway.Serve(ln) }()
			defer gateway.Close()
			s := speechTestServer(t, cfg)
			rr := loggedSpeechRequest(t, s, tc.mime, tc.data, "ok", 200)
			if rr.Code != 200 || rr.Body.String() != "{\"text\":\"Grüße\"}\n" || rr.Header().Get("X-Voice-Model") != "" {
				t.Error("unexpected gateway response")
			}
		})
	}
}

func TestTranscriptionProviderResponses(t *testing.T) {
	for _, tc := range []struct {
		status      int
		data, retry string
		want        int
		code, delay string
	}{
		{200, `{"text":""}`, "", 200, "", ""},
		{201, `{"text":""}`, "", 200, "", ""},
		{200, `{"text":"ok"}{}`, "", 502, "transcription_provider_error", ""},
		{200, `{"text":"a","text":"b"}`, "", 502, "transcription_provider_error", ""},
		{200, `{"text":null}`, "", 502, "transcription_provider_error", ""},
		{200, `{"Text":"a"}`, "", 502, "transcription_provider_error", ""},
		{200, `{"text":1}`, "", 502, "transcription_provider_error", ""},
		{200, "{\"text\":\"\xff\"}", "", 502, "transcription_provider_error", ""},
		{200, `{"text":"` + strings.Repeat("x", maxTranscript+1) + `"}`, "", 502, "transcription_provider_error", ""},
		{200, `{"text":"ok"}` + strings.Repeat(" ", maxSpeechResponse), "", 502, "transcription_provider_error", ""},
		{400, `{"error":{"code":"unsupported_parameter","message":"private"}}`, "", 502, "transcription_configuration", ""},
		{400, `{"error":{"code":"invalid_file_format","message":"private"}}`, "", 422, "invalid_audio", ""},
		{400, "private", "", 422, "invalid_audio", ""},
		{401, "private", "", 502, "transcription_configuration", ""},
		{403, "private", "", 502, "transcription_configuration", ""},
		{404, "private", "", 502, "transcription_configuration", ""},
		{413, "private", "", 413, "audio_too_large", ""},
		{415, "private", "", 415, "unsupported_audio", ""},
		{422, "private", "", 422, "invalid_audio", ""},
		{429, "private", "2", 429, "transcription_busy", "2"},
		{429, "private", "9000", 429, "transcription_busy", "60"},
		{503, "private", "-3", 503, "transcription_unavailable", ""},
		{503, "private", time.Now().Add(2 * time.Hour).UTC().Format(http.TimeFormat), 503, "transcription_unavailable", "60"},
		{504, "private", "2", 504, "transcription_timeout", ""},
		{500, "private", "", 502, "transcription_provider_error", ""},
	} {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Type", "application/json")
			if tc.retry != "" {
				w.Header().Set("Retry-After", tc.retry)
			}
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.data)
		}))
		cfg := testSpeechConfig()
		cfg.EndpointURL, cfg.UnixSocket, cfg.SocketGroup = upstream.URL, "", ""
		s := speechTestServer(t, cfg)
		outcome := tc.code
		if tc.want == 200 {
			outcome = "ok"
		}
		rr := loggedSpeechRequest(t, s, "audio/ogg", "OggSprivate", outcome, tc.status)
		upstream.Close()
		want := map[string]string{"code": tc.code}
		if tc.want == 200 {
			want = map[string]string{"text": ""}
		}
		var got map[string]string
		if rr.Code != tc.want || rr.Header().Get("Retry-After") != tc.delay || json.Unmarshal(rr.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("upstream %d, want %d/%s retry %s, got %d/%s", tc.status, tc.want, tc.code, tc.delay, rr.Code, rr.Body.String()[:min(65, rr.Body.Len())])
		}
	}
}

func TestTranscriptionCredential(t *testing.T) {
	if !protectedSpeechToken(0440, 0, true) || protectedSpeechToken(0440, 0, false) || protectedSpeechToken(0444, 0, true) {
		t.Error("systemd credential ACL mask and direct-file permissions")
	}
	cfg := testSpeechConfig()
	cfg.BearerTokenFile = writeTestToken(t)
	if token, err := speechToken(*cfg); err != nil || token != "synthetic-token" {
		t.Fatal("valid token refused")
	}
	for _, bad := range []string{"", "x y", "x\r\n", "x\ny", "x\n\n", "non-ascii-ä", "x:y", strings.Repeat("x", 8193)} {
		if err := os.WriteFile(cfg.BearerTokenFile, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := newTranscriber(config.Front{SpeechToText: cfg}); err != errSpeechCredential {
			t.Error("bad credential accepted")
		}
	}
	cfg.BearerTokenFile = writeTestToken(t)
	if err := os.Chmod(cfg.BearerTokenFile, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := speechToken(*cfg); err == nil {
		t.Error("world-readable credential")
	}
	source := writeTestToken(t)
	if err := os.Symlink(source, source+".link"); err != nil {
		t.Fatal(err)
	}
	cfg.BearerTokenFile = source + ".link"
	if _, err := speechToken(*cfg); err == nil {
		t.Error("symlink credential")
	}
}

func TestTranscriptionRemoteTransport(t *testing.T) {
	for _, ip := range []string{"::", "127.0.0.1", "::1", "10.0.0.1", "192.168.10.2", "100.64.1.1", "0.1.2.3", "169.254.169.254", "168.63.129.16", "192.0.2.2", "198.18.1.2", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::1", "2001::1", "2001:db8::1", "2002::1", "3fff::1", "fc00::1", "fe80::1", "ff02::1"} {
		if config.PublicSpeechAddress(netip.MustParseAddr(ip)) {
			t.Errorf("special address accepted %s", ip)
		}
	}
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		if r.Host != "example.com" || r.TLS.ServerName != "example.com" || r.Header.Get("Cookie") != "" {
			t.Error("remote TLS authority or cookies")
		}
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "https://example.com/forbidden", 302)
			return
		}
		if r.URL.Path != "/custom" {
			t.Error("redirect followed")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Set-Cookie", "foo=bar")
		_, _ = io.WriteString(w, `{"text":"ok"}`)
	}))
	defer srv.Close()
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	lookups, dials := 0, 0
	addresses := []netip.Addr{netip.MustParseAddr("1.1.1.1")}
	client := speechHTTPClient(speechDialer{remote: true,
		lookup: func(ctx context.Context, network, name string) ([]netip.Addr, error) {
			if name != "example.com" && name != "wrong.example.org" {
				t.Error("wrong name")
			}
			lookups++
			return addresses, nil
		},
		dial: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dials++
			if addr != "1.1.1.1:443" {
				t.Error("did not pin address")
			}
			return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
		}})
	transport := client.Transport.(*http.Transport)
	if transport.TLSClientConfig == nil || transport.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatal("speech transport must explicitly require TLS 1.2 or newer")
	}
	transport.TLSClientConfig.RootCAs = pool
	p := openAITranscriber{client: client, endpoint: "https://example.com/custom"}
	clip := AudioClip{"audio/ogg", []byte("OggS")}
	if got, err := p.Transcribe(t.Context(), clip); err != nil || got.Text != "ok" {
		t.Fatalf("HTTPS: %v", err)
	}
	addresses = append(addresses, netip.MustParseAddr("::ffff:127.0.0.1"))
	if _, err := p.Transcribe(t.Context(), clip); err == nil || dials != 1 || lookups != 2 {
		t.Error("mixed DNS result allowed")
	}
	addresses = addresses[:1]
	p.endpoint = "https://example.com/redirect"
	if _, err := p.Transcribe(t.Context(), clip); err == nil || dials != 2 {
		t.Error("redirect accepted")
	}
	p.endpoint = "https://wrong.example.org/custom"
	if _, err := p.Transcribe(t.Context(), clip); err == nil {
		t.Error("invalid certificate accepted")
	}
}
