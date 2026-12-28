package frontdoor

import (
	"encoding/json"
	"regexp"
	"strings"
)

// The operator's own names for agent programs, shared between devices.
//
// These are data. The front door stores and returns them and never runs one,
// and a session-creation request has no field for a command. The browser applies
// the same rules (ui/src/agent_catalog.ts) again before it types the word into a
// terminal the operator controls, or places it in Composer for review.
// testdata/agent_command_law.json holds the cases that both sides must decide
// alike.

const agentCommandMaxBytes = 64
const agentForkCommandMaxTokens = 4

// AgentLaunchCommands holds one command word per provider: a shell alias, a
// program name or a path. The word is sent with Enter, so it has no arguments.
type AgentLaunchCommands struct {
	Antigravity string `json:"antigravity,omitempty"`
	Claude      string `json:"claude,omitempty"`
	Codex       string `json:"codex,omitempty"`
	Cursor      string `json:"cursor,omitempty"`
	GrokBuild   string `json:"grok_build,omitempty"`
	OpenCode    string `json:"opencode,omitempty"`
}

// AgentForkCommands holds the start of a fork command. It may carry options,
// because a fork command is only ever placed in Composer.
type AgentForkCommands struct {
	Claude string `json:"claude,omitempty"`
	Codex  string `json:"codex,omitempty"`
}

type AgentCommands struct {
	Launch AgentLaunchCommands `json:"launch"`
	Fork   AgentForkCommands   `json:"fork"`
}

var agentLaunchCommandRE = regexp.MustCompile(`^(?:[A-Za-z0-9][A-Za-z0-9_./-]*|/[A-Za-z0-9_./-]+)$`)
var agentForkTokenRE = regexp.MustCompile(`^[A-Za-z0-9._/@:+=-]+$`)

// agentForkOptions lists the options that a fork command may give each provider.
// The same letter can mean different things: -p selects a profile in Codex and
// prints without a session in Claude Code.
type agentForkOptions struct{ value, flag map[string]bool }

var claudeForkOptions = agentForkOptions{
	value: map[string]bool{"--model": true, "-m": true, "--effort": true, "--agent": true},
	flag:  map[string]bool{"--verbose": true, "-v": true},
}
var codexForkOptions = agentForkOptions{
	value: map[string]bool{"--model": true, "-m": true, "--profile": true, "-p": true, "--config": true, "-c": true},
}

func validAgentLaunchCommand(v string) bool {
	return v == "" || (len(v) <= agentCommandMaxBytes && agentLaunchCommandRE.MatchString(v))
}

// valid reports whether v is one program word followed by options from o.
func (o agentForkOptions) valid(v string) bool {
	if v == "" {
		return true
	}
	if len(v) > agentCommandMaxBytes || strings.HasPrefix(v, "-") {
		return false
	}
	tokens := strings.Split(v, " ")
	if len(tokens) > agentForkCommandMaxTokens {
		return false
	}
	for _, token := range tokens {
		if !agentForkTokenRE.MatchString(token) {
			return false
		}
	}
	for i := 1; i < len(tokens); i++ {
		if !strings.HasPrefix(tokens[i], "-") {
			return false
		}
		name, value, joined := strings.Cut(tokens[i], "=")
		name = strings.ToLower(name)
		switch {
		case joined:
			if !o.value[name] || value == "" {
				return false
			}
		case o.flag[name]:
		case o.value[name] && i+1 < len(tokens) && !strings.HasPrefix(tokens[i+1], "-"):
			i++
		default:
			return false
		}
	}
	return true
}

func validAgentCommands(c *AgentCommands) bool {
	if c == nil {
		return true
	}
	for _, v := range []string{c.Launch.Antigravity, c.Launch.Claude, c.Launch.Codex, c.Launch.Cursor, c.Launch.GrokBuild, c.Launch.OpenCode} {
		if !validAgentLaunchCommand(v) {
			return false
		}
	}
	return claudeForkOptions.valid(c.Fork.Claude) && codexForkOptions.valid(c.Fork.Codex)
}

// parseAgentCommandsRaw reads the request form. Both groups must be stated, and
// null is refused everywhere. For a group it would erase the difference between
// "never saved" and "saved with no entries"; for one command it would clear what
// the request may not have meant to clear.
func parseAgentCommandsRaw(raw json.RawMessage) (*AgentCommands, bool) {
	var wire struct {
		Launch *AgentLaunchCommands `json:"launch"`
		Fork   *AgentForkCommands   `json:"fork"`
	}
	if err := decodeStrict(raw, &wire); err != nil || wire.Launch == nil || wire.Fork == nil {
		return nil, false
	}
	var entries map[string]map[string]*string
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil, false
	}
	for _, group := range entries {
		for _, command := range group {
			if command == nil {
				return nil, false
			}
		}
	}
	return &AgentCommands{Launch: *wire.Launch, Fork: *wire.Fork}, true
}

func copyAgentCommands(c *AgentCommands) *AgentCommands {
	if c == nil {
		return nil
	}
	v := *c
	return &v
}
