package broker

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

// expectCommandRE allows safe Unix command names without tmux format or shell
// metacharacters (no #, ,, {, }, quotes, $, ;, or \). The live pane command is
// compared purely inside tmux's `if-shell -F` C evaluator and never reaches a
// shell.
var expectCommandRE = regexp.MustCompile(`^[A-Za-z0-9._+@:/ -]{1,128}$`)

type sessionPaneFact struct {
	command     string
	path        string
	rawPath     string
	pathLossy   bool
	paneID      string
	panePID     int
	agentMarker string
	title       string
	titleLossy  bool
}

// sanitizePaneFact strips control/format characters, normalizes invalid UTF-8,
// and bounds a tmux-reported pane fact (command name or working directory) so
// inventory frames and API responses never carry raw control sequences.
func sanitizePaneFact(value string, maxRunes int) string {
	if value == "" || maxRunes <= 0 {
		return ""
	}
	if !utf8.ValidString(value) {
		value = strings.ToValidUTF8(value, "")
	}
	var b strings.Builder
	count := 0
	for _, r := range value {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			continue
		}
		if count >= maxRunes {
			break
		}
		b.WriteRune(r)
		count++
	}
	return strings.TrimSpace(b.String())
}

func validExpectCommand(value string) bool {
	if value == "" {
		return true
	}
	return strings.TrimSpace(value) == value && expectCommandRE.MatchString(value)
}

func validBootIDForTmuxBlock(bootID string) bool {
	if bootID == "" || len(bootID) > 128 {
		return false
	}
	for _, r := range bootID {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') || r == '-') {
			return false
		}
	}
	return true
}

func joinTmuxAnd(clauses []string) string {
	if len(clauses) == 0 {
		return "1"
	}
	expr := clauses[0]
	for _, clause := range clauses[1:] {
		expr = fmt.Sprintf("#{&&:%s,%s}", expr, clause)
	}
	return expr
}

type agentInputOutcome struct {
	code        string
	paneID      string
	paneCommand string
	alternate   bool
}

var agentInputCommandRunner = runAgentInputExec

func runAgentInputExec(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Stdin = strings.NewReader(stdin)
	var out, stderr limitedBuffer
	out.max = 64 * 1024
	stderr.max = 64 * 1024
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return false, "", "", err
	}
	err := cmd.Wait()
	return true, out.String(), stderr.String(), err
}

func tmuxDoubleQuote(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 8)
	b.WriteByte('"')
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\', '"', '$':
			b.WriteByte('\\')
		}
		b.WriteByte(s[i])
	}
	b.WriteByte('"')
	return b.String()
}

// guardedAgentInputScript builds the `tmux source-file -` script and argv for
// guarded raw-hex input delivery.
//
// Security properties:
//  1. Input bytes travel strictly over the private stdin pipe (`source-file -`),
//     never in `/proc/<pid>/cmdline`.
//  2. Outer `if-shell -t =<session_id>:` verifies host boot_id, tmux server
//     PID/start time, UID, and session creation time on the exact user session
//     (never a linked `persea-attach-*` shadow session).
//  3. Synchronous C-level `if-shell -F -t =<session_id>:` re-verifies that the
//     exact session_id/session_created still own `paneID` as their active
//     window/pane right before sending (closing any race if a pane moved while
//     the outer shell job ran).
//  4. Synchronous C-level `if-shell -F -t %pane` rejects synchronize-panes,
//     copy/tree modes (`pane_in_mode`), dead panes (`pane_dead`), and disabled
//     input (`pane_input_off`), plus optional `expect_command` and
//     `expect_normal_screen`, immediately before hex key delivery.
func guardedAgentInputScript(
	s config.TmuxServer,
	want proto.Authority,
	paneID string,
	input []byte,
	expectCommand string,
	expectNormalScreen bool,
	okSentinel, failSentinel, staleSentinel string,
) ([]string, string, error) {
	return guardedAgentInputScriptPinned(s, want, paneID, false, input, expectCommand, expectNormalScreen, okSentinel, failSentinel, staleSentinel)
}

