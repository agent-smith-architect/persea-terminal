import "./dashboard.css";
import "./workspace_dashboard_overlay.css";
import { coordinatorFor } from "./dictation_controller";
import { Dashboard, type DashboardHost, type DashboardInventory, type DashboardOpenTarget, type DashboardSession, type WorkspaceSwitchOutcome } from "./dashboard";
export type { DashboardOpenTarget } from "./dashboard";
import type { AgentInsertTarget, AgentRefInsertResult } from "./agent_row";
import type { OperatorPreferencesService } from "./operator_preferences";
import type { EphemeralAgentLaunchOutcome, EphemeralAgentLaunchRequest } from "./quick_shell_drawer";
import type { SnippetService } from "./snippet_client";
import type { WorkspaceAPI, WorkspaceRecord } from "./workspace_api";

export type WorkspaceDashboardOverlayOptions = Readonly<{
  win: Window;
  styleNonce: string;
  headerEl: () => HTMLElement | undefined;
  inertTarget: () => HTMLElement | undefined;
  workspaceAPI: WorkspaceAPI;
  preferences: OperatorPreferencesService;
  snippets: SnippetService;
  readInventory: (force?: boolean) => Promise<DashboardInventory>;
  activeWorkspaceId: () => string | undefined;
  activeWorkspaceName: () => string | undefined;
  activeWorkspaceSaveLabel: () => string | undefined;
  activeSessionScopes: () => ReadonlySet<string>;
  activeSessionLeafOrder?: () => readonly string[];
  quickShellScope?: () => string | undefined;
  listedQuickShell?: (draftScope: string) => Readonly<{ workspaceScope?: string }> | undefined;
  canAddSessionPane: (session: DashboardSession) => boolean;
  onOpenWorkspace: (record: WorkspaceRecord) => Promise<WorkspaceSwitchOutcome>;
  onEditActiveWorkspace: () => void;
  onFocusActiveSession: (session: DashboardSession, beforeFocus?: () => void) => boolean;
  onAddSessionPane: (session: DashboardSession) => boolean;
  activeRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
  insertDisabledTitle?: () => string | undefined;
  onInsertReference?: (text: string, session?: DashboardSession, beforeFocus?: () => void, expectedScope?: string) => AgentRefInsertResult;
  onStageForkCommand?: (command: string, targetRealm?: string, beforeFocus?: () => void) => Promise<"staged" | "unavailable" | "failed">;
  onFocusQuickShell?: (draftScope: string, opts?: Readonly<{ openKeep?: boolean }>, beforeFocus?: () => void) => Promise<boolean>;
  onLaunchEphemeralAgent?: (req: EphemeralAgentLaunchRequest, beforeFocus?: () => void) => Promise<EphemeralAgentLaunchOutcome>;
  onWorkspacesMutated?: (records: readonly WorkspaceRecord[]) => void;
  onStateChange?: (open: boolean) => void;
  onRestoreFocus?: (reason: "escape" | "scrim" | "close" | "toggle" | "action") => void;
}>;

type PopoverElement = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

/**
 * Top-layer Workspace Dashboard overlay (`popover="manual"`) positioned below
 * the workspace header so the header stays interactive while the terminal grid
 * underneath remains live, untouched, and `inert` only for pointer/focus safety.
 */
