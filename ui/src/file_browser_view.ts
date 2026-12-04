import { boundedFetch } from "./bounded_fetch";
import { renderSafeMarkdown } from "./markdown_render";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import "./file_browser.css";

const REALM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type FileRoot = Readonly<{
  label: string;
  path: string;
}>;

export type FileStat = Readonly<{
  root_label: string;
  root_path: string;
  path: string;
  rel_path: string;
  name: string;
  kind: "file" | "dir";
  size: number;
  mod_time?: string;
}>;

export type FileListEntry = Readonly<{
  name: string;
  path: string;
  kind: "file" | "dir" | "other";
  size: number;
  mod_time?: string;
}>;

export type FileListPayload = Readonly<{
  root_label: string;
  root_path: string;
  path: string;
  parent_path?: string;
  truncated: boolean;
  entries: readonly FileListEntry[];
}>;

export type FileLocation = Readonly<{
  realm: string;
  path?: string;
  line?: number;
  endLine?: number;
}>;

export type FileBrowserViewOptions = Readonly<{
  realms: readonly string[];
  mode: "page" | "drawer";
  initial?: FileLocation;
  win?: Window;
  fetch?: typeof boundedFetch;
  onLocationChanged?: (loc: FileLocation) => void;
  onToast?: (message: string) => void;
}>;

export function buildFileViewerUrl(realm: string, filePath?: string, line?: number, endLine?: number): string {
  const params = new URLSearchParams();
  if (REALM_RE.test(realm)) params.set("realm", realm);
  if (filePath) params.set("path", filePath);
  const qs = params.toString();
  let hash = "";
  if (line && Number.isSafeInteger(line) && line >= 1) {
    hash = endLine && Number.isSafeInteger(endLine) && endLine > line ? `#L${line}-L${endLine}` : `#L${line}`;
  }
  return `/file${qs ? `?${qs}` : ""}${hash}`;
}

export function buildFileRawUrl(
  realm: string,
  filePath: string,
  opts?: Readonly<{ download?: boolean; inlineText?: boolean }>,
): string {
  const params = new URLSearchParams();
  params.set("realm", realm);
  params.set("path", filePath);
  if (opts?.download) params.set("download", "1");
  if (opts?.inlineText) params.set("inline_text", "1");
  return `/api/files/raw?${params.toString()}`;
}

