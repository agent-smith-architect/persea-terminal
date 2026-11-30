// Lightweight incremental scanner for terminal input-affecting modes not
// exposed by tmux's display-message format flags:
//   - DECSET/DECRST 2004 (bracketed paste) and 1004 (focus reporting)
//   - xterm modifyOtherKeys (CSI > 4 ; N m / CSI > 4 m / CSI > m)
//   - Kitty keyboard protocol progressive enhancement stacks
//     (CSI > [flags] u, CSI < [count] u, CSI = flags [; mode] u)
//     tracked separately for normal and alternate screens (47/1047/1049)
//   - Fail-closed fallback on genuinely unknown/unsupported input extensions.
//
// Owned exclusively by retentionPaneRuntime on managerLoop so its state is
// always synchronized with the exact committed journal cursor, with zero locks
// and zero heap allocations.
package broker

const (
	kittyStackMax  = 16
	kittyFlagsMask = 0x1f // 5 defined progressive enhancement flags (bits 0..4)
)

type decModeSnapshot struct {
	bracketedPaste       bool
	sendFocus            bool
	modifyOtherKeys      uint8
	normalKittyStack     [kittyStackMax]uint8
	normalKittyLen       uint8
	altKittyStack        [kittyStackMax]uint8
	altKittyLen          uint8
	unsupportedInputMode bool
	geometryChanged      bool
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
	extPrefix            byte
	param                int
	hasParam             bool
	firstParam           int
	hasFirstParam        bool
	paramIndex           int
	bracketedPaste       bool
	sendFocus            bool
	modifyOtherKeys      uint8
	altScreen            bool
	normalKittyStack     [kittyStackMax]uint8
	normalKittyLen       uint8
	altKittyStack        [kittyStackMax]uint8
	altKittyLen          uint8
	unsupportedInputMode bool
	geometryChanged      bool
}

func (t *decModeTracker) noteGeometryChange() {
	t.geometryChanged = true
}

func (t *decModeTracker) snapshot() decModeSnapshot {
	return decModeSnapshot{
		bracketedPaste:       t.bracketedPaste,
		sendFocus:            t.sendFocus,
		modifyOtherKeys:      t.modifyOtherKeys,
		normalKittyStack:     t.normalKittyStack,
		normalKittyLen:       t.normalKittyLen,
		altKittyStack:        t.altKittyStack,
		altKittyLen:          t.altKittyLen,
		unsupportedInputMode: t.unsupportedInputMode,
		geometryChanged:      t.geometryChanged,
	}
}

func (t *decModeTracker) resetModes() {
	t.bracketedPaste = false
	t.sendFocus = false
	t.modifyOtherKeys = 0
	t.altScreen = false
	t.normalKittyLen = 0
	t.altKittyLen = 0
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
				t.extPrefix = 0
				t.param = 0
				t.hasParam = false
				t.firstParam = -1
				t.hasFirstParam = false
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
				t.extPrefix = b
				t.param = 0
				t.hasParam = false
				t.firstParam = 0
				t.hasFirstParam = false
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
				if t.paramIndex == 0 {
					t.firstParam = t.param
					t.hasFirstParam = t.hasParam
				}
				t.paramIndex++
				t.param = 0
				t.hasParam = false
			case b == 'u':
				t.applyKittyKeyboard()
				t.state = decStateGround
			case b == 'm':
				t.applyModifyKeys()
				t.state = decStateGround
			case b == 'n':
				t.applyModifyKeysDisable()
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
	case 47, 1047, 1049:
		// Kitty maintains independent keyboard stacks for normal and alternate
		// screens and switches between them without clearing the inactive stack.
		t.altScreen = enable
	}
}

func (t *decModeTracker) activeKittyStack() (*[kittyStackMax]uint8, *uint8) {
	if t.altScreen {
		return &t.altKittyStack, &t.altKittyLen
	}
	return &t.normalKittyStack, &t.normalKittyLen
}

func (t *decModeTracker) applyKittyKeyboard() {
	stack, n := t.activeKittyStack()
	switch t.extPrefix {
	case '>':
		// CSI > [flags] u — push flags (default 0) onto the active screen's stack.
		if t.paramIndex > 0 {
			t.unsupportedInputMode = true
			return
		}
		flags := 0
		if t.hasParam {
			flags = t.param
		}
		if flags < 0 || flags > kittyFlagsMask || int(*n) >= kittyStackMax {
			t.unsupportedInputMode = true
			return
		}
		stack[*n] = uint8(flags)
		*n++
	case '<':
		// CSI < [count] u — pop count (default 1) entries from the active stack.
		if t.paramIndex > 0 {
			t.unsupportedInputMode = true
			return
		}
		count := 1
		if t.hasParam {
			count = t.param
		}
		if count <= 0 {
			return
		}
		if count >= int(*n) {
			*n = 0
		} else {
			*n -= uint8(count)
		}
	case '=':
		// CSI = flags [; mode] u — update top of active stack (or push if empty).
		if t.paramIndex > 1 {
			t.unsupportedInputMode = true
			return
		}
		flags := 0
		mode := 1
		if t.paramIndex == 0 {
			if t.hasParam {
				flags = t.param
			}
		} else {
			if t.hasFirstParam {
				flags = t.firstParam
			}
			if t.hasParam {
				mode = t.param
			}
		}
		if flags < 0 || flags > kittyFlagsMask {
			t.unsupportedInputMode = true
			return
		}
		switch mode {
		case 1:
			if *n == 0 {
				stack[0] = uint8(flags)
				*n = 1
			} else {
				stack[*n-1] = uint8(flags)
			}
		case 2:
			if *n == 0 {
				stack[0] = uint8(flags)
				*n = 1
			} else {
				stack[*n-1] |= uint8(flags)
			}
		case 3:
			if *n > 0 {
				stack[*n-1] &^= uint8(flags)
			}
		default:
			t.unsupportedInputMode = true
		}
	}
}

func (t *decModeTracker) applyModifyKeys() {
	if t.extPrefix != '>' {
		return
	}
	// CSI > m resets all xterm modify* resources.
	if t.paramIndex == 0 && !t.hasParam {
		t.modifyOtherKeys = 0
		return
	}
	// CSI > 4 m resets modifyOtherKeys to 0.
	if t.paramIndex == 0 {
		if t.param == 4 {
			t.modifyOtherKeys = 0
		}
		return
	}
	// CSI > 4 ; N m sets modifyOtherKeys to level N (0, 1, or 2).
	if t.paramIndex == 1 && t.hasFirstParam && t.firstParam == 4 {
		level := 0
		if t.hasParam {
			level = t.param
		}
		if level < 0 || level > 2 {
			t.unsupportedInputMode = true
			return
		}
		t.modifyOtherKeys = uint8(level)
		return
	}
	// Any other non-zero xterm modify* resource (e.g. modifyCursorKeys,
	// modifyKeyboard) stays fail-closed.
	if t.hasParam && t.param > 0 {
		t.unsupportedInputMode = true
	}
}

func (t *decModeTracker) applyModifyKeysDisable() {
	if t.extPrefix != '>' {
		return
	}
	// tmux recognizes CSI > 4 n (and CSI > n) as disabling modifyOtherKeys.
	if t.paramIndex == 0 && (!t.hasParam || t.param == 4) {
		t.modifyOtherKeys = 0
	}
}
