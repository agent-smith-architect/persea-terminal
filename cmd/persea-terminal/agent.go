package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const agentCSRFCookieName = "__Host-persea-terminal-csrf"

type agentClient struct {
	baseURL    string
	origin     string
	viaSocket  bool
	httpClient *http.Client
	csrfToken  string
	agentID    string
}

func newAgentClient(socketPath, rawURL, agentID string) (*agentClient, error) {
	if socketPath == "" && rawURL == "" {
		socketPath = os.Getenv("PERSEA_AGENT_SOCKET")
		rawURL = os.Getenv("PERSEA_URL")
	}
	if socketPath == "" && rawURL == "" {
		if info, err := os.Stat(config.DefaultAgentSocketPath); err == nil && info.Mode()&os.ModeSocket != 0 {
			socketPath = config.DefaultAgentSocketPath
		}
	}
	if socketPath != "" && rawURL != "" {
		return nil, errors.New("specify either --socket or --url, not both")
	}
	if socketPath == "" && rawURL == "" {
		return nil, fmt.Errorf("no agent endpoint configured; pass --socket, --url, or set PERSEA_AGENT_SOCKET / PERSEA_URL (default socket %s not found)", config.DefaultAgentSocketPath)
	}
	if agentID == "" {
		agentID = os.Getenv("PERSEA_AGENT_ID")
	}
	if agentID == "" {
		agentID = "persea-cli"
	}
	if socketPath != "" {
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		tr := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, "unix", socketPath)
			},
		}
		return &agentClient{
			baseURL:    "http://localhost",
			viaSocket:  true,
			httpClient: &http.Client{Transport: tr, Timeout: 75 * time.Second},
			agentID:    agentID,
		}, nil
	}
	parsed, err := url.Parse(strings.TrimRight(rawURL, "/"))
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return nil, fmt.Errorf("invalid --url %q", rawURL)
	}
	if parsed.Scheme == "http" {
		host := strings.ToLower(parsed.Hostname())
		ip := net.ParseIP(host)
		if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return nil, fmt.Errorf("refusing plaintext http:// for non-loopback --url %q (use https://)", rawURL)
		}
	}
	origin := parsed.Scheme + "://" + parsed.Host
	return &agentClient{
		baseURL:   origin,
		origin:    origin,
		viaSocket: false,
		httpClient: &http.Client{
			Timeout: 75 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return errors.New("redirects are not permitted on the agent endpoint")
			},
		},
		agentID: agentID,
	}, nil
}

