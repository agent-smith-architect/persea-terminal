// Lightweight incremental scanner for terminal input-affecting modes not
// exposed by tmux's display-message format flags (DECSET 2004 bracketed paste,
// DECSET 1004 focus reporting, and unsupported keyboard-encoding extensions).
//
// Owned exclusively by retentionPaneRuntime on managerLoop so its state is
// always synchronized with the exact committed journal cursor, with zero locks
// and zero heap allocations.
package broker

type decModeSnapshot struct {
	bracketedPaste       bool
	sendFocus            bool
	unsupportedInputMode bool
}

type decScannerState uint8

const (
	decStateGround decScannerState = iota
	decStateEsc
	decStateCSIStart
	decStateCSIDecPriv
	decStateCSIExt
	decStateCSIInterBang
	decStateCSIUnknown
)

type decModeTracker struct {
	state                decScannerState
	param                int
	hasParam             bool
	firstParam           int
	paramIndex           int
	bracketedPaste       bool
	sendFocus            bool
	unsupportedInputMode bool
}

func (t *decModeTracker) snapshot() decModeSnapshot {
	return decModeSnapshot{
		bracketedPaste:       t.bracketedPaste,
		sendFocus:            t.sendFocus,
		unsupportedInputMode: t.unsupportedInputMode,
	}
}

func (t *decModeTracker) resetModes() {
	t.bracketedPaste = false
	t.sendFocus = false
	t.unsupportedInputMode = false
}

func (t *decModeTracker) feed(data []byte) {
	for _, b := range data {
		// CAN / SUB abort any in-progress escape sequence.
		if b == 0x18 || b == 0x1a {
			t.state = decStateGround
			continue
		}
		// ESC always starts a fresh escape sequence.
		if b == 0x1b {
			t.state = decStateEsc
			continue
		}
		switch t.state {
		case decStateGround:
			// Nothing to do in ground state.
		case decStateEsc:
			switch b {
			case '[':
				t.state = decStateCSIStart
				t.param = 0
				t.hasParam = false
				t.firstParam = -1
				t.paramIndex = 0
			case 'c':
				// RIS (Full Reset) clears all terminal modes.
				t.resetModes()
				t.state = decStateGround
			default:
				t.state = decStateGround
			}
		case decStateCSIStart:
			switch {
			case b == '?':
				t.state = decStateCSIDecPriv
				t.param = 0
				t.hasParam = false
			case b == '>' || b == '=' || b == '<':
				t.state = decStateCSIExt
				t.param = 0
				t.hasParam = false
				t.firstParam = int(b) // remember prefix byte ('>', '=', '<')
				t.paramIndex = 0
			case b == '!':
				t.state = decStateCSIInterBang
			case b >= 0x40 && b <= 0x7e:
				t.state = decStateGround
			default:
				t.state = decStateCSIUnknown
			}
		case decStateCSIInterBang:
			if b == 'p' {
				// DECSTR (Soft Terminal Reset) clears DEC private & keyboard modes.
				t.resetModes()
			}
			if b >= 0x40 && b <= 0x7e {
				t.state = decStateGround
			} else if b < 0x20 || b > 0x2f {
				t.state = decStateGround
			}
		case decStateCSIDecPriv:
			switch {
			case b >= '0' && b <= '9':
				if t.param < 100000 {
					t.param = t.param*10 + int(b-'0')
				}
				t.hasParam = true
			case b == ';':
				// Compound DECSET/DECRST like \x1b[?1004;2004h — wait for final 'h'/'l'?
				// Track up to 2 params inline without allocation by applying only if we
				// buffer them; store in firstParam when paramIndex==0.
				if t.paramIndex == 0 && t.hasParam {
					t.firstParam = t.param
				}
				t.paramIndex++
				t.param = 0
				t.hasParam = false
			case b == 'h' || b == 'l':
				enable := b == 'h'
				if t.paramIndex == 0 {
					if t.hasParam {
						t.applyDecPrivateMode(t.param, enable)
					}
				} else if t.paramIndex == 1 {
					if t.firstParam >= 0 {
						t.applyDecPrivateMode(t.firstParam, enable)
					}
					if t.hasParam {
						t.applyDecPrivateMode(t.param, enable)
					}
				} else {
					// Rare 3+ compound private-mode sequence: mark conservatively
					// if any tracked mode could have been inside it.
					t.unsupportedInputMode = true
				}
				t.state = decStateGround
			case b >= 0x40 && b <= 0x7e:
				t.state = decStateGround
			default:
				t.state = decStateCSIUnknown
			}
		case decStateCSIExt:
			switch {
			case b >= '0' && b <= '9':
				if t.param < 100000 {
					t.param = t.param*10 + int(b-'0')
				}
				t.hasParam = true
			case b == ';':
				t.paramIndex++
				t.param = 0
				t.hasParam = false
			case b == 'u':
				// Kitty keyboard protocol push/set/pop: conservatively decline
				// checkpointing so cold open uses exact raw replay.
				if t.firstParam == '>' || t.firstParam == '=' {
					t.unsupportedInputMode = true
				}
				t.state = decStateGround
			case b == 'm':
				// xterm modifyOtherKeys (CSI > 4 ; N m): if enabled (N > 0),
				// decline checkpointing to preserve exact key encoding.
				if t.firstParam == '>' && t.paramIndex >= 1 && t.hasParam && t.param > 0 {
					t.unsupportedInputMode = true
				}
				t.state = decStateGround
			case b >= 0x40 && b <= 0x7e:
				t.state = decStateGround
			default:
				t.state = decStateCSIUnknown
			}
		case decStateCSIUnknown:
			if b >= 0x40 && b <= 0x7e {
				t.state = decStateGround
			}
		}
	}
}

func (t *decModeTracker) applyDecPrivateMode(mode int, enable bool) {
	switch mode {
	case 2004:
		t.bracketedPaste = enable
	case 1004:
		t.sendFocus = enable
	}
}
