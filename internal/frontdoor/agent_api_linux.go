package frontdoor

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"

	"persea-terminal/internal/config"
	"persea-terminal/internal/unixcred"
)

type agentPeerKey struct{}

type agentPeerIdentity struct {
	uid uint32
}

func agentPeerFromContext(ctx context.Context) (agentPeerIdentity, bool) {
	v, ok := ctx.Value(agentPeerKey{}).(agentPeerIdentity)
	return v, ok
}

func agentTrustedContext(ctx context.Context, c net.Conn) context.Context {
	if tc, ok := c.(*trustedConn); ok {
		return context.WithValue(ctx, agentPeerKey{}, agentPeerIdentity{uid: tc.uid})
	}
	return ctx
}

type agentListener struct {
	*net.UnixListener
	allowed map[uint32]bool
	slots   chan struct{}
}

func (l *agentListener) Accept() (net.Conn, error) {
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			return nil, err
		}
		select {
		case l.slots <- struct{}{}:
		default:
			frontLogf("component=frontdoor event=agent_api_denial reason=%q", "conn_limit")
			_ = c.Close()
			continue
		}
		uid, e := ingressPeerUID(c)
		if e != nil {
			<-l.slots
			frontLogf("component=frontdoor event=agent_api_denial reason=%q peer_uid=%d", "peer_cred", uid)
			_ = c.Close()
			continue
		}
		if !l.allowed[uid] {
			<-l.slots
			frontLogf("component=frontdoor event=agent_api_denial reason=%q peer_uid=%d", "peer_uid", uid)
			_ = c.Close()
			continue
		}
		if e = ingressVerify(c, uid); e != nil {
			<-l.slots
			frontLogf("component=frontdoor event=agent_api_denial reason=%q peer_uid=%d", "peer_cred", uid)
			_ = c.Close()
			continue
		}
		return &trustedConn{Conn: c, uid: uid, release: func() { <-l.slots }}, nil
	}
}

func listenAgentAPI(cfg config.AgentAPI) (net.Listener, func() error, error) {
	if !cfg.Enabled {
		return nil, nil, errors.New("agent_api is not enabled")
	}
	euid := uint32(os.Geteuid())
	allowed := make(map[uint32]bool, len(cfg.AllowedUIDs))
	selfOnly := true
	for _, uid := range cfg.AllowedUIDs {
		allowed[uid] = true
		if uid != euid {
			selfOnly = false
		}
	}
	socketMode := os.FileMode(0660)
	if selfOnly {
		socketMode = 0600
	}

	parent := filepath.Dir(cfg.SocketPath)
	info, err := os.Lstat(parent)
	if err != nil {
		return nil, nil, fmt.Errorf("agent socket parent: %w", err)
	}
	parentStat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || parentStat.Uid != euid {
		return nil, nil, errors.New("unsafe agent socket parent")
	}
	// Parent must never be world-accessible or group-writable (allows 0700,
	// 0710, 0750, 2710, 2750; the socket itself is 0600 or 0660 + SO_PEERCRED).
	perm := info.Mode().Perm()
	if perm&0027 != 0 {
		return nil, nil, errors.New("unsafe agent socket parent mode")
	}
	// Validate every ancestor directory up to "/" for ownership (root or euid),
	// non-symlink type, and non-group/world writability. Only the canonical
	// root-owned sticky /tmp mount is exempt from 0022 for hermetic tests.
	for ancestor := filepath.Dir(parent); ; ancestor = filepath.Dir(ancestor) {
		item, e := os.Lstat(ancestor)
		if e != nil || !item.IsDir() || item.Mode()&os.ModeSymlink != 0 {
			return nil, nil, errors.New("unsafe agent socket ancestor")
		}
		st, statOK := item.Sys().(*syscall.Stat_t)
		if !statOK || (st.Uid != 0 && st.Uid != euid) {
			return nil, nil, errors.New("unsafe agent socket ancestor owner")
		}
		stickyTmp := ancestor == "/tmp" && st.Uid == 0 && item.Mode()&os.ModeSticky != 0
		if !stickyTmp && item.Mode().Perm()&0022 != 0 {
			return nil, nil, errors.New("unsafe agent socket ancestor mode")
		}
		if ancestor == "/" {
			break
		}
	}

	if old, e := os.Lstat(cfg.SocketPath); e == nil {
		oldStat, statOK := old.Sys().(*syscall.Stat_t)
		oldPerm := old.Mode().Perm()
		if !statOK || old.Mode()&os.ModeSocket == 0 || (oldPerm != 0600 && oldPerm != 0660) || oldStat.Uid != euid {
			return nil, nil, errors.New("agent socket path occupied")
		}
		if e = probeStale(cfg.SocketPath); e != nil {
			return nil, nil, e
		}
		current, e := os.Lstat(cfg.SocketPath)
		if e != nil || !os.SameFile(old, current) {
			return nil, nil, errors.New("stale agent socket replaced")
		}
		if e = os.Remove(cfg.SocketPath); e != nil {
			return nil, nil, e
		}
	} else if !os.IsNotExist(e) {
		return nil, nil, e
	}

	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: cfg.SocketPath, Net: "unix"})
	if err != nil {
		return nil, nil, err
	}
	ln.SetUnlinkOnClose(false)
	initial, err := captureBoundSocket(cfg.SocketPath)
	if err != nil {
		_ = ln.Close()
		return nil, nil, err
	}
	if err = ingressChmod(cfg.SocketPath, socketMode); err != nil {
		cleanupErr := closeAndRemoveBound(ln, cfg.SocketPath, initial, initial.mode, socketMode)
		return nil, nil, errors.Join(fmt.Errorf("chmod agent socket: %w", err), cleanupErr)
	}
	bound, err := captureBoundSocket(cfg.SocketPath)
	if err != nil || bound.mode != socketMode || !os.SameFile(initial.info, bound.info) {
		cleanupErr := closeAndRemoveBound(ln, cfg.SocketPath, initial, initial.mode, socketMode)
		return nil, nil, errors.Join(errors.New("bound agent socket state mismatch"), err, cleanupErr)
	}
	cleanup := func() error {
		return closeAndRemoveBound(ln, cfg.SocketPath, bound, socketMode)
	}
	maxConns := cfg.MaxConnections
	if maxConns <= 0 {
		maxConns = 16
	}
	return &agentListener{UnixListener: ln, allowed: allowed, slots: make(chan struct{}, maxConns)}, cleanup, nil
}

// Keep unixcred import used consistently across build configurations.
var _ = unixcred.PeerUID
