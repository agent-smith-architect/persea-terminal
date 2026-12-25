import {
  isAgentPathCopyable,
  pathsDiffer,
  shortAgentID,
  type AgentLineageKind,
} from "./agent_catalog";
import {
  dispatchAgentPatched,
  patchAgentSession,
  type AgentRegistryRecord,
} from "./agent_registry_client";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export type AgentParentOption = Readonly<{
  handle: string;
  label: string;
  providerLabel: string;
  status: "live" | "past";
}>;

export type AgentEditDraft = Readonly<{
  alias: string;
  description: string;
  parentHandle: string; // "" = none/unlink, "auto" = reset to detected parent, "__unregistered__" = keep auto unregistered
  aliasTouched: boolean;
  descTouched: boolean;
  parentTouched: boolean;
  baseRevision?: string;
}>;

export type AgentEditFormOptions = Readonly<{
  handle: string;
  displayLabel: string;
  layout: "inline" | "dialog";
  aliasLabel?: string;
  initialAlias?: string;
  initialDescription?: string;
  initialParentHandle?: string;
  initialParentAgentId?: string;
  initialLineageKind?: AgentLineageKind;
  hasAutoParent?: boolean;
  initialRevision: string;
  aliasPlaceholder: string;
  launchCwd?: string;
  panePath?: string;
  panePathLossy?: boolean;
  parentOptions: readonly AgentParentOption[];
  loadingDetail?: boolean;
  restoredDraft?: AgentEditDraft;
  onDraftChange?: (draft: AgentEditDraft | undefined) => void;
  onCopyRef?: () => Promise<boolean> | boolean | void;
  onCopyJSON?: () => Promise<boolean> | boolean | void;
  onSaved: (record: AgentRegistryRecord) => void;
  onCancel: () => void;
  fetcher?: typeof fetch;
  doc?: Document;
  win?: Window;
}>;

export type AgentEditFormHandle = Readonly<{
  element: HTMLFormElement;
  aliasInput: HTMLInputElement;
  hydrateDetail: (record: AgentRegistryRecord | undefined, failed?: boolean) => void;
  updateParentOptions: (options: readonly AgentParentOption[]) => void;
  noteExternalRevision: (rev: string) => void;
  focusPrimary: (selectText?: boolean) => void;
  isDirty: () => boolean;
  isSaving: () => boolean;
  currentDraft: () => AgentEditDraft;
  dispose: () => void;
}>;

const UNREGISTERED_PARENT_SENTINEL = "__unregistered__";
const AUTO_PARENT_SENTINEL = "auto";
let formSerial = 0;

