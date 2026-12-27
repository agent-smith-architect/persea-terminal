package frontdoor

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"persea-terminal/internal/config"
)

var (
	errSpeechCredential  = errors.New("invalid or unavailable speech credential")
	bearerSyntax         = regexp.MustCompile(`^[A-Za-z0-9._~+/-]+=*$`)
	errSpeechDestination = errors.New("invalid speech destination")
)

func protectedSpeechToken(mode os.FileMode, uid uint32, credential bool) bool {
	if !mode.IsRegular() || uid != 0 && uid != uint32(os.Geteuid()) {
		return false
	}
	// systemd may grant the service UID a named read ACL on its root-owned
	// copy. The ACL mask then appears in stat's group bits. The source and
	// direct-file credentials must always be owner-only.
	return mode == 0400 || mode == 0600 || credential && uid == 0 && mode == 0440
}

func speechToken(cfg config.SpeechToText) (string, error) {
	path := cfg.BearerTokenFile
	if cfg.BearerTokenCredential != "" {
		dir := os.Getenv("CREDENTIALS_DIRECTORY")
		if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || cfg.BearerTokenCredential != config.SpeechTokenCredential {
			return "", errSpeechCredential
		}
		path = filepath.Join(dir, cfg.BearerTokenCredential)
	}
	if path == "" {
		return "", nil
	}
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", errSpeechCredential
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", errSpeechCredential
	}
	stat := info.Sys().(*syscall.Stat_t)
	if stat.Nlink != 1 || !protectedSpeechToken(info.Mode(), stat.Uid, cfg.BearerTokenCredential != "") {
		return "", errSpeechCredential
	}
	data, err := io.ReadAll(io.LimitReader(file, 8193))
	if err != nil || len(data) > 8192 {
		return "", errSpeechCredential
	}
	token := strings.TrimSuffix(string(data), "\n")
	if !bearerSyntax.MatchString(token) {
		return "", errSpeechCredential
	}
	return token, nil
}

type speechDialer struct {
	socket string
	remote bool
	lookup func(context.Context, string, string) ([]netip.Addr, error)
	dial   func(context.Context, string, string) (net.Conn, error)
}

func (d speechDialer) connect(ctx context.Context, network, addr string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if d.socket != "" {
		return d.dial(ctx, "unix", d.socket)
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil || network != "tcp" {
		return nil, errSpeechDestination
	}
	if !d.remote {
		if host != "127.0.0.1" && host != "::1" {
			return nil, errSpeechDestination
		}
		return d.dial(ctx, "tcp", addr)
	}
	// Validate the entire answer set first. Dial only those literal addresses,
	// keeping the HTTP authority and TLS verification name on the original URL.
	addresses, err := d.lookup(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	if len(addresses) == 0 {
		return nil, errSpeechDestination
	}
	for _, ip := range addresses {
		if !config.PublicSpeechAddress(ip) {
			return nil, errSpeechDestination
		}
	}
	for _, ip := range addresses {
		var conn net.Conn
		conn, err = d.dial(ctx, "tcp", net.JoinHostPort(ip.Unmap().String(), port))
		if err == nil {
			return conn, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, err
}

func speechHTTPClient(d speechDialer) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			Proxy:                  nil,
			DialContext:            d.connect,
			TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12},
			TLSHandshakeTimeout:    5 * time.Second,
			DisableCompression:     true,
			DisableKeepAlives:      true,
			MaxResponseHeaderBytes: 32 << 10,
			ResponseHeaderTimeout:  transcriptionDeadline,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return errSpeechDestination },
	}
}

func newTranscriber(front config.Front) (Transcriber, error) {
	cfg := *front.SpeechToText
	if err := cfg.Validate(front); err != nil {
		return nil, err
	}
	token, err := speechToken(cfg)
	if err != nil {
		return nil, err
	}
	d := speechDialer{
		socket: cfg.UnixSocket, remote: cfg.AllowRemote,
		lookup: net.DefaultResolver.LookupNetIP, dial: (&net.Dialer{}).DialContext,
	}
	origin := cfg.EndpointURL
	if cfg.UnixSocket != "" {
		origin = "http://localhost"
	}
	switch cfg.Provider {
	case "openai":
		return &openAITranscriber{
			client: speechHTTPClient(d), endpoint: origin + cfg.Path, token: token,
			model: cfg.Model, language: cfg.Language, prompt: cfg.Prompt,
		}, nil
	default:
		return nil, errors.New("unsupported speech provider")
	}
}
