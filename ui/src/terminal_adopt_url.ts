// Handle-free terminal arrival URL constructor.
//
// Authored once here and re-exported by dashboard.ts so every link surface
// (Dashboard rows, Session Switcher rows, Read-only / Take control links)
// constructs identical handle-free URLs without creating circular imports.
import { readScrollbackRows, readTerminalScrollbackRowsWithFallback, type ScrollbackRows } from "./scrollback_preferences";
import { sessionScopeIdentity } from "./session_memory";
import { stableSessionPreferenceKey } from "./terminal_font_preferences";

export type TerminalLinkSession = Readonly<{
  realm?: string;
  server?: string;
  ephemeral?: boolean;
  name: string;
  draftScope: string;
  aliases: readonly Readonly<{ displayAlias: string }>[];
}>;

export function unifiedAdoptURL(
  base: string,
  session: TerminalLinkSession,
  history: ScrollbackRows = readScrollbackRows(),
  mode: "observe" | "control" = "control",
): string {
  const url = new URL("/terminal", base);
  url.search = new URLSearchParams({ engine: "unified-dev" }).toString();
  let prefScope: string | undefined;
  if (!session.ephemeral) {
    if (session.realm && session.server) {
      prefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
    } else {
      const decoded = sessionScopeIdentity(session.draftScope);
      if (decoded) prefScope = stableSessionPreferenceKey(decoded.realm, decoded.server, session.name);
    }
  }
  const fragment = new URLSearchParams({
    engine: "unified-dev",
    adopt: "1",
    ...(mode === "observe" ? { mode: "observe" } : {}),
    history: String(readTerminalScrollbackRowsWithFallback(prefScope, session.draftScope, history)),
    name: session.name,
    ...(session.aliases.length ? { alias: session.aliases[0].displayAlias } : {}),
    draft_scope: session.draftScope,
  });
  url.hash = fragment.toString();
  return url.toString();
}