func guardedAgentInputScriptPinned(
	s config.TmuxServer,
	want proto.Authority,
	paneID string,
	pinPane bool,
	input []byte,
	expectCommand string,
	expectNormalScreen bool,
	okSentinel, failSentinel, staleSentinel string,
) ([]string, string, error) {
	if !validSessionID(want.SessionID) || !validPaneID(paneID) || !validBootIDForTmuxBlock(want.BootID) {
		return nil, "", errStaleTarget
	}
	if len(input) == 0 || len(input) > proto.MaxAgentInputBytes {
		return nil, "", fmt.Errorf("invalid agent input length")
	}
	if !validExpectCommand(expectCommand) {
		return nil, "", fmt.Errorf("invalid expect_command")
	}
	var cmds []string
	const chunkBytes = 512
	for offset := 0; offset < len(input); offset += chunkBytes {
		end := min(offset+chunkBytes, len(input))
		var sb strings.Builder
		sb.WriteString("send-keys -H -t ")
		sb.WriteString(paneID)
		for _, b := range input[offset:end] {
			sb.WriteByte(' ')
			var hx [2]byte
			hex.Encode(hx[:], []byte{b})
			sb.Write(hx[:])
		}
		cmds = append(cmds, sb.String())
	}
	okFormat := okSentinel + "\t#{alternate_on}\t#{pane_current_command}"
	cmds = append(cmds, fmt.Sprintf("display-message -p -t %s -F '%s'", paneID, okFormat))

	sessionTarget := "=" + want.SessionID + ":"
	// Target the exact session incarnation (never bare `%pane`, whose
	// `#{session_id}`/`#{session_created}` expand to a newer linked
	// `persea-attach-*` shadow session). At `-t =<SessionID>:`, tmux resolves
	// that session's active window and active pane, so `#{==:#{pane_id},%pane}`
	// atomically verifies session ownership AND active window/pane state.
	incCond := joinTmuxAnd([]string{
		fmt.Sprintf("#{==:#{session_id},%s}", want.SessionID),
		fmt.Sprintf("#{==:#{session_created},%s}", strconv.FormatInt(want.SessionCreated, 10)),
	})
	paneCond := fmt.Sprintf("#{==:#{pane_id},%s}", paneID)
	sessionCond := joinTmuxAnd([]string{incCond, paneCond})

	guardClauses := []string{
		"#{==:#{pane_synchronized},0}",
		"#{==:#{pane_in_mode},0}",
		"#{==:#{pane_dead},0}",
		"#{==:#{pane_input_off},0}",
	}
	if expectCommand != "" {
		guardClauses = append(guardClauses, fmt.Sprintf("#{==:#{pane_current_command},%s}", expectCommand))
	}
	if expectNormalScreen {
		guardClauses = append(guardClauses, "#{==:#{alternate_on},0}")
	}
	guardCond := joinTmuxAnd(guardClauses)
	failFormat := failSentinel + "\t#{alternate_on}\t#{pane_current_command}"

	var script strings.Builder
	script.WriteString("if-shell -t ")
	script.WriteString(sessionTarget)
	script.WriteByte(' ')
	script.WriteString(tmuxDoubleQuote(incarnationCondition(want)))
	script.WriteString(" {\n")
	if pinPane {
		script.WriteString("  if-shell -F -t ")
		script.WriteString(sessionTarget)
		script.WriteString(" '")
		script.WriteString(incCond)
		script.WriteString("' {\n")
		script.WriteString("    if-shell -F -t ")
		script.WriteString(sessionTarget)
		script.WriteString(" '")
		script.WriteString(paneCond)
		script.WriteString("' {\n")
		script.WriteString("      if-shell -F -t ")
		script.WriteString(paneID)
		script.WriteString(" '")
		script.WriteString(guardCond)
		script.WriteString("' {\n")
		for _, cmdLine := range cmds {
			script.WriteString("        ")
			script.WriteString(cmdLine)
			script.WriteByte('\n')
		}
		script.WriteString("      } {\n")
		script.WriteString(fmt.Sprintf("        display-message -p -t %s -F '%s'\n", paneID, failFormat))
		script.WriteString("      }\n")
		script.WriteString("    } {\n")
		script.WriteString(fmt.Sprintf("      display-message -p -t %s -F '%s'\n", sessionTarget, failFormat))
		script.WriteString("    }\n")
		script.WriteString("  } {\n")
		script.WriteString(fmt.Sprintf("    display-message -p '%s'\n", staleSentinel))
		script.WriteString("  }\n")
	} else {
		script.WriteString("  if-shell -F -t ")
		script.WriteString(sessionTarget)
		script.WriteString(" '")
		script.WriteString(sessionCond)
		script.WriteString("' {\n")
		script.WriteString("    if-shell -F -t ")
		script.WriteString(paneID)
		script.WriteString(" '")
		script.WriteString(guardCond)
		script.WriteString("' {\n")
		for _, cmdLine := range cmds {
			script.WriteString("      ")
			script.WriteString(cmdLine)
			script.WriteByte('\n')
		}
		script.WriteString("    } {\n")
		script.WriteString(fmt.Sprintf("      display-message -p -t %s -F '%s'\n", paneID, failFormat))
		script.WriteString("    }\n")
		script.WriteString("  } {\n")
		script.WriteString(fmt.Sprintf("    display-message -p '%s'\n", staleSentinel))
		script.WriteString("  }\n")
	}
	script.WriteString("} {\n")
	script.WriteString(fmt.Sprintf("  display-message -p '%s'\n", staleSentinel))
	script.WriteString("}\n")

	return tmuxArgv(s, "source-file", "-"), script.String(), nil
}

