package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const SpeechTokenCredential = "speech_to_text_token"

type SpeechToText struct {
	Enabled               bool   `json:"enabled"`
	Provider              string `json:"provider"`
	UnixSocket            string `json:"unix_socket,omitempty"`
	SocketGroup           string `json:"socket_group,omitempty"`
	EndpointURL           string `json:"endpoint_url,omitempty"`
	Path                  string `json:"path,omitempty"`
	AllowRemote           bool   `json:"allow_remote,omitempty"`
	BearerTokenFile       string `json:"bearer_token_file,omitempty"`
	BearerTokenCredential string `json:"bearer_token_credential,omitempty"`
	Model                 string `json:"model,omitempty"`
	Language              string `json:"language,omitempty"`
	Prompt                string `json:"prompt,omitempty"`
	MaxBytes              int    `json:"max_bytes"`
	MaxDurationSeconds    int    `json:"max_duration_seconds"`
}

var errSpeechConfig = errors.New("invalid speech_to_text configuration")

// A pointer field alone would silently accept null and case-folded names.
func (f *Front) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	for k, v := range raw {
		if strings.EqualFold(k, "speech_to_text") && (k != "speech_to_text" || bytes.Equal(v, []byte("null"))) {
			return errSpeechConfig
		}
		// As 0, a null would have the front door delete what is stored.
		if strings.EqualFold(k, "composer_retention_days") && (k != "composer_retention_days" || bytes.Equal(v, []byte("null"))) {
			return fmt.Errorf("composer_retention_days must be between 0 and %d", MaxComposerRetentionDays)
		}
	}
	type plain Front
	return strictObject(data, (*plain)(f))
}

func (s *SpeechToText) UnmarshalJSON(data []byte) error {
	var fields map[string]json.RawMessage
	if !utf8.Valid(data) || strictObject(data, &fields) != nil {
		return errSpeechConfig
	}
	v := SpeechToText{Path: "/v1/audio/transcriptions", MaxBytes: 8 << 20, MaxDurationSeconds: 300}
	targets := map[string]any{
		"enabled": &v.Enabled, "provider": &v.Provider, "unix_socket": &v.UnixSocket,
		"socket_group": &v.SocketGroup, "endpoint_url": &v.EndpointURL, "path": &v.Path,
		"allow_remote": &v.AllowRemote, "bearer_token_file": &v.BearerTokenFile,
		"bearer_token_credential": &v.BearerTokenCredential, "model": &v.Model,
		"language": &v.Language, "prompt": &v.Prompt, "max_bytes": &v.MaxBytes,
		"max_duration_seconds": &v.MaxDurationSeconds,
	}
	for key, raw := range fields {
		dst := targets[key]
		if dst == nil || bytes.Equal(raw, []byte("null")) || json.Unmarshal(raw, dst) != nil {
			return errSpeechConfig
		}
		if str, ok := dst.(*string); ok && *str == "" {
			return errSpeechConfig
		}
		if key == "allow_remote" && !v.AllowRemote {
			return errSpeechConfig
		}
	}
	*s = v
	return nil
}

var (
	speechPath      = regexp.MustCompile(`^/[a-zA-Z0-9_./~-]+$`)
	speechGroup     = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	speechModel     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$`)
	speechLanguage  = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	speechOrigin    = regexp.MustCompile(`^(https?)://(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(:([1-9][0-9]{0,4}))?$`)
	speechHostLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
)

func cleanSpeechPath(p string, limit int) bool {
	return len(p) <= limit && speechPath.MatchString(p) && path.Clean(p) == p
}

// Validate also protects callers constructing a front door without LoadFront.
func (s SpeechToText) Validate(front Front) error {
	if !s.Enabled || s.Provider != "openai" || (s.UnixSocket == "") == (s.EndpointURL == "") ||
		!cleanSpeechPath(s.Path, 1024) || s.MaxBytes < 1 || s.MaxBytes > 25<<20 || s.MaxDurationSeconds < 1 || s.MaxDurationSeconds > 1200 {
		return errSpeechConfig
	}
	if s.BearerTokenFile != "" && (!cleanSpeechPath(s.BearerTokenFile, 4095) || s.BearerTokenCredential != "") ||
		s.BearerTokenCredential != "" && s.BearerTokenCredential != SpeechTokenCredential ||
		s.Model != "" && !speechModel.MatchString(s.Model) ||
		s.Language != "" && (len(s.Language) > 35 || !speechLanguage.MatchString(s.Language)) ||
		len(s.Prompt) > 4096 || !utf8.ValidString(s.Prompt) || strings.TrimSpace(s.Prompt) != s.Prompt ||
		strings.ContainsRune(s.Prompt, utf8.RuneError) || strings.IndexFunc(s.Prompt, unicode.IsControl) >= 0 {
		return errSpeechConfig
	}
	if s.UnixSocket != "" {
		if !cleanSpeechPath(s.UnixSocket, 107) || s.AllowRemote ||
			s.SocketGroup != "" && (!speechGroup.MatchString(s.SocketGroup) || s.SocketGroup == "root") ||
			s.UnixSocket == front.Ingress.SocketPath || s.UnixSocket == ProductionSocketPath || s.UnixSocket == DefaultAgentSocketPath ||
			front.AgentAPI != nil && s.UnixSocket == front.AgentAPI.SocketPath {
			return errSpeechConfig
		}
		for _, realm := range front.Realms {
			if s.UnixSocket == realm.Socket {
				return errSpeechConfig
			}
		}
		return nil
	}
	if s.SocketGroup != "" || !s.validOrigin() {
		return errSpeechConfig
	}
	return nil
}

func (s SpeechToText) validOrigin() bool {
	parts := speechOrigin.FindStringSubmatch(s.EndpointURL)
	if parts == nil {
		return false
	}
	host, port := strings.ToLower(parts[2]), parts[4]
	if port != "" {
		if n, _ := strconv.Atoi(port); n > 65535 {
			return false
		}
	}
	if host == "127.0.0.1" || host == "[::1]" {
		return !s.AllowRemote && port != ""
	}
	if !s.AllowRemote || parts[1] != "https" || s.BearerTokenFile == "" && s.BearerTokenCredential == "" {
		return false
	}
	if addr, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return !addr.Is4In6() && PublicSpeechAddress(addr)
	}
	labels := strings.Split(host, ".")
	if len(host) > 253 || len(labels) < 2 || strings.HasSuffix(host, ".localhost") {
		return false
	}
	for _, label := range labels {
		if !speechHostLabel.MatchString(label) {
			return false
		}
	}
	return labels[len(labels)-1][0] >= 'a'
}

// Disallow the IANA special-purpose registries including globally routed
// anycast, transition and translation prefixes. Only IPv6 global allocations
// in 2000::/3 are eligible. DNS resolvers may return A records as mapped IPs.
var speechSpecial = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.31.196.0/24"), netip.MustParsePrefix("192.52.193.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("192.175.48.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"), netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2620:4f:8000::/48"),
	netip.MustParsePrefix("3fff::/20"),
	// Azure platform virtual address.
	netip.MustParsePrefix("168.63.129.16/32"),
}

func PublicSpeechAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	if ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Is6() && ip.As16()[0]>>5 != 1 {
		return false
	}
	for _, blocked := range speechSpecial {
		if blocked.Contains(ip) {
			return false
		}
	}
	return true
}
