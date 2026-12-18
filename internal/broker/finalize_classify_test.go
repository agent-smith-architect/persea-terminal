package broker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"syscall"
	"testing"

	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
)

func TestClassifyFinalizeError(t *testing.T) {
	rotated := proto.SubscriberClosedGenerationRotated
	refit := proto.SubscriberClosedGenerationRefit
	lagged := proto.SubscriberClosedLagged

	egressWriterClosed := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errUnifiedWriterClosed)
	egressNetClosed := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, net.ErrClosed)
	egressPeerPipe := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, &net.OpError{Op: "write", Net: "unix", Err: &os.SyscallError{Syscall: "write", Err: syscall.EPIPE}})
	egressPeerReset := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, syscall.ECONNRESET)
	egressMixedDrain := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errors.Join(errUnifiedWriterClosed, errors.New("egress drain deadline exceeded")))
	egressWrappedOp := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, &net.OpError{Op: "write", Net: "unix", Err: net.ErrClosed})
	egressUnexpected := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errors.New("unexpected write failure"))
	cleanupErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeCleanup, errors.New("tmux kill-session failed"))
	releaseErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeRelease, errors.New("release failed"))
	inputErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeInput, errors.New("input close failed"))
	endErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeEnd, errors.New("end frame failed"))
	endClosed := fmt.Errorf("%w: %w", terminal.ErrFinalizeEnd, terminal.ErrClosed)
	endSaturated := fmt.Errorf("%w: %w", terminal.ErrFinalizeEnd, terminal.ErrSaturated)

	cases := []struct {
		name             string
		err              error
		reason           proto.SubscriberCloseReason
		peerDisconnected bool
		wantCause        string
		wantBenign       bool
	}{
		{"rotated_writer_closed", egressWriterClosed, rotated, false, "egress_writer_closed", true},
		{"refit_writer_closed", egressWriterClosed, refit, false, "egress_writer_closed", true},
		{"rotated_net_closed", egressNetClosed, rotated, false, "egress_writer_closed", true},
		{"rotated_wrapped_net_op_closed", egressWrappedOp, rotated, false, "egress_writer_closed", true},
		{"rotated_egress_closed_and_end_closed", errors.Join(endClosed, egressWriterClosed), rotated, false, "egress_writer_closed", true},
		{"refit_egress_closed_and_end_closed", errors.Join(endClosed, egressNetClosed), refit, false, "egress_writer_closed", true},
		{"peer_disconnected_writer_closed_and_end_closed", errors.Join(endClosed, egressWriterClosed), "", true, "peer_closed", true},
		{"peer_disconnected_pipe_and_end_closed", errors.Join(endClosed, egressPeerPipe), "", true, "peer_closed", true},
		{"peer_broken_pipe_without_read_eof_yet", errors.Join(endClosed, egressPeerPipe), "", false, "peer_closed", true},
		{"peer_broken_reset_only", egressPeerReset, "", false, "peer_closed", true},
		{"rotated_mixed_writer_closed_and_drain_deadline_not_downgraded", egressMixedDrain, rotated, false, "egress_failed", false},
		{"rotated_unexpected_egress", egressUnexpected, rotated, false, "egress_failed", false},
		{"lagged_writer_closed_not_downgraded", egressWriterClosed, lagged, false, "egress_failed", false},
		{"lagged_peer_pipe_not_downgraded", errors.Join(endClosed, egressPeerPipe), lagged, true, "end_failed", false},
		{"no_reason_writer_closed_not_downgraded", egressWriterClosed, "", false, "egress_failed", false},
		{"no_reason_net_closed_without_peer_disconnect_not_downgraded", errors.Join(endClosed, egressNetClosed), "", false, "end_failed", false},
		{"peer_disconnected_end_saturated_not_downgraded", errors.Join(endSaturated, egressPeerPipe), "", true, "end_failed", false},
		{"peer_disconnected_end_closed_without_egress_not_downgraded", endClosed, "", true, "end_failed", false},
		{"rotated_end_closed_without_egress_not_downgraded", endClosed, rotated, false, "end_failed", false},
		{"rotated_with_cleanup_failure_not_downgraded", errors.Join(egressWriterClosed, cleanupErr), rotated, false, "cleanup_failed", false},
		{"rotated_with_release_failure_not_downgraded", errors.Join(egressWriterClosed, releaseErr), rotated, false, "release_failed", false},
		{"rotated_with_input_failure_not_downgraded", errors.Join(egressWriterClosed, inputErr), rotated, false, "input_failed", false},
		{"rotated_with_end_failure_not_downgraded", errors.Join(egressWriterClosed, endErr), rotated, false, "end_failed", false},
		{"flat_mixed_sentinels_not_downgraded", errors.Join(terminal.ErrFinalizeEnd, terminal.ErrFinalizeEgress, syscall.EPIPE), "", true, "end_failed", false},
		{"extra_untagged_error_not_downgraded", errors.Join(endClosed, egressPeerPipe, errors.New("extra")), "", true, "end_failed", false},
		{"deadline_exceeded", context.DeadlineExceeded, rotated, false, "timeout", false},
		{"canceled", context.Canceled, rotated, false, "canceled", false},
		{"unknown", errors.New("other"), "", false, "unknown", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cause, benign := classifyFinalizeError(tc.err, tc.reason, tc.peerDisconnected)
			if cause != tc.wantCause || benign != tc.wantBenign {
				t.Fatalf("classifyFinalizeError(%v, %q, %v) = (%q, %v), want (%q, %v)", tc.err, tc.reason, tc.peerDisconnected, cause, benign, tc.wantCause, tc.wantBenign)
			}
		})
	}
}

