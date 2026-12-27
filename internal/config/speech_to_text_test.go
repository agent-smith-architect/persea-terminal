package config

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestLoadSpeechToText(t *testing.T) {
	const base = `{"realms":[{"name":"r","socket":"/run/b.sock","broker_uid":0}],"alias_store_path":"/tmp/aliases.json",`
	data, err := os.ReadFile("testdata/speech_to_text.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases map[string][]json.RawMessage
	if err = json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for label, tests := range cases {
		for _, raw := range tests {
			cfg := map[string]any{"enabled": true, "provider": "openai"}
			if err = json.Unmarshal(raw, &cfg); err != nil {
				t.Fatal(err)
			}
			encoded, _ := json.Marshal(cfg)
			_, err := LoadFront(write(t, base+`"speech_to_text":`+string(encoded)+"}"))
			if (err == nil) != (label == "valid") {
				t.Errorf("%s %s: %v", label, raw, err)
			}
		}
	}
	const block = `{"enabled":true,"provider":"openai","unix_socket":"/run/a"`
	front, err := LoadFront(write(t, base+`"speech_to_text":`+block+`,"bearer_token_credential":"speech_to_text_token"}}`))
	if err != nil {
		t.Fatal(err)
	}
	stt := front.SpeechToText
	if stt == nil || stt.MaxBytes != 8388608 || stt.MaxDurationSeconds != 300 || stt.Path != "/v1/audio/transcriptions" ||
		stt.Language != "" || stt.Prompt != "" || stt.BearerTokenCredential != SpeechTokenCredential {
		t.Fatal("invalid default gateway configuration")
	}
	for _, bad := range []string{
		`"speech_to_text":null`, `"Speech_to_text":` + block + "}", `"speech_to_text":` + block + `,"enabled":true}`,
		`"speech_to_text":` + strings.Replace(block, "/run/a", "/run/b.sock", 1) + "}",
		`"speech_to_text":` + block + `,"bearer_token_credential":"other"}`,
		`"speech_to_text":` + block + `,"bearer_token_credential":"speech_to_text_token","bearer_token_file":"/run/token"}`,
		`"speech_to_text":` + block + `,"prompt":"` + strings.Repeat("ü", 2049) + `"}`,
	} {
		if _, err := LoadFront(write(t, base+bad+"}")); err == nil {
			t.Error("accepted invalid speech config")
		}
	}
}