func (c *agentClient) ensureCSRF(ctx context.Context) error {
	if c.viaSocket || c.csrfToken != "" {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/api/csrf", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("csrf handshake: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 400 {
		return fmt.Errorf("csrf handshake failed: HTTP %d", resp.StatusCode)
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name == agentCSRFCookieName && cookie.Value != "" {
			c.csrfToken = cookie.Value
			return nil
		}
	}
	return errors.New("csrf handshake did not return a CSRF cookie")
}

// agentResponseMaxBytes bounds a JSON reply; agentClipboardTextMaxBytes is the
// largest clipboard item the server stores.
const agentResponseMaxBytes = 4 << 20
const agentClipboardTextMaxBytes = 16 << 20

func (c *agentClient) do(ctx context.Context, method, path string, body any, extraHeaders map[string]string) (int, []byte, error) {
	return c.doLimit(ctx, method, path, body, extraHeaders, agentResponseMaxBytes)
}

// doLimit fails on a reply above maxBytes. A cut reply would read as complete.
func (c *agentClient) doLimit(ctx context.Context, method, path string, body any, extraHeaders map[string]string, maxBytes int64) (int, []byte, error) {
	unsafe := method != http.MethodGet && method != http.MethodHead
	if unsafe && !c.viaSocket {
		if err := c.ensureCSRF(ctx); err != nil {
			return 0, nil, err
		}
	}
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if !c.viaSocket {
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if unsafe {
			req.Header.Set("Origin", c.origin)
			req.Header.Set("X-Persea-CSRF", c.csrfToken)
			req.AddCookie(&http.Cookie{Name: agentCSRFCookieName, Value: c.csrfToken})
		}
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	if int64(len(raw)) > maxBytes {
		return resp.StatusCode, nil, fmt.Errorf("the reply is larger than %d MiB", maxBytes>>20)
	}
	return resp.StatusCode, raw, nil
}

type cliOverview struct {
	Version     int    `json:"version"`
	GeneratedAt string `json:"generated_at"`
	Realms      []struct {
		Name        string `json:"name"`
		DisplayName string `json:"display_name"`
		Error       string `json:"error,omitempty"`
		Servers     []struct {
			Label     string `json:"label"`
			Status    string `json:"status"`
			Error     string `json:"error,omitempty"`
			CanCreate bool   `json:"can_create"`
			Sessions  []struct {
				Realm           string               `json:"realm"`
				Server          string               `json:"server"`
				SessionID       string               `json:"session_id"`
				Name            string               `json:"name"`
				Alias           string               `json:"alias,omitempty"`
				Width           int                  `json:"width"`
				Height          int                  `json:"height"`
				PaneCommand     string               `json:"pane_command,omitempty"`
				PanePath        string               `json:"pane_path,omitempty"`
				AlternateScreen bool                 `json:"alternate_screen,omitempty"`
				Role            string               `json:"role,omitempty"`
				Note            string               `json:"note,omitempty"`
				Protected       bool                 `json:"protected,omitempty"`
				HumanPaused     bool                 `json:"human_paused,omitempty"`
				Agent           *proto.AgentOccupant `json:"agent,omitempty"`
				Workspaces      []string             `json:"workspaces,omitempty"`
				Reference       string               `json:"reference,omitempty"`
				PreviewLines    []string             `json:"preview_lines,omitempty"`
			} `json:"sessions"`
		} `json:"servers"`
	} `json:"realms"`
	Workflows []struct {
		WorkspaceID string   `json:"workspace_id"`
		Name        string   `json:"name"`
		Description string   `json:"description,omitempty"`
		Tags        []string `json:"tags,omitempty"`
		Revision    uint64   `json:"revision"`
		Members     []struct {
			Realm       string `json:"realm"`
			Server      string `json:"server"`
			Name        string `json:"name"`
			Role        string `json:"role,omitempty"`
			Alias       string `json:"alias,omitempty"`
			Live        bool   `json:"live"`
			PaneCommand string `json:"pane_command,omitempty"`
			PanePath    string `json:"pane_path,omitempty"`
			Protected   bool   `json:"protected,omitempty"`
		} `json:"members"`
	} `json:"workflows"`
}

type sessionTarget struct {
	realm     string
	server    string
	name      string
	sessionID string
}

func (t sessionTarget) apiPrefix() string {
	return fmt.Sprintf("/api/agent/v1/sessions/%s/%s/%s",
		url.PathEscape(t.realm), url.PathEscape(t.server), url.PathEscape(t.name))
}

func (c *agentClient) resolveTarget(ctx context.Context, raw string) (sessionTarget, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return sessionTarget{}, errors.New("session target is required")
	}
	parts := strings.Split(raw, "/")
	if len(parts) == 3 && parts[0] != "" && parts[1] != "" && parts[2] != "" {
		return sessionTarget{realm: parts[0], server: parts[1], name: parts[2]}, nil
	}
	if proto.HasReservedAgentHandlePrefix(raw) {
		return sessionTarget{}, fmt.Errorf("%q uses the reserved agent handle prefix (%s); use `agent describe`/`agent read` or pass explicit realm/server/name for a terminal", raw, proto.AgentHandlePrefix)
	}
	status, body, err := c.do(ctx, http.MethodGet, "/api/agent/v1/overview", nil, nil)
	if err != nil {
		return sessionTarget{}, err
	}
	if status != http.StatusOK {
		return sessionTarget{}, fmt.Errorf("overview failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
	}
	var ov cliOverview
	if err := json.Unmarshal(body, &ov); err != nil {
		return sessionTarget{}, err
	}
	liveIDByKey := map[string]string{}
	incomplete := false
	for _, r := range ov.Realms {
		if r.Error != "" {
			incomplete = true
		}
		for _, srv := range r.Servers {
			if srv.Status != "ok" || srv.Error != "" {
				incomplete = true
			}
			for _, s := range srv.Sessions {
				liveIDByKey[s.Realm+"\x00"+s.Server+"\x00"+s.Name] = s.SessionID
			}
		}
	}
	var matches []sessionTarget
	seen := map[string]bool{}
	addMatch := func(realm, server, name, sessionID string) {
		key := realm + "\x00" + server + "\x00" + name
		if seen[key] {
			return
		}
		seen[key] = true
		if sessionID == "" {
			sessionID = liveIDByKey[key]
		}
		matches = append(matches, sessionTarget{realm: realm, server: server, name: name, sessionID: sessionID})
	}
	if wfName, roleName, hasColon := strings.Cut(raw, ":"); hasColon && wfName != "" && roleName != "" {
		for _, wf := range ov.Workflows {
			if !strings.EqualFold(wf.Name, wfName) {
				continue
			}
			for _, m := range wf.Members {
				if strings.EqualFold(m.Role, roleName) || strings.EqualFold(m.Name, roleName) || (m.Alias != "" && strings.EqualFold(m.Alias, roleName)) {
					addMatch(m.Realm, m.Server, m.Name, "")
				}
			}
		}
	} else {
		// Shorthand global resolution fails closed whenever any realm or server
		// in overview is degraded or truncated so a hidden session cannot be missed.
		if incomplete {
			return sessionTarget{}, fmt.Errorf("cannot resolve shorthand %q while overview is incomplete; specify exact <realm>/<server>/<name>", raw)
		}
		for _, r := range ov.Realms {
			for _, srv := range r.Servers {
				for _, s := range srv.Sessions {
					if strings.EqualFold(s.Name, raw) ||
						(s.Alias != "" && strings.EqualFold(s.Alias, raw)) ||
						(s.Role != "" && strings.EqualFold(s.Role, raw)) {
						addMatch(s.Realm, s.Server, s.Name, s.SessionID)
					}
				}
			}
		}
	}
	if len(matches) == 0 {
		return sessionTarget{}, fmt.Errorf("no session matches %q (use realm/server/name, unique alias/name/role, or workflow:role)", raw)
	}
	if len(matches) > 1 {
		var labels []string
		for _, m := range matches {
			labels = append(labels, m.realm+"/"+m.server+"/"+m.name)
		}
		return sessionTarget{}, fmt.Errorf("target %q is ambiguous; matches: %s", raw, strings.Join(labels, ", "))
	}
	return matches[0], nil
}

type stringListFlag []string

func (f *stringListFlag) String() string { return strings.Join(*f, ",") }
func (f *stringListFlag) Set(v string) error {
	*f = append(*f, v)
	return nil
}

type agentExitError struct {
	code int
	msg  string
}

func (e agentExitError) Error() string { return e.msg }

// parseInterspersedFlags allows flags before or after positional arguments
// (e.g. `send <target> --text hi --enter` as well as `send --text hi <target>`),
// stopping flag recognition at `--`.
func parseInterspersedFlags(fs *flag.FlagSet, args []string) ([]string, error) {
	var pos []string
	for len(args) > 0 {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		rest := fs.Args()
		if len(rest) == 0 {
			break
		}
		if rest[0] == "--" {
			pos = append(pos, rest[1:]...)
			break
		}
		pos = append(pos, rest[0])
		args = rest[1:]
	}
	return pos, nil
}

func runAgentCommand(args []string, stdout, stderr io.Writer) error {
	global := flag.NewFlagSet("agent", flag.ContinueOnError)
	global.SetOutput(stderr)
	socket := global.String("socket", "", "local AF_UNIX agent socket path")
	rawURL := global.String("url", "", "Persea Terminal HTTPS URL (Tailscale Serve)")
	agentID := global.String("agent", "", "agent identifier shown on UI activity badge")
	jsonOut := global.Bool("json", false, "output raw JSON")
	if err := global.Parse(args); err != nil {
		return err
	}
	rest := global.Args()
	if len(rest) == 0 {
		return errors.New("usage: persea-terminal agent [--socket path | --url https://...] [--json] <overview|find|sessions|describe|annotate|mark|read|wait|send|note|workflows|create|clipboard> [flags]")
	}
	sub := rest[0]
	subArgs := rest[1:]
	// `agent mark` is an opt-in local pane-metadata publisher that talks only to
	// the caller's existing tmux server and requires no frontdoor/agent API.
	if sub == "mark" {
		return runAgentMarkCommand(subArgs, stdout, stderr)
	}
	client, err := newAgentClient(*socket, *rawURL, *agentID)
	if err != nil {
		return err
	}
	ctx := context.Background()

	switch sub {
	case "overview", "find":
		fs := flag.NewFlagSet(sub, flag.ContinueOnError)
		fs.SetOutput(stderr)
		preview := fs.Bool("preview", false, "include recent pane preview lines")
		q := fs.String("q", "", "filter query")
		agentKind := fs.String("agent", "", "filter by agent provider slug (or 'any')")
		agentRole := fs.String("role", "", "filter by agent role (primary, subagent, worker, ephemeral)")
		workspace := fs.String("workspace", "", "filter by saved workspace name")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		queryVal := *q
		if sub == "find" && queryVal == "" && len(pos) > 0 {
			queryVal = strings.Join(pos, " ")
		}
		params := url.Values{}
		if *preview {
			params.Set("preview", "1")
		}
		if queryVal != "" {
			params.Set("q", queryVal)
		}
		if *agentKind != "" {
			params.Set("agent", *agentKind)
		}
		if *agentRole != "" {
			params.Set("role", *agentRole)
		}
		if *workspace != "" {
			params.Set("workspace", *workspace)
		}
		path := "/api/agent/v1/overview"
		if enc := params.Encode(); enc != "" {
			path += "?" + enc
		}
		status, body, err := client.do(ctx, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			return fmt.Errorf("overview failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if *subJSON {
			_, _ = stdout.Write(body)
			return nil
		}
		var ov cliOverview
		if err := json.Unmarshal(body, &ov); err != nil {
			return err
		}
		if len(ov.Workflows) > 0 {
			fmt.Fprintln(stdout, "WORKFLOWS:")
			for _, wf := range ov.Workflows {
				tagStr := ""
				if len(wf.Tags) > 0 {
					tagStr = " [" + strings.Join(wf.Tags, ", ") + "]"
				}
				fmt.Fprintf(stdout, "  %s%s", wf.Name, tagStr)
				if wf.Description != "" {
					fmt.Fprintf(stdout, " — %s", wf.Description)
				}
				fmt.Fprintln(stdout)
				for _, m := range wf.Members {
					state := "offline"
					if m.Live {
						state = m.PaneCommand
						if state == "" {
							state = "live"
						}
					}
					rolePart := ""
					if m.Role != "" {
						rolePart = m.Role + ": "
					}
					fmt.Fprintf(stdout, "    - %s%s/%s/%s (%s)\n", rolePart, m.Realm, m.Server, m.Name, state)
				}
			}
		}
		fmt.Fprintln(stdout, "SESSIONS:")
		for _, r := range ov.Realms {
			if r.Error != "" {
				fmt.Fprintf(stdout, "  [%s] error: %s\n", r.Name, r.Error)
				continue
			}
			for _, srv := range r.Servers {
				for _, s := range srv.Sessions {
					var flags []string
					if s.Role != "" {
						flags = append(flags, "role="+s.Role)
					}
					if s.Protected {
						flags = append(flags, "PROTECTED")
					}
					if s.HumanPaused {
						flags = append(flags, "PAUSED")
					}
					if s.AlternateScreen {
						flags = append(flags, "alt-screen")
					}
					if s.Agent != nil {
						agentTag := "agent=" + s.Agent.Kind
						if s.Agent.ID != "" {
							shortID := s.Agent.ID
							if len(shortID) > 12 {
								shortID = shortID[:12]
							}
							agentTag += ":" + shortID
						}
						if s.Agent.Role != "" {
							agentTag += "/" + s.Agent.Role
						}
						flags = append(flags, agentTag)
					}
					nameLabel := fmt.Sprintf("%s/%s/%s", s.Realm, s.Server, s.Name)
					if s.Alias != "" {
						nameLabel += fmt.Sprintf(" (%s)", s.Alias)
					}
					fmt.Fprintf(stdout, "  %s  cmd=%q  dir=%q", nameLabel, s.PaneCommand, s.PanePath)
					if len(flags) > 0 {
						fmt.Fprintf(stdout, "  [%s]", strings.Join(flags, ", "))
					}
					fmt.Fprintln(stdout)
					if s.Note != "" {
						fmt.Fprintf(stdout, "    note: %s\n", s.Note)
					}
					if len(s.PreviewLines) > 0 {
						start := max(0, len(s.PreviewLines)-5)
						for _, line := range s.PreviewLines[start:] {
							fmt.Fprintf(stdout, "    | %s\n", line)
						}
					}
				}
			}
		}
		return nil

	case "sessions":
		fs := flag.NewFlagSet("sessions", flag.ContinueOnError)
		fs.SetOutput(stderr)
		statusFilter := fs.String("status", "all", "filter status: live, past, or all")
		kindFilter := fs.String("kind", "", "filter by provider slug")
		terminalFilter := fs.String("terminal", "", "filter by terminal name or realm/server/name")
		wsFilter := fs.String("workspace", "", "filter by workspace ID or name")
		sinceFilter := fs.String("since", "", "filter by recent duration (e.g. 24h, 7d, 30d)")
		qFilter := fs.String("q", "", "substring search query")
		cursor := fs.String("cursor", "", "pagination cursor from previous next_cursor")
		limit := fs.Int("limit", 50, "maximum items (1..100)")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) > 0 && *qFilter == "" {
			*qFilter = strings.Join(pos, " ")
		}
		params := url.Values{}
		if *statusFilter != "" {
			params.Set("status", *statusFilter)
		}
		if *kindFilter != "" {
			params.Set("kind", *kindFilter)
		}
		if *terminalFilter != "" {
			params.Set("terminal", *terminalFilter)
		}
		if *wsFilter != "" {
			params.Set("workspace", *wsFilter)
		}
		if *sinceFilter != "" {
			params.Set("since", *sinceFilter)
		}
		if *qFilter != "" {
			params.Set("q", *qFilter)
		}
		if *cursor != "" {
			params.Set("cursor", *cursor)
		}
		if *limit > 0 {
			params.Set("limit", fmt.Sprintf("%d", *limit))
		}
		path := "/api/agent/v1/agent-sessions"
		if enc := params.Encode(); enc != "" {
			path += "?" + enc
		}
		status, body, err := client.do(ctx, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			return fmt.Errorf("sessions failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if *subJSON {
			_, _ = stdout.Write(body)
			return nil
		}
		var listing struct {
			Items []struct {
				Handle      string `json:"handle"`
				Status      string `json:"status"`
				Alias       string `json:"alias"`
				Title       string `json:"title"`
				Description string `json:"description"`
				Provider    struct {
					Label    string `json:"label"`
					Monogram string `json:"monogram"`
				} `json:"provider"`
				Terminals []struct {
					Name  string `json:"name"`
					Alias string `json:"alias"`
					Alive bool   `json:"alive"`
				} `json:"terminals"`
				VisitCount uint32 `json:"visit_count"`
			} `json:"items"`
			Counts struct {
				Live int `json:"live"`
				Past int `json:"past"`
			} `json:"counts"`
			NextCursor string `json:"next_cursor"`
		}
		if err := json.Unmarshal(body, &listing); err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Agents (%d live, %d past):\n", listing.Counts.Live, listing.Counts.Past)
		for _, item := range listing.Items {
			name := item.Alias
			if name == "" {
				name = item.Title
			}
			if name == "" {
				name = item.Provider.Label
			}
			term := ""
			if len(item.Terminals) > 0 {
				term = item.Terminals[0].Name
				if item.Terminals[0].Alias != "" {
					term = item.Terminals[0].Alias + " (" + term + ")"
				}
			}
			fmt.Fprintf(stdout, "  %s  [%s]  %-5s  %s", item.Handle, item.Provider.Monogram, item.Status, name)
			if term != "" {
				fmt.Fprintf(stdout, "  @ %s", term)
			}
			if item.VisitCount > 1 {
				fmt.Fprintf(stdout, "  (%d visits)", item.VisitCount)
			}
			fmt.Fprintln(stdout)
			if item.Description != "" {
				fmt.Fprintf(stdout, "      %s\n", item.Description)
			}
		}
		if listing.NextCursor != "" {
			fmt.Fprintf(stdout, "Next cursor: %s (pass --cursor %s)\n", listing.NextCursor, listing.NextCursor)
		}
		return nil

	case "annotate":
		fs := flag.NewFlagSet("annotate", flag.ContinueOnError)
		fs.SetOutput(stderr)
		var setAlias, setDesc bool
		var aliasVal, descVal string
		fs.Func("alias", "set or clear (empty string) custom agent alias", func(v string) error {
			setAlias = true
			aliasVal = v
			return nil
		})
		fs.Func("description", "set or clear (empty string) custom agent description", func(v string) error {
			setDesc = true
			descVal = v
			return nil
		})
		ifMatch := fs.String("if-match", "", "optional revision precondition")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 || (!setAlias && !setDesc) {
			return errors.New("usage: persea-terminal agent annotate <ag_...> [--alias text] [--description text] [--if-match rev] [--json]")
		}
		handle := strings.TrimSpace(pos[0])
		if !proto.ValidAgentHandle(handle) {
			return fmt.Errorf("invalid agent handle %q", handle)
		}
		payload := map[string]any{}
		if setAlias {
			payload["alias"] = aliasVal
		}
		if setDesc {
			payload["description"] = descVal
		}
		headers := map[string]string{}
		if *ifMatch != "" {
			headers["If-Match"] = *ifMatch
		}
		status, body, err := client.do(ctx, http.MethodPatch, "/api/agent/v1/agent-sessions/"+url.PathEscape(handle), payload, headers)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			return fmt.Errorf("annotate failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if *subJSON {
			_, _ = stdout.Write(body)
			return nil
		}
		fmt.Fprintf(stdout, "Updated %s\n", handle)
		return nil

	case "describe":
		fs := flag.NewFlagSet("describe", flag.ContinueOnError)
		fs.SetOutput(stderr)
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent describe <ag_...|persea:v1:...> [--json]")
		}
		ref := strings.TrimSpace(pos[0])
		if proto.HasReservedAgentHandlePrefix(ref) {
			if !proto.ValidAgentHandle(ref) {
				return fmt.Errorf("invalid agent handle %q", ref)
			}
		} else if _, err := proto.DecodeAgentSessionRef(ref); err != nil {
			return fmt.Errorf("invalid reference: %w", err)
		}
		path := "/api/agent/v1/describe?ref=" + url.QueryEscape(ref)
		status, body, err := client.do(ctx, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			msg := strings.TrimSpace(string(body))
			if status == http.StatusNotFound && strings.Contains(msg, "agent_not_found") {
				return fmt.Errorf("describe failed (HTTP %d): %s (handle not found, or it belongs to another realm)", status, msg)
			}
			return fmt.Errorf("describe failed (HTTP %d): %s", status, msg)
		}
		if *subJSON {
			_, _ = stdout.Write(body)
			return nil
		}
		var desc struct {
			Handle            string  `json:"handle"`
			Status            string  `json:"status"`
			Resolution        string  `json:"resolution"`
			ConversationMatch bool    `json:"conversation_match"`
			Alias             string  `json:"alias"`
			Description       string  `json:"description"`
			Title             string  `json:"title"`
			FirstSeenAt       string  `json:"first_seen_at"`
			LastActiveAt      string  `json:"last_active_at"`
			EndedAt           *string `json:"ended_at"`
			Provider          *struct {
				Kind  string `json:"kind"`
				Label string `json:"label"`
			} `json:"provider"`
			AgentID  string         `json:"agent_id"`
			Terminal map[string]any `json:"terminal"`
			LastTerm *struct {
				Realm  string `json:"realm"`
				Server string `json:"server"`
				Name   string `json:"name"`
				Alias  string `json:"alias"`
				Alive  bool   `json:"alive"`
			} `json:"last_terminal"`
			Agent           *proto.AgentOccupant `json:"agent"`
			Workspaces      json.RawMessage      `json:"workspaces"`
			SnapshotCommand string               `json:"snapshot_command"`
			ObservedAt      string               `json:"observed_at"`
		}
		if err := json.Unmarshal(body, &desc); err != nil {
			return err
		}
		if desc.Handle != "" {
			fmt.Fprintf(stdout, "Handle: %s  Status: %s", desc.Handle, desc.Status)
			if desc.Resolution != "" {
				fmt.Fprintf(stdout, " (%s)", desc.Resolution)
			}
			fmt.Fprintln(stdout)
			if desc.Alias != "" {
				fmt.Fprintf(stdout, "Alias: %s\n", desc.Alias)
			}
			if desc.Description != "" {
				fmt.Fprintf(stdout, "Description: %s\n", desc.Description)
			}
			if desc.Provider != nil {
				fmt.Fprintf(stdout, "Agent: %s (%s)\n", desc.Provider.Label, desc.AgentID)
			}
			if desc.FirstSeenAt != "" {
				fmt.Fprintf(stdout, "Started: %s  Last active: %s\n", desc.FirstSeenAt, desc.LastActiveAt)
			}
			if desc.LastTerm != nil {
				fmt.Fprintf(stdout, "Terminal: %s/%s/%s (alive=%v)\n", desc.LastTerm.Realm, desc.LastTerm.Server, desc.LastTerm.Name, desc.LastTerm.Alive)
			}
		} else {
			fmt.Fprintf(stdout, "Status: %s (conversation_match=%v)\n", desc.Status, desc.ConversationMatch)
			if desc.Terminal != nil {
				fmt.Fprintf(stdout, "Terminal: %v/%v/%v (%v)\n", desc.Terminal["realm"], desc.Terminal["server"], desc.Terminal["name"], desc.Terminal["session_id"])
				if alias, _ := desc.Terminal["alias"].(string); alias != "" {
					fmt.Fprintf(stdout, "Alias: %s\n", alias)
				}
				if p, _ := desc.Terminal["pane_path"].(string); p != "" {
					fmt.Fprintf(stdout, "Pane CWD: %s\n", p)
				}
			}
			if desc.Agent != nil {
				fmt.Fprintf(stdout, "Agent: %s (%s) state=%s presence=%s\n", desc.Agent.Kind, desc.Agent.ID, desc.Agent.State, desc.Agent.Presence)
				if desc.Agent.Role != "" {
					fmt.Fprintf(stdout, "Agent Role: %s\n", desc.Agent.Role)
				}
				if desc.Agent.LaunchCWD != "" {
					fmt.Fprintf(stdout, "Launch CWD: %s\n", desc.Agent.LaunchCWD)
				}
			}
		}
		if desc.SnapshotCommand != "" {
			fmt.Fprintf(stdout, "Read output: %s\n", desc.SnapshotCommand)
		}
		return nil

	case "read":
		fs := flag.NewFlagSet("read", flag.ContinueOnError)
		fs.SetOutput(stderr)
		lines := fs.Int("lines", 200, "history lines to read")
		visit := fs.Uint("visit", 0, "optional live visit number when an agent has multiple live visits")
		ansi := fs.Bool("ansi", false, "preserve ANSI escape sequences")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent read <ag_...|target|persea:v1:...> [--visit N] [--lines 200] [--ansi] [--json]")
		}
		format := "plain"
		if *ansi {
			format = "ansi"
		}
		rawTarget := strings.TrimSpace(pos[0])
		var path string
		if proto.HasReservedAgentHandlePrefix(rawTarget) {
			if !proto.ValidAgentHandle(rawTarget) {
				return fmt.Errorf("invalid agent handle %q", rawTarget)
			}
			path = fmt.Sprintf("/api/agent/v1/snapshot?ref=%s&lines=%d&format=%s", url.QueryEscape(rawTarget), *lines, format)
			if *visit > 0 {
				path += fmt.Sprintf("&visit=%d", *visit)
			}
		} else if strings.HasPrefix(rawTarget, proto.AgentRefPrefix) {
			if _, err := proto.DecodeAgentSessionRef(rawTarget); err != nil {
				return fmt.Errorf("invalid reference: %w", err)
			}
			path = fmt.Sprintf("/api/agent/v1/snapshot?ref=%s&lines=%d&format=%s", url.QueryEscape(rawTarget), *lines, format)
		} else {
			target, err := client.resolveTarget(ctx, rawTarget)
			if err != nil {
				return err
			}
			if target.sessionID != "" {
				_ = target.sessionID
			}
			path = fmt.Sprintf("%s/snapshot?lines=%d&format=%s", target.apiPrefix(), *lines, format)
		}
		status, body, err := client.do(ctx, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			msg := strings.TrimSpace(string(body))
			if status == http.StatusNotFound && strings.Contains(msg, "agent_not_found") {
				return fmt.Errorf("read failed (HTTP %d): %s (handle not found, or it belongs to another realm)", status, msg)
			}
			return fmt.Errorf("read failed (HTTP %d): %s", status, msg)
		}
		if *subJSON {
			_, _ = stdout.Write(body)
			return nil
		}
		var snap struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(body, &snap); err != nil {
			return err
		}
		_, _ = io.WriteString(stdout, snap.Text)
		if snap.Text != "" && !strings.HasSuffix(snap.Text, "\n") {
			_, _ = io.WriteString(stdout, "\n")
		}
		return nil

	case "wait":
		fs := flag.NewFlagSet("wait", flag.ContinueOnError)
		fs.SetOutput(stderr)
		match := fs.String("match", "", "substring to wait for")
		regex := fs.String("regex", "", "RE2 regex to wait for")
		cmd := fs.String("command", "", "wait until pane_current_command equals this value")
		cmdFrom := fs.String("command-changed", "", "wait until pane_current_command differs from this value")
		idleMS := fs.Int("idle-ms", 0, "wait for output quiescence in milliseconds")
		timeoutMS := fs.Int("timeout-ms", 10000, "maximum wait time in milliseconds (max 60000)")
		lines := fs.Int("lines", 200, "snapshot lines inspected")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent wait <target> [--match s | --regex r | --command c | --idle-ms ms] [--timeout-ms 10000]")
		}
		target, err := client.resolveTarget(ctx, pos[0])
		if err != nil {
			return err
		}
		reqBody := map[string]any{
			"match":                *match,
			"regex":                *regex,
			"expect_command":       *cmd,
			"command_changed_from": *cmdFrom,
			"idle_ms":              *idleMS,
			"timeout_ms":           *timeoutMS,
			"lines":                *lines,
		}
		if target.sessionID != "" {
			reqBody["expected_session_id"] = target.sessionID
		}
		status, body, err := client.do(ctx, http.MethodPost, target.apiPrefix()+"/wait", reqBody, nil)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			return fmt.Errorf("wait failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		var res struct {
			Matched bool   `json:"matched"`
			Reason  string `json:"reason"`
			Text    string `json:"text"`
		}
		if err := json.Unmarshal(body, &res); err != nil {
			return err
		}
		if *subJSON {
			_, _ = stdout.Write(body)
		} else {
			_, _ = io.WriteString(stdout, res.Text)
			if res.Text != "" && !strings.HasSuffix(res.Text, "\n") {
				_, _ = io.WriteString(stdout, "\n")
			}
		}
		if !res.Matched {
			return agentExitError{code: 124, msg: "wait timed out"}
		}
		return nil

	case "send":
		fs := flag.NewFlagSet("send", flag.ContinueOnError)
		fs.SetOutput(stderr)
		text := fs.String("text", "", "text to type into the session")
		fromStdin := fs.Bool("stdin", false, "read text from stdin")
		enter := fs.Bool("enter", false, "append Enter (CR) after text/keys")
		var keys stringListFlag
		fs.Var(&keys, "key", "named key to send (repeatable, e.g. Ctrl-C, Enter, Tab, Escape)")
		expectCmd := fs.String("expect-command", "", "require pane_current_command to match atomically")
		expectNormal := fs.Bool("expect-normal-screen", false, "refuse if alternate screen is active")
		subAgent := fs.String("agent", client.agentID, "agent identifier")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent send <target> [--text str | --stdin] [--key name]... [--enter] [--expect-command cmd] [--expect-normal-screen]")
		}
		sendText := *text
		if *fromStdin {
			b, err := io.ReadAll(io.LimitReader(os.Stdin, 4097))
			if err != nil {
				return err
			}
			sendText = string(b)
		}
		target, err := client.resolveTarget(ctx, pos[0])
		if err != nil {
			return err
		}
		reqBody := map[string]any{
			"text":                 sendText,
			"keys":                 []string(keys),
			"enter":                *enter,
			"expect_command":       *expectCmd,
			"expect_normal_screen": *expectNormal,
			"agent_id":             *subAgent,
		}
		if target.sessionID != "" {
			reqBody["expected_session_id"] = target.sessionID
		}
		status, body, err := client.do(ctx, http.MethodPost, target.apiPrefix()+"/input", reqBody, nil)
		if err != nil {
			return err
		}
		if *subJSON {
			_, _ = stdout.Write(body)
		}
		if status != http.StatusOK {
			var errMeta struct {
				Error           string `json:"error"`
				PartialDelivery bool   `json:"partial_delivery"`
			}
			_ = json.Unmarshal(body, &errMeta)
			if errMeta.PartialDelivery {
				return fmt.Errorf("send partially delivered (HTTP %d): text delivered, Enter not confirmed (%s) — inspect session output before retrying", status, strings.TrimSpace(string(body)))
			}
			if status == http.StatusGatewayTimeout || errMeta.Error == "delivery_unknown" {
				return fmt.Errorf("send outcome unknown (HTTP %d): %s — inspect session output before retrying", status, strings.TrimSpace(string(body)))
			}
			return fmt.Errorf("send refused (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if !*subJSON {
			fmt.Fprintf(stdout, "sent to %s/%s/%s\n", target.realm, target.server, target.name)
		}
		return nil

	case "note":
		fs := flag.NewFlagSet("note", flag.ContinueOnError)
		fs.SetOutput(stderr)
		role := fs.String("role", "", "session role label")
		note := fs.String("note", "", "session note")
		protect := fs.Bool("protect", false, "mark session protected (read-only for agents)")
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent note <target> [--role r] [--note n] [--protect]")
		}
		setFlags := map[string]bool{}
		fs.Visit(func(f *flag.Flag) { setFlags[f.Name] = true })
		payload := map[string]any{}
		if setFlags["role"] {
			payload["role"] = *role
		}
		if setFlags["note"] {
			payload["note"] = *note
		}
		if setFlags["protect"] && *protect {
			payload["protected"] = true
		}
		if len(payload) == 0 {
			return errors.New("specify at least one of --role, --note, or --protect")
		}
		target, err := client.resolveTarget(ctx, pos[0])
		if err != nil {
			return err
		}
		if target.sessionID != "" {
			payload["expected_session_id"] = target.sessionID
		}
		status, body, err := client.do(ctx, http.MethodPut, target.apiPrefix()+"/metadata", payload, nil)
		if err != nil {
			return err
		}
		if *subJSON {
			_, _ = stdout.Write(body)
		}
		if status != http.StatusOK {
			return fmt.Errorf("note failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if !*subJSON {
			fmt.Fprintf(stdout, "updated metadata for %s/%s/%s\n", target.realm, target.server, target.name)
		}
		return nil

	case "create":
		fs := flag.NewFlagSet("create", flag.ContinueOnError)
		fs.SetOutput(stderr)
		subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
		pos, err := parseInterspersedFlags(fs, subArgs)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return errors.New("usage: persea-terminal agent create <realm>/<server>/<name> [--json]")
		}
		parts := strings.Split(pos[0], "/")
		if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
			return errors.New("create target must be <realm>/<server>/<name>")
		}
		status, body, err := client.do(ctx, http.MethodPost, "/api/agent/v1/sessions", map[string]string{
			"realm": parts[0], "server": parts[1], "name": parts[2],
		}, nil)
		if err != nil {
			return err
		}
		if *subJSON {
			_, _ = stdout.Write(body)
		}
		if status != http.StatusCreated {
			return fmt.Errorf("create failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
		}
		if !*subJSON {
			fmt.Fprintf(stdout, "created %s\n", pos[0])
		}
		return nil

	case "workflows":
		action := "list"
		wfArgs := subArgs
		if len(subArgs) > 0 && !strings.HasPrefix(subArgs[0], "-") {
			action = subArgs[0]
			wfArgs = subArgs[1:]
		}
		switch action {
		case "list":
			fs := flag.NewFlagSet("workflows list", flag.ContinueOnError)
			fs.SetOutput(stderr)
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(wfArgs); err != nil {
				return err
			}
			status, body, err := client.do(ctx, http.MethodGet, "/api/agent/v1/workflows", nil, nil)
			if err != nil {
				return err
			}
			if status != http.StatusOK {
				return fmt.Errorf("workflows list failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if *subJSON {
				_, _ = stdout.Write(body)
				return nil
			}
			var res struct {
				Items []struct {
					WorkspaceID string   `json:"workspace_id"`
					Name        string   `json:"name"`
					Description string   `json:"description,omitempty"`
					Tags        []string `json:"tags,omitempty"`
					Revision    uint64   `json:"revision"`
				} `json:"items"`
			}
			if err := json.Unmarshal(body, &res); err != nil {
				return err
			}
			for _, item := range res.Items {
				fmt.Fprintf(stdout, "%s  %s  r%d", item.WorkspaceID, item.Name, item.Revision)
				if len(item.Tags) > 0 {
					fmt.Fprintf(stdout, "  [%s]", strings.Join(item.Tags, ","))
				}
				if item.Description != "" {
					fmt.Fprintf(stdout, "  — %s", item.Description)
				}
				fmt.Fprintln(stdout)
			}
			return nil
		case "create":
			fs := flag.NewFlagSet("workflows create", flag.ContinueOnError)
			fs.SetOutput(stderr)
			name := fs.String("name", "", "workflow name")
			desc := fs.String("description", "", "workflow description")
			var tags stringListFlag
			var panes stringListFlag
			fs.Var(&tags, "tag", "workflow tag (repeatable)")
			fs.Var(&panes, "pane", "pane spec realm/server/name[:role] (repeatable, 1..4)")
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(wfArgs); err != nil {
				return err
			}
			if *name == "" || len(panes) == 0 || len(panes) > 4 {
				return errors.New("usage: persea-terminal agent workflows create --name <name> [--description ...] [--tag t]... --pane realm/server/name[:role]...")
			}
			leaves := make([]map[string]any, 0, len(panes))
			for _, spec := range panes {
				targetPart, rolePart, _ := strings.Cut(spec, ":")
				parts := strings.Split(targetPart, "/")
				if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
					return fmt.Errorf("invalid --pane %q (expected realm/server/name[:role])", spec)
				}
				node := map[string]any{
					"kind":       "leaf",
					"session":    map[string]string{"realm": parts[0], "server": parts[1], "name": parts[2]},
					"on_missing": "offer",
				}
				if rolePart != "" {
					node["role"] = rolePart
				}
				leaves = append(leaves, node)
			}
			var tree any
			if len(leaves) == 1 {
				tree = leaves[0]
			} else {
				weights := make([]int, len(leaves))
				for i := range weights {
					weights[i] = 1
				}
				tree = map[string]any{
					"kind":      "split",
					"direction": "row",
					"weights":   weights,
					"children":  leaves,
				}
			}
			payload := map[string]any{
				"version": 1,
				"name":    *name,
				"tree":    tree,
			}
			if *desc != "" {
				payload["description"] = *desc
			}
			if len(tags) > 0 {
				payload["tags"] = []string(tags)
			}
			status, body, err := client.do(ctx, http.MethodPost, "/api/agent/v1/workflows", payload, nil)
			if err != nil {
				return err
			}
			if *subJSON {
				_, _ = stdout.Write(body)
			}
			if status != http.StatusCreated {
				return fmt.Errorf("workflows create failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if !*subJSON {
				fmt.Fprintf(stdout, "created workflow %q\n", *name)
			}
			return nil
		case "delete":
			fs := flag.NewFlagSet("workflows delete", flag.ContinueOnError)
			fs.SetOutput(stderr)
			rev := fs.Uint64("revision", 0, "expected revision (If-Match)")
			pos, err := parseInterspersedFlags(fs, wfArgs)
			if err != nil {
				return err
			}
			if len(pos) != 1 || *rev == 0 {
				return errors.New("usage: persea-terminal agent workflows delete --revision <rev> <workspace_id>")
			}
			status, body, err := client.do(ctx, http.MethodDelete, "/api/agent/v1/workflows/"+url.PathEscape(pos[0]), nil, map[string]string{
				"If-Match": fmt.Sprintf("\"%d\"", *rev),
			})
			if err != nil {
				return err
			}
			if status != http.StatusNoContent {
				return fmt.Errorf("workflows delete failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			fmt.Fprintln(stdout, "deleted workflow")
			return nil
		default:
			return fmt.Errorf("unknown workflows action %q (use list, create, or delete)", action)
		}

	case "clipboard":
		action := "list"
		cbArgs := subArgs
		if len(subArgs) > 0 && !strings.HasPrefix(subArgs[0], "-") {
			action = subArgs[0]
			cbArgs = subArgs[1:]
		}
		switch action {
		case "list":
			fs := flag.NewFlagSet("clipboard list", flag.ContinueOnError)
			fs.SetOutput(stderr)
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(cbArgs); err != nil {
				return err
			}
			status, body, err := client.do(ctx, http.MethodGet, "/api/agent/v1/clipboard", nil, nil)
			if err != nil {
				return err
			}
			if status != http.StatusOK {
				return fmt.Errorf("clipboard list failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if *subJSON {
				_, _ = stdout.Write(body)
				return nil
			}
			var res struct {
				Items []struct {
					ID      string `json:"id"`
					Kind    string `json:"kind"`
					Label   string `json:"label"`
					Body    string `json:"body"`
					Preview string `json:"preview"`

					BodyBytes   int    `json:"body_bytes"`
					BodyPreview string `json:"body_preview"`
				} `json:"items"`
			}
			if err := json.Unmarshal(body, &res); err != nil {
				return err
			}
			for _, item := range res.Items {
				summary := item.Preview
				if summary == "" {
					summary = strings.ReplaceAll(item.Body+item.BodyPreview, "\n", " ")
					if len(summary) > 80 {
						summary = summary[:80]
					}
				}
				if item.BodyBytes > 0 {
					summary += fmt.Sprintf(" (%d KiB; read it with clipboard get)", (item.BodyBytes+1023)>>10)
				}
				fmt.Fprintf(stdout, "%s  [%s]  %s  %s\n", item.ID, item.Kind, item.Label, summary)
			}
			return nil
		case "get":
			if len(cbArgs) != 1 || strings.HasPrefix(cbArgs[0], "-") {
				return errors.New("usage: persea-terminal agent clipboard get <id>")
			}
			status, body, err := client.doLimit(ctx, http.MethodGet, "/api/agent/v1/clipboard/"+url.PathEscape(cbArgs[0])+"/text", nil, nil, agentClipboardTextMaxBytes)
			if err != nil {
				return err
			}
			if status != http.StatusOK {
				return fmt.Errorf("clipboard get failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			_, err = stdout.Write(body)
			return err
		case "add":
			fs := flag.NewFlagSet("clipboard add", flag.ContinueOnError)
			fs.SetOutput(stderr)
			label := fs.String("label", "", "snippet label (omit for clip)")
			bodyText := fs.String("body", "", "clipboard text body")
			pinned := fs.Bool("pinned", false, "pin snippet")
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(cbArgs); err != nil {
				return err
			}
			if *bodyText == "" {
				return errors.New("usage: persea-terminal agent clipboard add [--label l] [--pinned] --body <text>")
			}
			payload := map[string]any{
				"label":  *label,
				"body":   *bodyText,
				"pinned": *pinned,
				"origin": client.agentID,
			}
			status, body, err := client.do(ctx, http.MethodPost, "/api/agent/v1/clipboard", payload, nil)
			if err != nil {
				return err
			}
			if *subJSON {
				_, _ = stdout.Write(body)
			}
			if status != http.StatusCreated {
				return fmt.Errorf("clipboard add failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if !*subJSON {
				fmt.Fprintln(stdout, "saved to clipboard")
			}
			return nil
		default:
			return fmt.Errorf("unknown clipboard action %q (use list, get or add)", action)
		}

	case "review":
		action := "list"
		rvArgs := subArgs
		if len(subArgs) > 0 && !strings.HasPrefix(subArgs[0], "-") {
			action = subArgs[0]
			rvArgs = subArgs[1:]
		}
		switch action {
		case "list":
			fs := flag.NewFlagSet("review list", flag.ContinueOnError)
			fs.SetOutput(stderr)
			realm := fs.String("realm", "", "filter to one realm")
			forPath := fs.String("for", "", "filter to one absolute file path")
			pathFlag := fs.String("path", "", "alias for --for")
			openOnly := fs.Bool("open", false, "only files with open review threads")
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(rvArgs); err != nil {
				return err
			}
			targetPath := *forPath
			if targetPath == "" {
				targetPath = *pathFlag
			}
			q := url.Values{}
			if *realm != "" {
				q.Set("realm", *realm)
			}
			if targetPath != "" {
				q.Set("path", targetPath)
			}
			if *openOnly {
				q.Set("open", "1")
			}
			endpoint := "/api/agent/v1/reviews"
			if encoded := q.Encode(); encoded != "" {
				endpoint += "?" + encoded
			}
			status, body, err := client.do(ctx, http.MethodGet, endpoint, nil, nil)
			if err != nil {
				return err
			}
			if status != http.StatusOK {
				return fmt.Errorf("review list failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if *subJSON {
				_, _ = stdout.Write(body)
				return nil
			}
			var res struct {
				Items []struct {
					Realm         string `json:"realm"`
					CanonicalPath string `json:"canonical_path"`
					Revision      uint64 `json:"revision"`
					OpenCount     int    `json:"open_count"`
					ResolvedCount int    `json:"resolved_count"`
					UpdatedAt     string `json:"updated_at"`
				} `json:"items"`
				Partial bool     `json:"partial"`
				Errors  []string `json:"errors"`
			}
			if err := json.Unmarshal(body, &res); err != nil {
				return err
			}
			for _, item := range res.Items {
				fmt.Fprintf(stdout, "%s  r%d  open=%d resolved=%d  %s\n", item.Realm, item.Revision, item.OpenCount, item.ResolvedCount, item.CanonicalPath)
			}
			if res.Partial || len(res.Errors) > 0 {
				for _, e := range res.Errors {
					fmt.Fprintf(stderr, "warning: %s\n", e)
				}
				return fmt.Errorf("review list returned partial results (%d warning(s))", max(1, len(res.Errors)))
			}
			if len(res.Items) == 0 {
				fmt.Fprintln(stdout, "no review threads")
				return nil
			}
			return nil

		case "show":
			fs := flag.NewFlagSet("review show", flag.ContinueOnError)
			fs.SetOutput(stderr)
			realm := fs.String("realm", "", "realm name (auto-detected if omitted)")
			filePath := fs.String("path", "", "absolute path of reviewed file")
			format := fs.String("format", "md", "output format: md, json, or critic")
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			pos, err := parseInterspersedFlags(fs, rvArgs)
			if err != nil {
				return err
			}
			target := *filePath
			if target == "" && len(pos) == 1 {
				target = pos[0]
			}
			if target == "" {
				return errors.New("usage: persea-terminal agent review show --path <abs-path> [--realm <r>] [--format md|json|critic]")
			}
			q := url.Values{}
			q.Set("path", target)
			if *realm != "" {
				q.Set("realm", *realm)
			}
			if *format == "critic" {
				q.Set("format", "critic")
			}
			status, body, err := client.do(ctx, http.MethodGet, "/api/agent/v1/reviews/doc?"+q.Encode(), nil, nil)
			if err != nil {
				return err
			}
			if status != http.StatusOK {
				return fmt.Errorf("review show failed (HTTP %d): %s", status, strings.TrimSpace(string(body)))
			}
			if *subJSON || *format == "json" {
				_, _ = stdout.Write(body)
				return nil
			}
			var res struct {
				ReviewMD     string `json:"review_md"`
				CriticMD     string `json:"critic_md"`
				CriticReason string `json:"critic_reason"`
				Document     *struct {
					Threads []any `json:"threads"`
				} `json:"document"`
			}
			if err := json.Unmarshal(body, &res); err != nil {
				return err
			}
			if *format == "critic" {
				if res.CriticMD != "" {
					fmt.Fprint(stdout, res.CriticMD)
					return nil
				}
				return fmt.Errorf("critic export unavailable: %s", res.CriticReason)
			}
			if res.ReviewMD == "" {
				fmt.Fprintln(stdout, "no review threads for this file")
				return nil
			}
			fmt.Fprint(stdout, res.ReviewMD)
			return nil

		case "reply", "resolve", "reopen":
			fs := flag.NewFlagSet("review "+action, flag.ContinueOnError)
			fs.SetOutput(stderr)
			realm := fs.String("realm", "", "realm name (auto-detected if omitted)")
			filePath := fs.String("path", "", "absolute path of reviewed file")
			threadID := fs.String("thread", "", "thread ID (e.g. c_a1b2c3d4)")
			bodyText := fs.String("body", "", "reply or resolution note text")
			useStdin := fs.Bool("stdin", false, "read body text from stdin")
			name := fs.String("name", client.agentID, "agent display label")
			rev := fs.Uint64("revision", 0, "optional expected review revision")
			opID := fs.String("op-id", "", "optional idempotency key")
			subJSON := fs.Bool("json", *jsonOut, "output raw JSON")
			if err := fs.Parse(rvArgs); err != nil {
				return err
			}
			msgBody := *bodyText
			if *useStdin {
				rawIn, rerr := io.ReadAll(io.LimitReader(os.Stdin, 32*1024))
				if rerr != nil {
					return rerr
				}
				msgBody = string(rawIn)
			}
			if *filePath == "" || *threadID == "" || (action == "reply" && strings.TrimSpace(msgBody) == "") {
				return fmt.Errorf("usage: persea-terminal agent review %s --path <abs-path> --thread <id> [--body <text> | --stdin] [--realm <r>]", action)
			}
			payload := map[string]any{
				"path":         *filePath,
				"thread_id":    *threadID,
				"body":         msgBody,
				"display_name": *name,
			}
			if *realm != "" {
				payload["realm"] = *realm
			}
			if *rev > 0 {
				payload["expected_revision"] = *rev
			}
			if *opID != "" {
				payload["op_id"] = *opID
			}
			status, respBody, err := client.do(ctx, http.MethodPost, "/api/agent/v1/reviews/"+action, payload, nil)
			if err != nil {
				return err
			}
			if *subJSON {
				_, _ = stdout.Write(respBody)
			}
			if status != http.StatusOK {
				return fmt.Errorf("review %s failed (HTTP %d): %s", action, status, strings.TrimSpace(string(respBody)))
			}
			if !*subJSON {
				fmt.Fprintf(stdout, "%s %s\n", action, *threadID)
			}
			return nil

		default:
			return fmt.Errorf("unknown review action %q (use list, show, reply, resolve, or reopen)", action)
		}

	default:
		return fmt.Errorf("unknown agent subcommand %q", sub)
	}
}