function normalizeSingleLine(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

export function createAgentEditForm(options: AgentEditFormOptions): AgentEditFormHandle {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const prefix = `persea-agent-edit-${++formSerial}`;

  const hasRestoredTouchedDraft = Boolean(
    options.restoredDraft && (
      options.restoredDraft.aliasTouched
      || options.restoredDraft.descTouched
      || options.restoredDraft.parentTouched
    ),
  );
  let preserveDraftRevision = Boolean(hasRestoredTouchedDraft && options.restoredDraft?.baseRevision);
  let currentRevision = (preserveDraftRevision && options.restoredDraft?.baseRevision)
    ? options.restoredDraft.baseRevision
    : (options.initialRevision || "1");
  let baselineAlias = (options.initialAlias ?? "").trim();
  let baselineDesc = (options.initialDescription ?? "").trim();
  let baselineParent = options.initialParentHandle
    ? options.initialParentHandle
    : (options.initialParentAgentId ? UNREGISTERED_PARENT_SENTINEL : "");
  let currentUnregisteredId = options.initialParentHandle ? undefined : options.initialParentAgentId;
  let currentHasAutoParent = Boolean(options.hasAutoParent);
  let detailLoaded = !options.loadingDetail;
  let saving = false;
  let sawConflict = false;
  let disposed = false;
  let aliasTouched = options.restoredDraft?.aliasTouched ?? false;
  let descTouched = options.restoredDraft?.descTouched ?? false;
  let parentTouched = options.restoredDraft?.parentTouched ?? false;

  const form = doc.createElement("form");
  form.className = options.layout === "inline" ? "persea-agent-edit" : "agent-edit-dialog__form";
  form.id = `${prefix}-form`;
  form.setAttribute("aria-label", `Edit ${options.displayLabel}`);

  const makeFieldLabel = (forId: string, text: string): HTMLLabelElement => {
    const lbl = doc.createElement("label");
    lbl.htmlFor = forId;
    lbl.textContent = text;
    return lbl;
  };

  // Alias
  const aliasId = `${prefix}-alias`;
  const aliasInput = doc.createElement("input");
  aliasInput.id = aliasId;
  aliasInput.type = "text";
  aliasInput.name = "alias";
  aliasInput.maxLength = 80;
  aliasInput.autocomplete = "off";
  aliasInput.placeholder = options.aliasPlaceholder;
  aliasInput.value = options.restoredDraft ? options.restoredDraft.alias : baselineAlias;

  // Note / Description
  const descId = `${prefix}-note`;
  const descInput = doc.createElement("textarea");
  descInput.id = descId;
  descInput.name = "description";
  descInput.rows = 2;
  descInput.maxLength = 512;
  descInput.placeholder = detailLoaded ? "Purpose, branch, or handoff note (optional)" : "Loading\u2026";
  descInput.value = options.restoredDraft ? options.restoredDraft.description : baselineDesc;
  descInput.disabled = !detailLoaded;

  // Fork of (Parent selector)
  const parentId = `${prefix}-parent`;
  const parentSelect = doc.createElement("select");
  parentSelect.id = parentId;
  parentSelect.name = "parent_handle";
  parentSelect.disabled = !detailLoaded;

  const statusEl = doc.createElement("p");
  statusEl.className = options.layout === "inline" ? "persea-agent-edit__status" : "agent-edit-dialog__status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  const setStatus = (msg: string, tone: "info" | "warn" = "warn"): void => {
    statusEl.textContent = msg;
    if (msg) statusEl.dataset.tone = tone;
    else delete statusEl.dataset.tone;
  };
  if (options.restoredDraft && (options.restoredDraft.aliasTouched || options.restoredDraft.descTouched || options.restoredDraft.parentTouched)) {
    setStatus("Draft restored", "info");
  }

  let currentParentOptions = options.parentOptions;
  let lastParentSig = "";
  const parentOptionsSignature = (
    optsList: readonly AgentParentOption[],
    unregId: string | undefined,
    hasAuto: boolean,
    loaded: boolean,
  ): string =>
    `${loaded ? 1 : 0}|${hasAuto ? 1 : 0}|${unregId ?? ""}|${optsList.map((o) => `${o.handle}:${o.status}:${o.label}`).join(",")}`;

  const populateParentSelect = (selectedValue: string): void => {
    const frag = doc.createDocumentFragment();
    const noneOpt = doc.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = detailLoaded ? "None" : "Loading\u2026";
    frag.append(noneOpt);

    if (detailLoaded && currentHasAutoParent) {
      const autoOpt = doc.createElement("option");
      autoOpt.value = AUTO_PARENT_SENTINEL;
      autoOpt.textContent = "Auto (detected parent)";
      frag.append(autoOpt);
    }

    if (currentUnregisteredId) {
      const extOpt = doc.createElement("option");
      extOpt.value = UNREGISTERED_PARENT_SENTINEL;
      extOpt.textContent = `Unregistered \u00b7 ${shortAgentID(currentUnregisteredId, 12)}`;
      frag.append(extOpt);
    }

    const liveOpts = currentParentOptions.filter((o) => o.status === "live" && o.handle !== options.handle);
    const pastOpts = currentParentOptions.filter((o) => o.status === "past" && o.handle !== options.handle);
    let hasSelected = selectedValue === ""
      || (selectedValue === AUTO_PARENT_SENTINEL && detailLoaded && currentHasAutoParent)
      || (selectedValue === UNREGISTERED_PARENT_SENTINEL && Boolean(currentUnregisteredId));

    const appendGroup = (label: string, items: readonly AgentParentOption[]): void => {
      if (items.length === 0) return;
      const group = doc.createElement("optgroup");
      group.label = label;
      for (const item of items) {
        const opt = doc.createElement("option");
        opt.value = item.handle;
        opt.textContent = `${item.label} \u2014 ${item.providerLabel} \u00b7 ${item.handle}`;
        if (item.handle === selectedValue) hasSelected = true;
        group.append(opt);
      }
      frag.append(group);
    };
    appendGroup("Live", liveOpts);
    appendGroup("Ended", pastOpts);

    if (selectedValue && !hasSelected) {
      const currentOpt = doc.createElement("option");
      currentOpt.value = selectedValue;
      currentOpt.textContent = `Linked parent \u00b7 ${selectedValue}`;
      frag.append(currentOpt);
    }
    parentSelect.replaceChildren(frag);
    parentSelect.value = selectedValue;
    lastParentSig = parentOptionsSignature(currentParentOptions, currentUnregisteredId, currentHasAutoParent, detailLoaded);
  };

  populateParentSelect(options.restoredDraft ? options.restoredDraft.parentHandle : baselineParent);

  const foot = doc.createElement("div");
  foot.className = options.layout === "inline" ? "persea-agent-edit__foot" : "agent-edit-dialog__actions";

  if (options.layout === "inline" && options.onCopyRef) {
    const copyRefBtn = doc.createElement("button");
    copyRefBtn.type = "button";
    copyRefBtn.className = "persea-agent-edit__aux";
    copyRefBtn.dataset.editAction = "copy-ref";
    copyRefBtn.textContent = "Copy ref";
    copyRefBtn.addEventListener("click", () => {
      void Promise.resolve(options.onCopyRef?.()).then((ok) => {
        if (disposed) return;
        copyRefBtn.dataset.feedback = ok === false ? "err" : "ok";
        setTimeout(() => { if (!disposed) delete copyRefBtn.dataset.feedback; }, 1_200);
      });
    });
    foot.append(copyRefBtn);
  }
  if (options.layout === "inline" && options.onCopyJSON) {
    const copyJsonBtn = doc.createElement("button");
    copyJsonBtn.type = "button";
    copyJsonBtn.className = "persea-agent-edit__aux";
    copyJsonBtn.dataset.editAction = "copy-json";
    copyJsonBtn.textContent = "Copy JSON";
    copyJsonBtn.addEventListener("click", () => {
      void Promise.resolve(options.onCopyJSON?.()).then((ok) => {
        if (disposed) return;
        copyJsonBtn.dataset.feedback = ok === false ? "err" : "ok";
        setTimeout(() => { if (!disposed) delete copyJsonBtn.dataset.feedback; }, 1_200);
      });
    });
    foot.append(copyJsonBtn);
  }
  const copyLaunchPath = options.launchCwd?.trim() || "";
  const copyLivePath = options.panePath?.trim() || "";
  const copyPathTarget = isAgentPathCopyable(copyLaunchPath)
    ? { path: copyLaunchPath, label: "Copy launch dir" }
    : isAgentPathCopyable(copyLivePath, options.panePathLossy)
      ? { path: copyLivePath, label: "Copy live dir" }
      : undefined;
  if (options.layout === "inline" && copyPathTarget) {
    const copyPathBtn = doc.createElement("button");
    copyPathBtn.type = "button";
    copyPathBtn.className = "persea-agent-edit__aux";
    copyPathBtn.dataset.editAction = "copy-path";
    copyPathBtn.textContent = pathsDiffer(copyLaunchPath, copyLivePath) ? copyPathTarget.label : "Copy path";
    copyPathBtn.title = copyPathTarget.path;
    copyPathBtn.addEventListener("click", () => {
      void copyTextDeviceLocal(copyPathTarget.path).then((ok) => {
        if (disposed) return;
        copyPathBtn.dataset.feedback = ok ? "ok" : "err";
        setTimeout(() => { if (!disposed) delete copyPathBtn.dataset.feedback; }, 1_200);
      });
    });
    foot.append(copyPathBtn);
  }

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.dataset.editAction = "cancel";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("click", () => {
    if (saving) return;
    options.onDraftChange?.(undefined);
    options.onCancel();
  });

  const saveBtn = doc.createElement("button");
  saveBtn.type = "submit";
  saveBtn.className = options.layout === "inline" ? "persea-agent-edit__save" : "agent-edit-dialog__save";
  saveBtn.dataset.editAction = "save";
  saveBtn.textContent = "Save";

  foot.append(cancelBtn, saveBtn);

  const aliasFieldLabel = options.aliasLabel ?? "Alias";
  if (options.layout === "inline") {
    form.append(
      makeFieldLabel(aliasId, aliasFieldLabel),
      aliasInput,
      makeFieldLabel(descId, "Note"),
      descInput,
      makeFieldLabel(parentId, "Fork of"),
      parentSelect,
      statusEl,
      foot,
    );
  } else {
    const wrapField = (lbl: HTMLLabelElement, control: HTMLElement, hint?: string): HTMLDivElement => {
      const wrap = doc.createElement("div");
      wrap.className = "agent-edit-dialog__field";
      wrap.append(lbl, control);
      if (hint) {
        const h = doc.createElement("span");
        h.className = "agent-edit-dialog__hint";
        h.textContent = hint;
        wrap.append(h);
      }
      return wrap;
    };
    form.append(
      wrapField(makeFieldLabel(aliasId, aliasFieldLabel), aliasInput, "Up to 80 characters. Leave blank to use the default title."),
      wrapField(makeFieldLabel(descId, "Description"), descInput, "Single-paragraph context or handoff note (up to 512 characters)."),
      wrapField(makeFieldLabel(parentId, "Fork of"), parentSelect, "Link or unlink this agent's parent conversation in the Lineage view."),
      statusEl,
      foot,
    );
  }

  const getDraft = (): AgentEditDraft => Object.freeze({
    alias: aliasInput.value,
    description: descInput.value,
    parentHandle: parentSelect.value,
    aliasTouched,
    descTouched,
    parentTouched,
    baseRevision: currentRevision,
  });

  const isDirty = (): boolean => {
    const aDirty = normalizeSingleLine(aliasInput.value) !== baselineAlias;
    const dDirty = detailLoaded
      ? normalizeSingleLine(descInput.value) !== baselineDesc
      : Boolean(options.restoredDraft?.descTouched);
    const pDirty = detailLoaded
      ? parentSelect.value !== baselineParent
      : Boolean(options.restoredDraft?.parentTouched);
    return aDirty || dDirty || pDirty;
  };

  const syncSaveDisabled = (): void => {
    if (options.layout === "dialog") {
      saveBtn.disabled = saving || (!sawConflict && !isDirty());
    }
  };

  const emitDraft = (): void => {
    syncSaveDisabled();
    options.onDraftChange?.(isDirty() ? getDraft() : undefined);
  };

  aliasInput.addEventListener("input", () => {
    aliasTouched = true;
    emitDraft();
  });
  descInput.addEventListener("input", () => {
    descTouched = true;
    if (/[\r\n]/.test(descInput.value)) {
      const pos = descInput.selectionStart ?? descInput.value.length;
      const cleaned = descInput.value.replace(/[\r\n]+/g, " ");
      descInput.value = cleaned;
      try { descInput.setSelectionRange(Math.min(pos, cleaned.length), Math.min(pos, cleaned.length)); } catch { /* ignore */ }
    }
    emitDraft();
  });
  descInput.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text/plain");
    if (!text || !/[\r\n]/.test(text)) return;
    event.preventDefault();
    descTouched = true;
    const cleaned = text.replace(/[\r\n]+/g, " ");
    const start = descInput.selectionStart ?? descInput.value.length;
    const end = descInput.selectionEnd ?? descInput.value.length;
    const next = `${descInput.value.slice(0, start)}${cleaned}${descInput.value.slice(end)}`.slice(0, 512);
    descInput.value = next;
    const caret = Math.min(start + cleaned.length, next.length);
    try { descInput.setSelectionRange(caret, caret); } catch { /* ignore */ }
    emitDraft();
  });
  parentSelect.addEventListener("change", () => {
    parentTouched = true;
    emitDraft();
  });
  syncSaveDisabled();

  const submitForm = async (): Promise<void> => {
    if (saving || disposed) return;
    const nextAlias = normalizeSingleLine(aliasInput.value);
    const nextDesc = detailLoaded ? normalizeSingleLine(descInput.value) : baselineDesc;
    const nextParent = detailLoaded ? parentSelect.value : baselineParent;

    const patch: {
      alias?: string;
      description?: string;
      parentHandle?: string;
      lineageKind?: AgentLineageKind | "";
    } = {};
    if (nextAlias !== baselineAlias) patch.alias = nextAlias;
    if (detailLoaded && nextDesc !== baselineDesc) patch.description = nextDesc;
    if (detailLoaded && nextParent !== baselineParent) {
      if (nextParent === AUTO_PARENT_SENTINEL) {
        patch.parentHandle = AUTO_PARENT_SENTINEL;
      } else if (nextParent !== UNREGISTERED_PARENT_SENTINEL) {
        patch.parentHandle = nextParent;
        patch.lineageKind = nextParent ? (options.initialLineageKind ?? "fork") : "";
      }
    }
    if (patch.alias === undefined && patch.description === undefined && patch.parentHandle === undefined) {
      options.onDraftChange?.(undefined);
      options.onCancel();
      return;
    }

    saving = true;
    aliasInput.readOnly = true;
    descInput.readOnly = true;
    parentSelect.disabled = true;
    saveBtn.disabled = true;
    saveBtn.dataset.busy = "true";
    cancelBtn.disabled = true;
    setStatus("Saving\u2026", "info");

    const res = await patchAgentSession(options.handle, currentRevision, patch, options.fetcher);
    // Always broadcast committed server state even if the form/dialog was
    // closed mid-flight so no surface keeps stale data or stale drafts.
    if (res.ok) {
      options.onDraftChange?.(undefined);
      dispatchAgentPatched(res.record, win);
    }
    if (disposed) return;

    saving = false;
    aliasInput.readOnly = false;
    descInput.readOnly = false;
    parentSelect.disabled = !detailLoaded;
    saveBtn.disabled = false;
    delete saveBtn.dataset.busy;
    cancelBtn.disabled = false;

    if (res.ok) {
      sawConflict = false;
      preserveDraftRevision = false;
      baselineAlias = (res.record.alias ?? "").trim();
      baselineDesc = (res.record.description ?? "").trim();
      currentUnregisteredId = res.record.lineage?.parentHandle ? undefined : res.record.lineage?.parentAgentId;
      currentHasAutoParent = Boolean(res.record.lineage?.hasAutoParent);
      baselineParent = res.record.lineage?.parentHandle
        ? res.record.lineage.parentHandle
        : (currentUnregisteredId ? UNREGISTERED_PARENT_SENTINEL : "");
      currentRevision = res.record.revision;
      setStatus("");
      options.onSaved(res.record);
      return;
    }

    if (res.kind === "conflict") {
      sawConflict = true;
      preserveDraftRevision = false;
      const serverAlias = (res.record.alias ?? "").trim();
      const serverDesc = (res.record.description ?? "").trim();
      currentUnregisteredId = res.record.lineage?.parentHandle ? undefined : res.record.lineage?.parentAgentId;
      currentHasAutoParent = Boolean(res.record.lineage?.hasAutoParent);
      const serverParent = res.record.lineage?.parentHandle
        ? res.record.lineage.parentHandle
        : (currentUnregisteredId ? UNREGISTERED_PARENT_SENTINEL : "");
      currentRevision = res.record.revision;
      if (!aliasTouched || normalizeSingleLine(aliasInput.value) === baselineAlias) {
        aliasInput.value = serverAlias;
        aliasTouched = false;
      }
      if (detailLoaded && (!descTouched || normalizeSingleLine(descInput.value) === baselineDesc)) {
        descInput.value = serverDesc;
        descTouched = false;
      }
      if (detailLoaded && (!parentTouched || parentSelect.value === baselineParent)) {
        populateParentSelect(serverParent);
        parentTouched = false;
      }
      baselineAlias = serverAlias;
      baselineDesc = serverDesc;
      baselineParent = serverParent;
      const nowLabel = serverAlias || res.record.title || res.record.handle;
      setStatus(`Changed elsewhere (now \u201c${nowLabel}\u201d). Save again to apply yours.`, "warn");
      emitDraft();
      return;
    }

    if (res.kind === "not_found") {
      setStatus("No longer in history.", "warn");
      saveBtn.disabled = true;
      return;
    }

    setStatus(res.message, "warn");
    if (res.kind === "validation") {
      if (res.message.toLowerCase().includes("lineage") || res.message.toLowerCase().includes("parent")) {
        parentSelect.focus({ preventScroll: true });
      } else if (res.message.toLowerCase().includes("description")) {
        descInput.focus({ preventScroll: true });
      } else {
        aliasInput.focus({ preventScroll: true });
      }
    }
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitForm();
  });

  form.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submitForm();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && (event.target === aliasInput || event.target === descInput)) {
      event.preventDefault();
      void submitForm();
    }
  });

  return Object.freeze({
    element: form,
    aliasInput,
    hydrateDetail: (record, failed = false) => {
      if (disposed) return;
      if (!record) {
        if (failed) {
          detailLoaded = false;
          descInput.disabled = true;
          parentSelect.disabled = true;
          descInput.placeholder = "Unavailable offline";
          setStatus("Couldn't load note or fork info \u2014 alias editing still works.", "warn");
        }
        return;
      }
      detailLoaded = true;
      if (!preserveDraftRevision) {
        currentRevision = record.revision;
      } else if (record.revision !== currentRevision) {
        setStatus("Changed elsewhere since your draft was saved.", "warn");
      }
      const srvAlias = (record.alias ?? "").trim();
      const srvDesc = (record.description ?? "").trim();
      currentUnregisteredId = record.lineage?.parentHandle ? undefined : record.lineage?.parentAgentId;
      currentHasAutoParent = Boolean(record.lineage?.hasAutoParent);
      const srvParent = record.lineage?.parentHandle
        ? record.lineage.parentHandle
        : (currentUnregisteredId ? UNREGISTERED_PARENT_SENTINEL : "");
      baselineAlias = srvAlias;
      baselineDesc = srvDesc;
      baselineParent = srvParent;
      if (!aliasTouched) aliasInput.value = srvAlias;
      if (!descTouched) descInput.value = srvDesc;
      descInput.disabled = false;
      descInput.placeholder = "Purpose, branch, or handoff note (optional)";
      parentSelect.disabled = false;
      populateParentSelect(parentTouched ? parentSelect.value : srvParent);
      syncSaveDisabled();
    },
    updateParentOptions: (nextOptions) => {
      if (disposed) return;
      currentParentOptions = nextOptions;
      if (!detailLoaded || doc.activeElement === parentSelect) return;
      const nextSig = parentOptionsSignature(nextOptions, currentUnregisteredId, currentHasAutoParent, detailLoaded);
      if (nextSig === lastParentSig) return;
      populateParentSelect(parentSelect.value);
    },
    noteExternalRevision: (rev) => {
      if (disposed || saving || !rev || rev === currentRevision) return;
      if (!statusEl.textContent) {
        setStatus("Changed elsewhere since you opened this.", "warn");
      }
    },
    focusPrimary: (selectText = false) => {
      if (disposed) return;
      aliasInput.focus({ preventScroll: true });
      if (selectText) aliasInput.select();
    },
    isDirty,
    isSaving: () => saving,
    currentDraft: getDraft,
    dispose: () => {
      disposed = true;
    },
  });
}
