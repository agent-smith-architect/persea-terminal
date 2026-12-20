package proto

import (
	"strings"
	"testing"
)

func TestDecodeAgentMarkerValidation(t *testing.T) {
	t.Parallel()
	valid := []byte(`{"v":1,"kind":"antigravity","id":"00000000-0000-4000-8000-000000000001","role":"primary","state":"working","pane":"%22","pid":1234,"start":987654,"gen":"g1","launch_cwd":"/workspace/example-app","title":"Fix parser","reported_at":1790000000}`)
	m, ok := DecodeAgentMarker(valid)
	if !ok {
		t.Fatalf("expected valid marker to decode")
	}
	if m.Kind != "antigravity" || m.Role != "" || m.Pane != "%22" || m.LaunchCWD != "/workspace/example-app" || m.Title != "Fix parser" {
		t.Fatalf("unexpected decoded marker: %+v", m)
	}

	// Custom future harness slug should be accepted without Go code changes.
	custom := []byte(`{"v":1,"kind":"my-future_agent2","id":"conv-42","role":"subagent","pane":"%3","pid":99,"start":12345}`)
	mc, ok := DecodeAgentMarker(custom)
	if !ok || mc.Kind != "my-future_agent2" || mc.Role != AgentRoleSubagent {
		t.Fatalf("expected custom slug and subagent role to decode: %+v ok=%v", mc, ok)
	}

	// BiDi override runes stripped from title; trailing malformed bytes, invalid UTF-8, oversized whitespace rejected.
	bidiTitle := []byte("{\"v\":1,\"kind\":\"codex\",\"pane\":\"%1\",\"pid\":10,\"start\":10,\"title\":\"safe\u202eevil\"}")
	mb, ok := DecodeAgentMarker(bidiTitle)
	if !ok || strings.ContainsRune(mb.Title, '\u202e') || mb.Title != "safeevil" {
		t.Fatalf("expected BiDi rune stripped: %+v ok=%v", mb, ok)
	}

	badCases := [][]byte{
		[]byte(`{"v":2,"kind":"codex","pane":"%1","pid":10,"start":10}`),
		[]byte(`{"v":1,"kind":"../bad","pane":"%1","pid":10,"start":10}`),
		[]byte(`{"v":1,"kind":"codex","pane":"1","pid":10,"start":10}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":0,"start":10}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10,"transcript":"/etc/shadow"}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10,"launch_cwd":"relative/path"}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10,"id":"has spaces"}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10,"role":"admin"}`),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10} garbage`),
		[]byte(strings.Repeat(" ", MaxAgentMarkerBytes) + `{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10}`),
		[]byte("{\"v\":1,\"kind\":\"codex\",\"pane\":\"%1\",\"pid\":10,\"start\":10,\"title\":\"\xff\"}"),
		[]byte(`{"v":1,"kind":"codex","pane":"%1","pid":10,"start":10,"title":"` + strings.Repeat("a", 600) + `"}`),
	}
	for i, tc := range badCases {
		if _, ok := DecodeAgentMarker(tc); ok {
			t.Fatalf("case %d unexpectedly decoded: %s", i, string(tc))
		}
	}
}

func TestAgentSessionRefRoundTrip(t *testing.T) {
	t.Parallel()
	auth := Authority{
		Realm:          "local",
		Server:         "default",
		UID:            1000,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "boot-example-1",
		ServerPID:      5601,
		ServerStart:    999999,
		SessionID:      "$22",
		SessionCreated: 1700000000,
	}
	encoded, err := EncodeAgentSessionRef(AgentSessionRef{
		Authority: auth,
		Name:      "dev-1",
		AgentKind: "antigravity",
		AgentID:   "00000000-0000-4000-8000-000000000001",
	})
	if err != nil {
		t.Fatalf("encode failed: %v", err)
	}
	if !strings.HasPrefix(encoded, AgentRefPrefix) {
		t.Fatalf("missing prefix: %q", encoded)
	}
	decoded, err := DecodeAgentSessionRef(encoded)
	if err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if decoded.Authority != auth || decoded.Name != "dev-1" || decoded.AgentKind != "antigravity" || decoded.AgentID != "00000000-0000-4000-8000-000000000001" {
		t.Fatalf("roundtrip mismatch: %+v", decoded)
	}
	if _, err := DecodeAgentSessionRef("persea:v2:abc"); err == nil {
		t.Fatal("expected v2 ref to fail")
	}
}
