// Minimal OpenCode plugin that publishes live session occupancy to
// Persea Terminal's pane-scoped @persea_agent tmux option.
//
// Install by symlinking or copying into ~/.config/opencode/plugins/.

import { execFile } from "node:child_process";

const BIN = process.env.PERSEA_TERMINAL_BIN || "persea-terminal";

// Serialize invocations so rapid OpenCode lifecycle events never race out of order.
let markChain = Promise.resolve();

function enqueueMark(args) {
  if (!process.env.TMUX || !process.env.TMUX_PANE) return;
  const full = ["agent", "mark", "--pid", String(process.pid), "--quiet", ...args];
  markChain = markChain.then(
    () =>
      new Promise((resolve) => {
        try {
          const child = execFile(BIN, full, { timeout: 2000 }, () => resolve());
          child.unref?.();
        } catch {
          resolve();
        }
      }),
  );
}

export const PerseaTerminalAgentPlugin = async ({ directory }) => {
  const launchCwd = typeof directory === "string" && directory.length > 0 ? directory : process.cwd();
  let primarySessionId = "";

  return {
    event: async ({ event }) => {
      if (!event || typeof event.type !== "string") return;
      const props = event.properties || {};

      // Ignore child/sub-agent sessions so sub-agents spawned inside OpenCode
      // never overwrite the interactive primary conversation identity.
      if (props.info?.parentID || props.parentID) {
        return;
      }

      const incomingId = props.sessionID || props.sessionId || props.info?.id || "";

      switch (event.type) {
        case "session.created": {
          if (incomingId) primarySessionId = incomingId;
          const title = typeof props.info?.title === "string" ? props.info.title : "";
          const args = ["--kind", "opencode", "--state", "idle", "--cwd", launchCwd];
          if (primarySessionId) args.push("--id", primarySessionId);
          if (title) args.push("--title", title);
          enqueueMark(args);
          break;
        }
        case "session.idle": {
          const sid = incomingId || primarySessionId;
          if (!sid || (primarySessionId && sid !== primarySessionId)) return;
          const args = ["--kind", "opencode", "--state", "idle", "--update-only", "--id", sid];
          enqueueMark(args);
          break;
        }
        case "session.status": {
          const sid = incomingId || primarySessionId;
          if (!sid) return;
          if (!primarySessionId) primarySessionId = sid;
          if (sid !== primarySessionId) return;
          const statusType = props.status?.type || "";
          const state =
            statusType === "busy" || statusType === "retry"
              ? "working"
              : statusType === "idle"
                ? "idle"
                : "";
          if (!state) return;
          const args = ["--kind", "opencode", "--state", state, "--cwd", launchCwd, "--id", sid];
          enqueueMark(args);
          break;
        }
        case "permission.asked": {
          const sid = incomingId || primarySessionId;
          if (!sid || (primarySessionId && sid !== primarySessionId)) return;
          enqueueMark(["--kind", "opencode", "--state", "attention", "--update-only", "--id", sid]);
          break;
        }
        case "session.deleted": {
          const sid = incomingId || primarySessionId;
          if (!sid || (primarySessionId && sid !== primarySessionId)) return;
          enqueueMark(["--clear", "--id", sid]);
          if (sid === primarySessionId) primarySessionId = "";
          break;
        }
        default:
          break;
      }
    },
  };
};