func TestIsPeerDisconnectReadError(t *testing.T) {
	if !isPeerDisconnectReadError(io.EOF) {
		t.Fatal("io.EOF should be treated as peer disconnect")
	}
	if !isPeerDisconnectReadError(io.ErrUnexpectedEOF) {
		t.Fatal("io.ErrUnexpectedEOF should be treated as peer disconnect")
	}
	if !isPeerDisconnectReadError(&net.OpError{Op: "read", Net: "unix", Err: &os.SyscallError{Syscall: "read", Err: syscall.ECONNRESET}}) {
		t.Fatal("wrapped ECONNRESET should be treated as peer disconnect")
	}
	if isPeerDisconnectReadError(net.ErrClosed) {
		t.Fatal("local net.ErrClosed must not be treated as peer disconnect")
	}
	if isPeerDisconnectReadError(errors.New("frame too large")) {
		t.Fatal("protocol error must not be treated as peer disconnect")
	}
}

func TestLogAttachmentFinalizeLogsBenignVsFailure(t *testing.T) {
	origLogf := brokerLogf
	defer func() { brokerLogf = origLogf }()

	var lines []string
	brokerLogf = func(format string, args ...any) {
		lines = append(lines, fmt.Sprintf(format, args...))
	}

	auth := &proto.Authority{Realm: "r", Server: "s", SessionID: "$20"}
	rotatedWriter := &unifiedAttachmentFrameWriter{terminatedReason: proto.SubscriberClosedGenerationRotated}
	plainWriter := &unifiedAttachmentFrameWriter{}

	logAttachmentFinalize(fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errUnifiedWriterClosed), rotatedWriter, auth, 7, false)
	logAttachmentFinalize(errors.Join(
		fmt.Errorf("%w: %w", terminal.ErrFinalizeEnd, terminal.ErrClosed),
		fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, syscall.EPIPE),
	), plainWriter, auth, 8, true)
	logAttachmentFinalize(errors.Join(
		fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errUnifiedWriterClosed),
		fmt.Errorf("%w: %w", terminal.ErrFinalizeCleanup, errors.New("cleanup boom")),
	), rotatedWriter, auth, 9, false)

	if len(lines) != 3 {
		t.Fatalf("logged %d lines, want 3: %v", len(lines), lines)
	}
	if !strings.Contains(lines[0], `event=attachment_finalize_closed`) || !strings.Contains(lines[0], `cause="egress_writer_closed"`) || !strings.Contains(lines[0], `reason="generation_rotated"`) {
		t.Fatalf("unexpected benign handoff log line: %q", lines[0])
	}
	if !strings.Contains(lines[1], `event=attachment_finalize_closed`) || !strings.Contains(lines[1], `cause="peer_closed"`) || strings.Contains(lines[1], `reason=`) {
		t.Fatalf("unexpected benign peer_closed log line: %q", lines[1])
	}
	if !strings.Contains(lines[2], `event=attachment_failure`) || !strings.Contains(lines[2], `code="finalize_failed"`) || !strings.Contains(lines[2], `cause="cleanup_failed"`) || !strings.Contains(lines[2], `reason="generation_rotated"`) {
		t.Fatalf("unexpected cleanup failure log line: %q", lines[2])
	}
}
