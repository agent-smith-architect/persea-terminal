package broker

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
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
	egressMixedDrain := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errors.Join(errUnifiedWriterClosed, errors.New("egress drain deadline exceeded")))
	egressWrappedOp := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, &net.OpError{Op: "write", Net: "unix", Err: net.ErrClosed})
	egressUnexpected := fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errors.New("unexpected write failure"))
	cleanupErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeCleanup, errors.New("tmux kill-session failed"))
	releaseErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeRelease, errors.New("release failed"))
	inputErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeInput, errors.New("input close failed"))
	endErr := fmt.Errorf("%w: %w", terminal.ErrFinalizeEnd, errors.New("end frame failed"))

	cases := []struct {
		name       string
		err        error
		reason     proto.SubscriberCloseReason
		wantCause  string
		wantBenign bool
	}{
		{"rotated_writer_closed", egressWriterClosed, rotated, "egress_writer_closed", true},
		{"refit_writer_closed", egressWriterClosed, refit, "egress_writer_closed", true},
		{"rotated_net_closed", egressNetClosed, rotated, "egress_writer_closed", true},
		{"rotated_wrapped_net_op_closed", egressWrappedOp, rotated, "egress_writer_closed", true},
		{"rotated_mixed_writer_closed_and_drain_deadline_not_downgraded", egressMixedDrain, rotated, "egress_failed", false},
		{"rotated_unexpected_egress", egressUnexpected, rotated, "egress_failed", false},
		{"lagged_writer_closed_not_downgraded", egressWriterClosed, lagged, "egress_failed", false},
		{"no_reason_writer_closed_not_downgraded", egressWriterClosed, "", "egress_failed", false},
		{"rotated_with_cleanup_failure_not_downgraded", errors.Join(egressWriterClosed, cleanupErr), rotated, "cleanup_failed", false},
		{"rotated_with_release_failure_not_downgraded", errors.Join(egressWriterClosed, releaseErr), rotated, "release_failed", false},
		{"rotated_with_input_failure_not_downgraded", errors.Join(egressWriterClosed, inputErr), rotated, "input_failed", false},
		{"rotated_with_end_failure_not_downgraded", errors.Join(egressWriterClosed, endErr), rotated, "end_failed", false},
		{"deadline_exceeded", context.DeadlineExceeded, rotated, "timeout", false},
		{"canceled", context.Canceled, rotated, "canceled", false},
		{"unknown", errors.New("other"), "", "unknown", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cause, benign := classifyFinalizeError(tc.err, tc.reason)
			if cause != tc.wantCause || benign != tc.wantBenign {
				t.Fatalf("classifyFinalizeError(%v, %q) = (%q, %v), want (%q, %v)", tc.err, tc.reason, cause, benign, tc.wantCause, tc.wantBenign)
			}
		})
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
	writer := &unifiedAttachmentFrameWriter{terminatedReason: proto.SubscriberClosedGenerationRotated}

	logAttachmentFinalize(fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errUnifiedWriterClosed), writer, auth, 7)
	logAttachmentFinalize(errors.Join(
		fmt.Errorf("%w: %w", terminal.ErrFinalizeEgress, errUnifiedWriterClosed),
		fmt.Errorf("%w: %w", terminal.ErrFinalizeCleanup, errors.New("cleanup boom")),
	), writer, auth, 8)

	if len(lines) != 2 {
		t.Fatalf("logged %d lines, want 2: %v", len(lines), lines)
	}
	if !strings.Contains(lines[0], `event=attachment_finalize_closed`) || !strings.Contains(lines[0], `cause="egress_writer_closed"`) || !strings.Contains(lines[0], `reason="generation_rotated"`) {
		t.Fatalf("unexpected benign log line: %q", lines[0])
	}
	if !strings.Contains(lines[1], `event=attachment_failure`) || !strings.Contains(lines[1], `code="finalize_failed"`) || !strings.Contains(lines[1], `cause="cleanup_failed"`) || !strings.Contains(lines[1], `reason="generation_rotated"`) {
		t.Fatalf("unexpected cleanup failure log line: %q", lines[1])
	}
}