export class WorkspaceDashboardOverlay {
  private readonly win: Window;
  private readonly popover: PopoverElement;
  private readonly scrim: HTMLDivElement;
  private readonly sheet: HTMLDivElement;
  private readonly dashboardRoot: HTMLDivElement;
  private readonly topStyleEl: HTMLStyleElement;
  private dashboard?: Dashboard;
  private opened = false;
  private disposed = false;
  private lastTopPx = -1;
  private headerObserver?: ResizeObserver;
  private scrimPointerDown = false;
  private readonly onResize = (): void => { if (this.opened) this.syncTopOffset(); };
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.opened || this.disposed || !event.isTrusted || event.defaultPrevented) return;
    if (event.key !== "Escape") return;
    if (this.win.document.querySelector("dialog[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.dashboard?.handleOverlayEscape()) return;
    this.close("escape");
  };

  constructor(private readonly options: WorkspaceDashboardOverlayOptions) {
    this.win = options.win;
    const doc = this.win.document;
    this.topStyleEl = doc.createElement("style");
    this.topStyleEl.setAttribute("nonce", options.styleNonce);
    this.topStyleEl.dataset.wsDashboardOverlayStyle = "true";
    doc.head.append(this.topStyleEl);

    this.popover = doc.createElement("div") as PopoverElement;
    this.popover.className = "ws-dashboard-overlay";
    this.popover.setAttribute("popover", "manual");
    this.popover.setAttribute("role", "dialog");
    this.popover.setAttribute("aria-label", "Dashboard");
    this.popover.dataset.open = "false";

    this.scrim = doc.createElement("div");
    this.scrim.className = "ws-dashboard-overlay__scrim";
    this.scrim.addEventListener("pointerdown", (event) => {
      this.scrimPointerDown = event.target === this.scrim;
    });
    this.scrim.addEventListener("click", (event) => {
      const dismiss = this.scrimPointerDown && event.target === this.scrim;
      this.scrimPointerDown = false;
      if (!dismiss || !event.isTrusted) return;
      if (this.win.document.querySelector("dialog[open]")) return;
      this.close("scrim");
    });

    this.sheet = doc.createElement("div");
    this.sheet.className = "ws-dashboard-overlay__sheet";
    this.dashboardRoot = doc.createElement("div");
    this.dashboardRoot.className = "ws-dashboard-overlay__content";
    this.sheet.append(this.dashboardRoot);
    this.scrim.append(this.sheet);
    this.popover.append(this.scrim);
    doc.body.append(this.popover);

    this.win.addEventListener("resize", this.onResize, { passive: true });
    doc.addEventListener("keydown", this.onKeyDown, true);
  }

  get isOpen(): boolean {
    return this.opened && !this.disposed;
  }

  get element(): HTMLElement {
    return this.popover;
  }

  containsNode(node: Node | null): boolean {
    return node !== null && this.popover.contains(node);
  }

  syncContext(): void {
    if (this.disposed) return;
    this.syncTheme();
    if (this.opened) this.syncTopOffset();
    this.dashboard?.syncOverlayContext();
  }

  open(target?: DashboardOpenTarget): void {
    if (this.disposed) return;
    if (this.opened) {
      if (target) {
        this.dashboard?.navigateToSection(target);
        this.win.queueMicrotask(() => {
          if (this.opened && !this.disposed) this.dashboard?.focusOverlayEntry();
        });
      }
      return;
    }
    this.opened = true;
    this.syncTheme();
    this.syncTopOffset();
    this.installHeaderObserver();
    coordinatorFor(this.win.document).cancel();
    this.setUnderlyingInert(true);

    const firstMount = this.dashboard === undefined;
    if (!this.dashboard) {
      const host: DashboardHost = Object.freeze({
        kind: "overlay",
        workspaceAPI: this.options.workspaceAPI,
        preferences: this.options.preferences,
        snippets: this.options.snippets,
        readInventory: this.options.readInventory,
        activeWorkspaceId: this.options.activeWorkspaceId,
        activeWorkspaceName: this.options.activeWorkspaceName,
        activeWorkspaceSaveLabel: this.options.activeWorkspaceSaveLabel,
        activeSessionScopes: this.options.activeSessionScopes,
        ...(this.options.activeSessionLeafOrder ? { activeSessionLeafOrder: this.options.activeSessionLeafOrder } : {}),
        ...(this.options.quickShellScope ? { quickShellScope: this.options.quickShellScope } : {}),
        ...(this.options.listedQuickShell ? { listedQuickShell: this.options.listedQuickShell } : {}),
        canAddSessionPane: this.options.canAddSessionPane,
        onClose: () => this.close("close"),
        onOpenWorkspace: this.options.onOpenWorkspace,
        onEditActiveWorkspace: () => {
          this.close("action", false);
          this.options.onEditActiveWorkspace();
        },
        onFocusActiveSession: (session: DashboardSession) => {
          let closed = false;
          const ok = this.options.onFocusActiveSession(session, () => {
            closed = true;
            this.close("action", false);
          });
          if (ok && !closed) this.close("action", false);
          return ok;
        },
        onAddSessionPane: (session: DashboardSession) => {
          const ok = this.options.onAddSessionPane(session);
          if (ok) this.close("action", false);
          return ok;
        },
        ...(this.options.activeRealm ? { activeRealm: this.options.activeRealm } : {}),
        ...(this.options.getInsertTarget ? { getInsertTarget: this.options.getInsertTarget } : {}),
        ...(this.options.insertDisabledTitle ? { insertDisabledTitle: this.options.insertDisabledTitle } : {}),
        ...(this.options.onInsertReference
          ? {
            onInsertReference: (text: string, session?: DashboardSession, beforeFocus?: () => void, expectedScope?: string) => {
              // Remove overlay inertness via beforeFocus BEFORE Composer calls
              // textarea.focus() so Chromium & WebKit actually grant focus.
              return this.options.onInsertReference!(text, session, () => {
                this.close("action", false);
                beforeFocus?.();
              }, expectedScope);
            },
          }
          : {}),
        ...(this.options.onStageForkCommand
          ? {
            onStageForkCommand: (command: string, targetRealm?: string) =>
              this.options.onStageForkCommand!(command, targetRealm, () => {
                this.close("action", false);
              }),
          }
          : {}),
        ...(this.options.onFocusQuickShell
          ? {
            onFocusQuickShell: (draftScope: string, opts?: Readonly<{ openKeep?: boolean }>) =>
              this.options.onFocusQuickShell!(draftScope, opts, () => {
                this.close("action", false);
              }),
          }
          : {}),
        ...(this.options.onLaunchEphemeralAgent
          ? {
            onLaunchEphemeralAgent: (req: EphemeralAgentLaunchRequest) =>
              this.options.onLaunchEphemeralAgent!(req, () => {
                this.close("action", false);
              }),
          }
          : {}),
        onWorkspacesMutated: this.options.onWorkspacesMutated,
      });
      this.dashboard = new Dashboard(this.dashboardRoot, undefined, this.options.preferences, host);
      this.dashboard.mount();
    }

    this.popover.dataset.open = "true";
    try {
      if (typeof this.popover.showPopover === "function" && !this.popover.matches(":popover-open")) {
        this.popover.showPopover();
      }
    } catch {
      /* fallback relies on [data-open="true"] fixed overlay styling */
    }
    if (!firstMount) {
      this.dashboard.resume();
    } else {
      this.dashboard.syncOverlayContext();
    }
    if (target) {
      this.dashboard.navigateToSection(target);
    }
    this.options.onStateChange?.(true);
    this.win.queueMicrotask(() => {
      if (this.opened && !this.disposed) this.dashboard?.focusOverlayEntry();
    });
  }

  close(reason: "escape" | "scrim" | "close" | "toggle" | "action" = "close", restoreFocus = true): void {
    if (this.disposed || !this.opened) return;
    this.opened = false;
    this.scrimPointerDown = false;
    this.headerObserver?.disconnect();
    this.headerObserver = undefined;
    this.dashboard?.suspend();
    this.popover.dataset.open = "false";
    try {
      if (typeof this.popover.hidePopover === "function" && this.popover.matches(":popover-open")) {
        this.popover.hidePopover();
      }
    } catch {
      /* already closed or popover API unavailable */
    }
    this.setUnderlyingInert(false);
    this.options.onStateChange?.(false);
    if (restoreFocus) this.options.onRestoreFocus?.(reason);
  }

  toggle(): void {
    if (this.opened) this.close("toggle");
    else this.open();
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.opened) this.close("close", false);
    this.disposed = true;
    this.win.removeEventListener("resize", this.onResize);
    this.win.document.removeEventListener("keydown", this.onKeyDown, true);
    this.headerObserver?.disconnect();
    this.headerObserver = undefined;
    this.dashboard?.destroy();
    this.dashboard = undefined;
    this.popover.remove();
    this.topStyleEl.remove();
  }

  private setUnderlyingInert(inert: boolean): void {
    const target = this.options.inertTarget();
    if (!target) return;
    if (inert) {
      target.setAttribute("inert", "");
      target.setAttribute("aria-hidden", "true");
    } else {
      target.removeAttribute("inert");
      target.removeAttribute("aria-hidden");
    }
  }

  private syncTheme(): void {
    const theme = this.win.document.body?.dataset.wsTheme;
    if (theme) this.popover.dataset.wsTheme = theme;
    else delete this.popover.dataset.wsTheme;
  }

  private syncTopOffset(): void {
    const header = this.options.headerEl();
    const bottom = header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 36;
    if (bottom === this.lastTopPx) return;
    this.lastTopPx = bottom;
    this.topStyleEl.textContent = `.ws-dashboard-overlay { --ws-overlay-top: ${bottom}px; }`;
  }

  private installHeaderObserver(): void {
    this.headerObserver?.disconnect();
    const header = this.options.headerEl();
    if (!header || typeof ResizeObserver === "undefined") return;
    this.headerObserver = new ResizeObserver(() => {
      if (this.opened && !this.disposed) this.syncTopOffset();
    });
    this.headerObserver.observe(header);
  }
}