export function parseFileLineHash(hash: string | undefined): Readonly<{ start: number; end: number }> | undefined {
  if (!hash) return undefined;
  const cleaned = hash.replace(/^#/, "").trim();
  const match = /^L([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?$/i.exec(cleaned);
  if (!match) return undefined;
  const start = Number(match[1]);
  const rawEnd = match[2] ? Number(match[2]) : start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 1) return undefined;
  return Object.freeze({ start, end: Math.max(start, rawEnd) });
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i]!;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function isMarkdownFilename(name: string): boolean {
  return /\.(?:md|markdown|mdown|mkd)$/i.test(name);
}

export function breadcrumbSegments(
  rootLabel: string,
  rootPath: string,
  currentPath: string,
): readonly Readonly<{ label: string; path: string }>[] {
  const cleanRoot = rootPath.replace(/\/+$/, "") || "/";
  const cleanCur = currentPath.replace(/\/+$/, "") || "/";
  const out: Array<Readonly<{ label: string; path: string }>> = [
    Object.freeze({ label: rootLabel, path: cleanRoot }),
  ];
  if (cleanCur === cleanRoot || !cleanCur.startsWith(`${cleanRoot}/`)) {
    return Object.freeze(out);
  }
  const rel = cleanCur.slice(cleanRoot.length + 1);
  let acc = cleanRoot;
  for (const part of rel.split("/")) {
    if (!part) continue;
    acc = `${acc}/${part}`;
    out.push(Object.freeze({ label: part, path: acc }));
  }
  return Object.freeze(out);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatModTime(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return iso.slice(0, 10);
}

/**
 * Reusable, CSP-clean file preview & lightweight directory browser component.
 * Mounted both by the standalone `/file` page and by the non-disturbing
 * overlay drawer inside Terminal and Workspace views.
 */
export class FileBrowserView {
  readonly element: HTMLDivElement;
  readonly headerActionsSlot: HTMLDivElement;

  private readonly win: Window;
  private readonly fetchImpl: typeof boundedFetch;
  private readonly realms: readonly string[];
  private readonly realmSelect?: HTMLSelectElement;
  private readonly realmBadge?: HTMLSpanElement;
  private readonly breadcrumb: HTMLElement;
  private readonly copyPathBtn: HTMLButtonElement;
  private readonly copyContentBtn: HTMLButtonElement;
  private readonly downloadLink: HTMLAnchorElement;
  private readonly mdToggleBtn: HTMLButtonElement;
  private readonly statusBanner: HTMLDivElement;
  private readonly body: HTMLDivElement;

  private activeRealm: string;
  private activePath = "";
  private activeLine?: number;
  private activeEndLine?: number;
  private activePreviewText?: string;
  private activeTextTruncated = false;
  private activeMarkdown = false;
  private renderMarkdown = true;
  private rootsCache = new Map<string, readonly FileRoot[]>();
  private requestSeq = 0;
  private abortController?: AbortController;
  private disposed = false;

  constructor(private readonly options: FileBrowserViewOptions) {
    this.win = options.win ?? window;
    this.fetchImpl = options.fetch ?? boundedFetch;
    this.realms = options.realms.filter((r) => REALM_RE.test(r));
    this.activeRealm = options.initial?.realm && this.realms.includes(options.initial.realm)
      ? options.initial.realm
      : (this.realms[0] ?? "");

    const rootEl = el("div", `persea-fb persea-fb--${options.mode}`);

    // Top bar: navigation + realm picker + custom drawer slot
    const topBar = el("header", "persea-fb__top");
    const leftGroup = el("div", "persea-fb__left");
    if (options.mode === "page") {
      const home = el("a", "persea-fb__home", "← Dashboard");
      home.href = "/";
      leftGroup.append(home);
    }
    if (this.realms.length > 1) {
      const select = document.createElement("select");
      select.className = "persea-fb__realm-select";
      select.setAttribute("aria-label", "File browser realm");
      for (const r of this.realms) {
        const opt = document.createElement("option");
        opt.value = r;
        opt.textContent = r;
        select.append(opt);
      }
      select.value = this.activeRealm;
      select.addEventListener("change", () => {
        void this.open({ realm: select.value });
      });
      this.realmSelect = select;
      leftGroup.append(select);
    } else if (this.activeRealm) {
      const badge = el("span", "persea-fb__realm-badge", this.activeRealm);
      this.realmBadge = badge;
      leftGroup.append(badge);
    }

    const rootsBtn = el("button", "persea-fb__btn", "Roots");
    rootsBtn.type = "button";
    rootsBtn.title = "Show configured root directories";
    rootsBtn.addEventListener("click", () => {
      if (this.activeRealm) void this.open({ realm: this.activeRealm });
    });
    leftGroup.append(rootsBtn);

    const headerActionsSlot = el("div", "persea-fb__slot");
    topBar.append(leftGroup, headerActionsSlot);

    // Secondary path & actions bar
    const subBar = el("div", "persea-fb__sub");
    const breadcrumb = el("nav", "persea-fb__crumbs");
    breadcrumb.setAttribute("aria-label", "File path");

    const fileActions = el("div", "persea-fb__actions");
    const mdToggleBtn = el("button", "persea-fb__btn", "Raw");
    mdToggleBtn.type = "button";
    mdToggleBtn.hidden = true;
    mdToggleBtn.addEventListener("click", () => {
      this.renderMarkdown = !this.renderMarkdown;
      this.renderCurrentText();
    });

    const copyPathBtn = el("button", "persea-fb__btn", "Copy path");
    copyPathBtn.type = "button";
    copyPathBtn.disabled = true;
    copyPathBtn.addEventListener("click", () => {
      if (!this.activePath) return;
      void copyTextDeviceLocal(this.activePath).then((ok) => {
        this.notify(ok ? "Path copied to this device" : "Copy unavailable");
      });
    });

    const copyContentBtn = el("button", "persea-fb__btn", "Copy contents");
    copyContentBtn.type = "button";
    copyContentBtn.hidden = true;
    copyContentBtn.addEventListener("click", () => {
      if (this.activeTextTruncated || this.activePreviewText === undefined) return;
      void copyTextDeviceLocal(this.activePreviewText).then((ok) => {
        this.notify(ok ? "File contents copied" : "Copy unavailable");
      });
    });

    const downloadLink = el("a", "persea-fb__btn persea-fb__download", "Download");
    downloadLink.hidden = true;
    downloadLink.setAttribute("download", "");

    fileActions.append(mdToggleBtn, copyPathBtn, copyContentBtn, downloadLink);
    subBar.append(breadcrumb, fileActions);

    const statusBanner = el("div", "persea-fb__banner");
    statusBanner.hidden = true;

    const body = el("div", "persea-fb__body");
    body.tabIndex = 0;

    rootEl.append(topBar, subBar, statusBanner, body);

    this.element = rootEl;
    this.headerActionsSlot = headerActionsSlot;
    this.breadcrumb = breadcrumb;
    this.copyPathBtn = copyPathBtn;
    this.copyContentBtn = copyContentBtn;
    this.downloadLink = downloadLink;
    this.mdToggleBtn = mdToggleBtn;
    this.statusBanner = statusBanner;
    this.body = body;

    if (options.initial) {
      void this.open(options.initial);
    } else if (this.activeRealm) {
      void this.open({ realm: this.activeRealm });
    } else {
      this.renderEmpty("File browser is not enabled on any configured realm.");
    }
  }

  get currentLocation(): FileLocation {
    return Object.freeze({
      realm: this.activeRealm,
      ...(this.activePath ? { path: this.activePath } : {}),
      ...(this.activeLine ? { line: this.activeLine } : {}),
      ...(this.activeEndLine ? { endLine: this.activeEndLine } : {}),
    });
  }

  async open(target: FileLocation): Promise<void> {
    if (this.disposed) return;
    const seq = ++this.requestSeq;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;

    const realm = target.realm && this.realms.includes(target.realm)
      ? target.realm
      : (this.activeRealm || this.realms[0] || "");
    this.activeRealm = realm;
    if (this.realmSelect && realm) this.realmSelect.value = realm;
    if (this.realmBadge && realm) this.realmBadge.textContent = realm;

    this.activePath = target.path?.trim() ?? "";
    this.activeLine = target.line;
    this.activeEndLine = target.endLine;
    this.activePreviewText = undefined;
    this.activeTextTruncated = false;
    this.activeMarkdown = false;
    this.resetFileButtons();
    this.hideBanner();

    if (!realm) {
      this.renderEmpty("File browser is not enabled on any configured realm.");
      return;
    }

    this.options.onLocationChanged?.(this.currentLocation);

    if (!this.activePath) {
      this.renderRootsLoading();
      await this.loadAndRenderRoots(realm, seq, controller.signal);
      return;
    }

    this.copyPathBtn.disabled = false;
    this.body.replaceChildren(el("p", "persea-fb__loading", "Loading…"));

    try {
      const statResp = await this.fetchImpl(
        `/api/files/stat?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(this.activePath)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal },
      );
      if (this.isStale(seq)) return;
      if (!statResp.ok) {
        const errInfo = await this.readErrorBody(statResp);
        await this.renderErrorWithRoots(realm, errInfo.code, errInfo.error, seq, controller.signal);
        return;
      }
      const stat = (await statResp.json()) as FileStat;
      if (this.isStale(seq)) return;
      this.activePath = stat.path;
      this.renderBreadcrumbs(stat.root_label, stat.root_path, stat.path);
      this.options.onLocationChanged?.(this.currentLocation);

      if (stat.kind === "dir") {
        await this.loadDirectory(realm, stat.path, seq, controller.signal);
      } else {
        await this.loadFile(realm, stat, seq, controller.signal);
      }
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.renderEmpty("Could not load file metadata.");
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abortController?.abort();
    this.element.remove();
  }

  private isStale(seq: number): boolean {
    return this.disposed || seq !== this.requestSeq;
  }

  private notify(message: string): void {
    if (this.options.onToast) {
      this.options.onToast(message);
    } else {
      this.showBanner(message, "info");
      this.win.setTimeout(() => {
        if (!this.disposed && this.statusBanner.textContent === message) this.hideBanner();
      }, 2200);
    }
  }

  private resetFileButtons(): void {
    this.copyPathBtn.disabled = !this.activePath;
    this.copyContentBtn.hidden = true;
    this.copyContentBtn.disabled = true;
    this.copyContentBtn.title = "Copy full file contents to this device";
    this.downloadLink.hidden = true;
    this.mdToggleBtn.hidden = true;
  }

  private showBanner(text: string, tone: "info" | "warn" | "error" = "warn"): void {
    this.statusBanner.textContent = text;
    this.statusBanner.dataset.tone = tone;
    this.statusBanner.hidden = false;
  }

  private hideBanner(): void {
    this.statusBanner.hidden = true;
    this.statusBanner.textContent = "";
    delete this.statusBanner.dataset.tone;
  }

  private renderEmpty(message: string): void {
    this.breadcrumb.replaceChildren();
    this.body.replaceChildren(el("p", "persea-fb__empty", message));
  }

  private renderRootsLoading(): void {
    this.breadcrumb.replaceChildren(el("span", "persea-fb__crumb-current", "Configured roots"));
    this.body.replaceChildren(el("p", "persea-fb__loading", "Loading roots…"));
  }

  private renderBreadcrumbs(rootLabel: string, rootPath: string, currentPath: string): void {
    const segs = breadcrumbSegments(rootLabel, rootPath, currentPath);
    const nodes: Node[] = [];
    segs.forEach((seg, idx) => {
      if (idx > 0) nodes.push(el("span", "persea-fb__crumb-sep", "/"));
      if (idx === segs.length - 1) {
        nodes.push(el("span", "persea-fb__crumb-current", seg.label));
      } else {
        const btn = el("button", "persea-fb__crumb-btn", seg.label);
        btn.type = "button";
        btn.addEventListener("click", () => {
          void this.open({ realm: this.activeRealm, path: seg.path });
        });
        nodes.push(btn);
      }
    });
    this.breadcrumb.replaceChildren(...nodes);
  }

  private async fetchRoots(realm: string, signal: AbortSignal): Promise<readonly FileRoot[]> {
    const cached = this.rootsCache.get(realm);
    if (cached) return cached;
    const resp = await this.fetchImpl(`/api/files/roots?realm=${encodeURIComponent(realm)}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as { roots?: FileRoot[] };
    const list = Array.isArray(data.roots) ? Object.freeze(data.roots) : Object.freeze([]);
    this.rootsCache.set(realm, list);
    return list;
  }

  private async loadAndRenderRoots(realm: string, seq: number, signal: AbortSignal): Promise<void> {
    try {
      const roots = await this.fetchRoots(realm, signal);
      if (this.isStale(seq)) return;
      if (roots.length === 0) {
        this.renderEmpty(`No browsable roots configured for realm "${realm}".`);
        return;
      }
      if (roots.length === 1) {
        await this.open({ realm, path: roots[0]!.path });
        return;
      }
      const list = el("div", "persea-fb__roots");
      for (const r of roots) {
        const card = el("button", "persea-fb__root-card");
        card.type = "button";
        card.append(el("strong", "persea-fb__root-label", r.label), el("span", "persea-fb__root-path", r.path));
        card.addEventListener("click", () => {
          void this.open({ realm, path: r.path });
        });
        list.append(card);
      }
      this.body.replaceChildren(list);
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.renderEmpty("Could not load configured roots.");
    }
  }

  private async readErrorBody(resp: Response): Promise<{ code: string; error: string }> {
    try {
      const body = (await resp.json()) as { code?: string; error?: string };
      return { code: body.code || "error", error: body.error || `Request failed (${resp.status})` };
    } catch {
      return { code: "error", error: `Request failed (${resp.status})` };
    }
  }

  private async renderErrorWithRoots(
    realm: string,
    code: string,
    message: string,
    seq: number,
    signal: AbortSignal,
  ): Promise<void> {
    this.breadcrumb.replaceChildren(el("span", "persea-fb__crumb-current", this.activePath || "Unavailable"));
    const box = el("div", "persea-fb__notice");
    const title = code === "outside_roots"
      ? "Path is outside configured file-browser roots"
      : code === "not_found"
        ? "File or directory not found"
        : message;
    box.append(el("p", "persea-fb__notice-title", title));
    if (this.activePath) {
      box.append(el("code", "persea-fb__notice-path", this.activePath));
    }
    try {
      const roots = await this.fetchRoots(realm, signal);
      if (this.isStale(seq)) return;
      if (roots.length > 0) {
        box.append(el("p", "persea-fb__notice-sub", "Configured roots for this realm:"));
        const chips = el("div", "persea-fb__root-chips");
        for (const r of roots) {
          const btn = el("button", "persea-fb__btn", `${r.label} (${r.path})`);
          btn.type = "button";
          btn.addEventListener("click", () => {
            void this.open({ realm, path: r.path });
          });
          chips.append(btn);
        }
        box.append(chips);
      }
    } catch {
      // keep error notice clean even if roots probe failed
    }
    this.body.replaceChildren(box);
  }

  private async loadDirectory(realm: string, dirPath: string, seq: number, signal: AbortSignal): Promise<void> {
    const resp = await this.fetchImpl(
      `/api/files/list?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(dirPath)}`,
      { method: "GET", cache: "no-store", credentials: "same-origin", signal },
    );
    if (this.isStale(seq)) return;
    if (!resp.ok) {
      const errInfo = await this.readErrorBody(resp);
      this.renderEmpty(errInfo.error);
      return;
    }
    const payload = (await resp.json()) as FileListPayload;
    if (this.isStale(seq)) return;
    if (payload.truncated) {
      this.showBanner(`Showing first ${payload.entries.length} entries (directory truncated).`, "warn");
    }

    const wrap = el("div", "persea-fb__dir");
    const filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.className = "persea-fb__filter";
    filterInput.placeholder = `Filter ${payload.entries.length} items…`;
    filterInput.setAttribute("aria-label", "Filter directory entries");
    wrap.append(filterInput);

    const listEl = el("div", "persea-fb__dir-list");
    wrap.append(listEl);

    const renderEntries = (query: string) => {
      const q = query.trim().toLowerCase();
      const rows: HTMLElement[] = [];
      if (payload.parent_path && !q) {
        const up = el("button", "persea-fb__dir-row persea-fb__dir-row--dir");
        up.type = "button";
        up.append(el("span", "persea-fb__dir-name", "📁 .."), el("span", "persea-fb__dir-meta", "parent"));
        up.addEventListener("click", () => {
          void this.open({ realm, path: payload.parent_path! });
        });
        rows.push(up);
      }
      for (const entry of payload.entries) {
        if (q && !entry.name.toLowerCase().includes(q)) continue;
        if (entry.kind === "other") {
          const row = el("div", "persea-fb__dir-row persea-fb__dir-row--other");
          row.append(el("span", "persea-fb__dir-name", entry.name), el("span", "persea-fb__dir-meta", "unreadable"));
          rows.push(row);
          continue;
        }
        const row = el("button", `persea-fb__dir-row persea-fb__dir-row--${entry.kind}`);
        row.type = "button";
        const icon = entry.kind === "dir" ? "📁 " : "📄 ";
        const metaParts: string[] = [];
        if (entry.kind === "file") metaParts.push(formatByteSize(entry.size));
        const age = formatModTime(entry.mod_time);
        if (age) metaParts.push(age);
        row.append(
          el("span", "persea-fb__dir-name", `${icon}${entry.name}`),
          el("span", "persea-fb__dir-meta", metaParts.join(" · ")),
        );
        row.addEventListener("click", () => {
          void this.open({ realm, path: entry.path });
        });
        rows.push(row);
      }
      if (rows.length === 0) {
        listEl.replaceChildren(el("p", "persea-fb__empty", q ? "No matching entries." : "Empty directory."));
      } else {
        listEl.replaceChildren(...rows);
      }
    };

    filterInput.addEventListener("input", () => renderEntries(filterInput.value));
    renderEntries("");
    this.body.replaceChildren(wrap);
  }

  private async loadFile(realm: string, stat: FileStat, seq: number, signal: AbortSignal): Promise<void> {
    this.downloadLink.href = buildFileRawUrl(realm, stat.path, { download: true });
    this.downloadLink.setAttribute("download", stat.name);
    this.downloadLink.hidden = false;

    const rawResp = await this.fetchImpl(buildFileRawUrl(realm, stat.path, { inlineText: true }), {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (this.isStale(seq)) return;
    if (!rawResp.ok) {
      const errInfo = await this.readErrorBody(rawResp);
      this.renderEmpty(errInfo.error);
      return;
    }

    const contentType = (rawResp.headers.get("Content-Type") || "").toLowerCase();
    const truncated = rawResp.headers.get("X-Persea-File-Truncated") === "true";
    const isBinary = rawResp.headers.get("X-Persea-File-Binary") === "true";
    const totalBytes = Number(rawResp.headers.get("X-Persea-File-Total-Bytes") || stat.size);

    // Inline safe raster image: use the same-origin /api/files/raw URL directly
    // so strict `img-src 'self'` CSP stays intact (never requires `blob:`).
    if (/^image\/(?:png|jpeg|gif|webp)\b/.test(contentType)) {
      void rawResp.body?.cancel();
      if (this.isStale(seq)) return;
      const wrap = el("div", "persea-fb__image-wrap");
      const img = document.createElement("img");
      img.className = "persea-fb__image";
      img.alt = stat.name;
      img.src = buildFileRawUrl(realm, stat.path);
      wrap.append(img, el("p", "persea-fb__image-meta", `${stat.name} · ${formatByteSize(totalBytes)}`));
      this.body.replaceChildren(wrap);
      return;
    }

    if (isBinary) {
      const box = el("div", "persea-fb__notice");
      box.append(
        el("p", "persea-fb__notice-title", "Binary file — inline preview is disabled"),
        el("p", "persea-fb__notice-sub", `${stat.name} · ${formatByteSize(totalBytes)}`),
      );
      const dl = el("a", "persea-fb__btn persea-fb__download", "Download file");
      dl.href = buildFileRawUrl(realm, stat.path, { download: true });
      dl.setAttribute("download", stat.name);
      box.append(dl);
      this.body.replaceChildren(box);
      return;
    }

    const text = await rawResp.text();
    if (this.isStale(seq)) return;

    this.activePreviewText = text;
    this.activeTextTruncated = truncated;
    if (truncated) {
      this.showBanner(
        `Preview truncated at ${formatByteSize(text.length)} of ${formatByteSize(totalBytes)}. Use Download for the full file.`,
        "warn",
      );
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = true;
      this.copyContentBtn.title = "Copy contents is disabled for truncated previews — use Download";
    } else {
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = false;
      this.copyContentBtn.title = "Copy full file contents to this device";
    }

    this.activeMarkdown = isMarkdownFilename(stat.name);
    this.renderMarkdown = this.activeMarkdown && !this.activeLine;
    this.mdToggleBtn.hidden = !this.activeMarkdown;
    this.renderCurrentText(text);
  }

  private renderCurrentText(explicitText?: string): void {
    const text = explicitText ?? this.activePreviewText;
    if (text === undefined) return;
    if (this.activeMarkdown) {
      this.mdToggleBtn.textContent = this.renderMarkdown ? "Raw" : "Rendered";
      this.mdToggleBtn.setAttribute("aria-pressed", String(this.renderMarkdown));
    }

    if (this.activeMarkdown && this.renderMarkdown) {
      const article = el("article", "persea-fb__markdown");
      article.append(renderSafeMarkdown(text));
      this.body.replaceChildren(article);
      return;
    }

    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    const startLine = this.activeLine;
    const endLine = this.activeEndLine ?? this.activeLine;
    const pre = el("div", "persea-fb__code");
    let scrollTarget: HTMLElement | undefined;

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNum = idx + 1;
      const row = el("div", "persea-fb__line");
      row.dataset.line = String(lineNum);
      if (startLine !== undefined && endLine !== undefined && lineNum >= startLine && lineNum <= endLine) {
        row.classList.add("persea-fb__line--target");
        if (!scrollTarget) scrollTarget = row;
      }
      const gutter = el("button", "persea-fb__gutter", String(lineNum));
      gutter.type = "button";
      gutter.setAttribute("aria-label", `Highlight line ${lineNum}`);
      gutter.addEventListener("click", () => {
        this.activeLine = lineNum;
        this.activeEndLine = lineNum;
        for (const elRow of pre.querySelectorAll(".persea-fb__line--target")) {
          elRow.classList.remove("persea-fb__line--target");
        }
        row.classList.add("persea-fb__line--target");
        this.options.onLocationChanged?.(this.currentLocation);
      });
      const content = el("span", "persea-fb__code-text", lines[idx] || " ");
      row.append(gutter, content);
      pre.append(row);
    }

    this.body.replaceChildren(pre);
    if (scrollTarget) {
      this.win.requestAnimationFrame(() => {
        scrollTarget?.scrollIntoView({ block: "center" });
      });
    }
  }
}