func runGuardedAgentInput(
	s config.TmuxServer,
	want proto.Authority,
	paneID string,
	input []byte,
	expectCommand string,
	expectNormalScreen bool,
) (agentInputOutcome, error) {
	return runGuardedAgentInputPinned(s, want, paneID, false, input, expectCommand, expectNormalScreen)
}

func runGuardedAgentInputPinned(
	s config.TmuxServer,
	want proto.Authority,
	paneID string,
	pinPane bool,
	input []byte,
	expectCommand string,
	expectNormalScreen bool,
) (agentInputOutcome, error) {
	okSentinel, err := invocationSentinel("AGENT_OK")
	if err != nil {
		return agentInputOutcome{}, err
	}
	failSentinel, err := invocationSentinel("AGENT_FAIL")
	if err != nil {
		return agentInputOutcome{}, err
	}
	staleSentinel, err := invocationSentinel("AGENT_STALE")
	if err != nil {
		return agentInputOutcome{}, err
	}
	argv, script, err := guardedAgentInputScriptPinned(s, want, paneID, pinPane, input, expectCommand, expectNormalScreen, okSentinel, failSentinel, staleSentinel)
	if err != nil {
		if errors.Is(err, errStaleTarget) {
			return agentInputOutcome{code: "stale_target"}, nil
		}
		return agentInputOutcome{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	started, stdout, _, runErr := agentInputCommandRunner(ctx, argv, script)
	if !started {
		return agentInputOutcome{}, fmt.Errorf("agent input start failed: %w", runErr)
	}
	line := strings.TrimRight(stdout, "\r\n")
	if line == staleSentinel {
		return agentInputOutcome{code: "stale_target"}, nil
	}
	if strings.HasPrefix(line, okSentinel+"\t") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) == 3 && (parts[1] == "0" || parts[1] == "1") {
			return agentInputOutcome{
				paneID:      paneID,
				paneCommand: sanitizePaneFact(parts[2], 64),
				alternate:   parts[1] == "1",
			}, nil
		}
	}
	if strings.HasPrefix(line, failSentinel+"\t") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) == 3 && (parts[1] == "0" || parts[1] == "1") {
			return agentInputOutcome{
				code:        "precondition_failed",
				paneCommand: sanitizePaneFact(parts[2], 64),
				alternate:   parts[1] == "1",
			}, nil
		}
	}
	// Once tmux source-file - has started, one or more 512-byte input chunks
	// may already have been delivered before a timeout, exit error, or missing
	// sentinel. Never report a definitive refusal without an explicit rejection
	// sentinel from tmux.
	return agentInputOutcome{code: "delivery_unknown"}, nil
}

func (s *Server) agentInput(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, paneCommand string, alternate bool) {
		_ = writer.control(proto.Control{
			Type:        "agent_input_refused",
			Code:        code,
			PaneCommand: paneCommand,
			Alternate:   alternate,
		})
	}
	if ctrl.Authority == nil || len(ctrl.InputBytes) == 0 || len(ctrl.InputBytes) > proto.MaxAgentInputBytes || !validExpectCommand(ctrl.ExpectCommand) || (ctrl.ExpectedPaneID != "" && !validPaneID(ctrl.ExpectedPaneID)) {
		refuse("bad_request", "", false)
		return
	}
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		refuse("stale_target", "", false)
		return
	}
	d, err := revalidate(s.config.Realm, server, *ctrl.Authority)
	if err != nil {
		refuse("stale_target", "", false)
		return
	}
	targetPane := d.PaneID
	pinPane := false
	if ctrl.ExpectedPaneID != "" {
		targetPane = ctrl.ExpectedPaneID
		pinPane = true
	}
	outcome, err := runGuardedAgentInputPinned(server, *ctrl.Authority, targetPane, pinPane, ctrl.InputBytes, ctrl.ExpectCommand, ctrl.ExpectNormalScreen)
	if err != nil {
		brokerLogf("component=broker event=agent_input_failed realm=%q server=%q session=%q", s.config.Realm, server.Label, ctrl.Authority.SessionID)
		refuse("input_failed", "", false)
		return
	}
	if outcome.code != "" {
		if outcome.code == "delivery_unknown" {
			brokerLogf("component=broker event=agent_input_delivery_unknown realm=%q server=%q session=%q", s.config.Realm, server.Label, ctrl.Authority.SessionID)
		}
		refuse(outcome.code, outcome.paneCommand, outcome.alternate)
		return
	}
	_ = writer.control(proto.Control{
		Type:        "agent_input_ok",
		Bytes:       len(ctrl.InputBytes),
		Pane:        outcome.paneID,
		PaneCommand: outcome.paneCommand,
		Alternate:   outcome.alternate,
	})
}
