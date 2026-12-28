package frontdoor

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

// inventoryBroker answers hello with caps and inventory with one server, and
// reports the mode of each inventory request.
func inventoryBroker(t *testing.T, caps []string, answer func(mode string) proto.ServerInventory) (string, <-chan string) {
	t.Helper()
	socket := filepath.Join(shortTestDir(t), "broker.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	modes := make(chan string, 8)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				for {
					frame, err := proto.ReadFrame(conn)
					if err != nil || frame.Type != proto.FrameControl {
						return
					}
					ctrl, err := proto.DecodeControl(frame.Payload)
					if err != nil {
						return
					}
					switch ctrl.Type {
					case "hello":
						_ = writeControl(conn, proto.Control{Type: "hello_ok", V: 1, Capabilities: caps})
					case "inventory":
						modes <- ctrl.Mode
						_ = writeControl(conn, proto.Control{Type: "inventory_ok", Servers: []proto.ServerInventory{answer(ctrl.Mode)}})
					default:
						return
					}
				}
			}()
		}
	}()
	return socket, modes
}

func TestInventoryListsEphemeralAgentsApartFromSessions(t *testing.T) {
	const scope = "ws:0123456789abcdef0123456789abcdef"
	running := func(kind, id string) *proto.AgentOccupant {
		return &proto.AgentOccupant{Kind: kind, ID: id, State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported}
	}
	witness := func(pane string, pid int) *proto.AgentWitness {
		return &proto.AgentWitness{PaneID: pane, MarkerGen: "gen-" + strings.TrimPrefix(pane, "%"), Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceHook, ProcessPID: pid, ProcessStart: 9001, ReadEligible: true}
	}
	foreign := ephemeralTestAuthority("r", "s", "$8")
	foreign.Realm = "other"
	v2 := []string{proto.BrokerCapabilityAgentWitness, proto.BrokerCapabilityAgentWitnessV2}

	for _, tc := range []struct {
		name, wantMode, wantScope string
		caps                      []string
	}{
		{"current broker", proto.BrokerCapabilityAgentWitnessV3, scope, append(append([]string{}, v2...), proto.BrokerCapabilityAgentWitnessV3)},
		{"shell without a workspace", proto.BrokerCapabilityAgentWitnessV3, "", append(append([]string{}, v2...), proto.BrokerCapabilityAgentWitnessV3)},
		{"broker before scopes", proto.BrokerCapabilityAgentWitnessV2, "", v2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			socket, modes := inventoryBroker(t, tc.caps, func(mode string) proto.ServerInventory {
				agentShell := proto.Session{
					Authority: ephemeralTestAuthority("r", "s", "$2"), Name: "persea-ephem-0123456789abcdef", OutputActivity: 1700000500,
					PaneCommand: "claude", PanePath: "/srv/project", Agent: running("claude", "quick-1"), AgentWitness: witness("%2", 502),
				}
				if mode == proto.BrokerCapabilityAgentWitnessV3 {
					agentShell.WorkspaceScope = tc.wantScope
				}
				return proto.ServerInventory{
					Label: "s", Status: "ok", CanCreateEphemeral: true,
					Sessions: []proto.Session{{Authority: ephemeralTestAuthority("r", "s", "$1"), Name: "api", Agent: running("codex", "normal-1"), AgentWitness: witness("%1", 501)}},
					EphemeralSessions: []proto.Session{
						agentShell,
						{Authority: ephemeralTestAuthority("r", "s", "$3"), Name: "persea-ephem-1123456789abcdef", PaneCommand: "bash"},
						{Authority: foreign, Name: "persea-ephem-2123456789abcdef", Agent: running("claude", "foreign-1")},
					},
				}
			})
			state := filepath.Join(shortTestDir(t), "state")
			if err := os.Mkdir(state, 0o700); err != nil {
				t.Fatal(err)
			}
			srv := newServer(config.Front{
				Realms:           []config.Realm{{Name: "r", Socket: socket, BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true}},
				HandleTTLSeconds: 60, HandleCapacity: 3,
				AliasStorePath: filepath.Join(state, "aliases.json"),
			}, ".", "127.0.0.1:8080")
			t.Cleanup(func() { srv.agentRegistry.close() })

			response := httptest.NewRecorder()
			srv.inventory(response, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/inventory", nil))
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d: %s", response.Code, response.Body.String())
			}
			if mode := <-modes; mode != tc.wantMode {
				t.Fatalf("inventory mode = %q, want %q", mode, tc.wantMode)
			}
			var body struct {
				Realms []struct {
					Servers []struct {
						Sessions        []map[string]any `json:"sessions"`
						EphemeralAgents []map[string]any `json:"ephemeral_agents"`
					} `json:"servers"`
				} `json:"realms"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			server := body.Realms[0].Servers[0]
			// The capacity of three handles fits exactly one session, so an
			// ephemeral agent that took a handle would push it out.
			if len(server.Sessions) != 1 || server.Sessions[0]["name"] != "api" {
				t.Fatalf("sessions = %+v, want only the ordinary one", server.Sessions)
			}
			if len(server.EphemeralAgents) != 1 {
				t.Fatalf("ephemeral_agents = %+v, want only the shell that runs an agent here", server.EphemeralAgents)
			}
			row := server.EphemeralAgents[0]
			gotScope, _ := row["workspace_scope"].(string)
			// "No workspace" and "the broker does not say" must not look alike.
			if known := tc.wantMode == proto.BrokerCapabilityAgentWitnessV3; row["workspace_scope_known"] != known {
				t.Fatalf("workspace_scope_known = %v, want %v: %+v", row["workspace_scope_known"], known, row)
			}
			if row["session_id"] != "$2" || row["pane_path"] != "/srv/project" || gotScope != tc.wantScope {
				t.Fatalf("ephemeral agent = %+v, want scope %q", row, tc.wantScope)
			}
			for _, key := range []string{"handle", "handles"} {
				if _, ok := row[key]; ok {
					t.Fatalf("an ephemeral agent must carry no %s: %+v", key, row)
				}
			}
			occupant, _ := row["agent"].(map[string]any)
			if handle, _ := occupant["handle"].(string); !strings.HasPrefix(handle, "ag_") {
				t.Fatalf("the agent is not linked to its registry record: %+v", occupant)
			}
		})
	}
}
