// The form over the Quick Shell body that keeps a shell as a session. It reads
// and checks its fields; the drawer sends the promotion.
import {
  AGENT_NAME_MAX,
  AGENT_NOTE_MAX,
  keepOptions,
  validateKeep,
  type KeepAgentBase,
  type KeepContext,
  type KeepDestination,
  type KeepField,
  type KeepOption,
  type KeepValues,
} from "./quick_shell_keep";

export type KeepFormHooks = Readonly<{
  context: () => KeepContext;
  onSubmit: (values: KeepValues, destination: KeepDestination) => void;
  onCancel: () => void;
}>;

type KeepControl = HTMLInputElement | HTMLSelectElement;

export class QuickShellKeepForm {
  readonly element: HTMLFormElement;

  private readonly titleEl: HTMLElement;
  private readonly fields: Readonly<Record<KeepField, KeepControl>>;
  private readonly agentRows: readonly HTMLElement[];
  private readonly detailsEl: HTMLDetailsElement;
  private readonly detailsSummaryEl: HTMLElement;
  private readonly submitBtn: HTMLButtonElement;
  private readonly errorEl: HTMLElement;
  private options: readonly KeepOption[] = [];
  private shell?: string;
  private agent?: KeepAgentBase;
  /** What the operator chose, or saw on Enter. A new list must not change it. */
  private choice?: KeepOption;

  constructor(doc: Document, private readonly hooks: KeepFormHooks) {
    const uid = `persea-qs-keep-${Math.random().toString(36).slice(2, 8)}`;
    const form = doc.createElement("form");
    form.className = "persea-quick-shell__bar persea-quick-shell__keep";
    form.id = uid;
    form.noValidate = true;
    form.autocomplete = "off";
    form.hidden = true;

    const row = (label: string, control: KeepControl, name: string): HTMLLabelElement => {
      const el = doc.createElement("label");
      el.className = "persea-quick-shell__keep-row";
      const text = doc.createElement("span");
      text.className = "persea-quick-shell__label";
      text.textContent = label;
      control.name = name;
      control.classList.add("persea-quick-shell__input");
      el.append(text, control);
      return el;
    };
    const input = (maxLength: number, isName = false): HTMLInputElement => {
      const el = doc.createElement("input");
      el.type = "text";
      el.maxLength = maxLength;
      el.autocomplete = "off";
      if (isName) {
        el.spellcheck = false;
        el.setAttribute("autocapitalize", "off");
        el.setAttribute("autocorrect", "off");
      }
      return el;
    };
    const grid = (...rows: HTMLElement[]): HTMLDivElement => {
      const el = doc.createElement("div");
      el.className = "persea-quick-shell__keep-grid";
      el.append(...rows);
      return el;
    };
    const button = (type: "button" | "submit", label: string): HTMLButtonElement => {
      const el = doc.createElement("button");
      el.type = type;
      el.className = "persea-quick-shell__btn";
      el.textContent = label;
      return el;
    };

    const title = doc.createElement("strong");
    title.className = "persea-quick-shell__keep-title";
    title.id = `${uid}-title`;
    form.setAttribute("aria-labelledby", title.id);

    const destination = doc.createElement("select");
    const nameInput = input(64, true);
    nameInput.placeholder = "Letters, numbers, - or _";
    const aliasInput = input(256);
    aliasInput.placeholder = "Optional display label for this tmux session";
    const agentNameInput = input(AGENT_NAME_MAX * 2);
    agentNameInput.placeholder = "Optional label for the running agent";
    const agentNoteInput = input(AGENT_NOTE_MAX * 2);
    agentNoteInput.placeholder = "Optional description of this agent";
    this.fields = {
      name: nameInput,
      destination,
      alias: aliasInput,
      agentName: agentNameInput,
      agentNote: agentNoteInput,
    };
    const agentName = row("Agent name", this.fields.agentName, "agent_name");
    const agentNote = row("Agent description", this.fields.agentNote, "agent_note");
    this.agentRows = [agentName, agentNote];

    const details = doc.createElement("details");
    details.className = "persea-quick-shell__keep-details";
    const summary = doc.createElement("summary");
    summary.textContent = "Optional: tmux session alias";
    details.append(summary, grid(row("Tmux session alias", this.fields.alias, "alias"), agentName, agentNote));

    const scroll = doc.createElement("div");
    scroll.className = "persea-quick-shell__keep-scroll";
    scroll.append(
      title,
      grid(row("Tmux session name", this.fields.name, "session_name"), row("Add to", destination, "destination")),
      details,
    );

    const foot = doc.createElement("div");
    foot.className = "persea-quick-shell__keep-foot";
    const error = doc.createElement("span");
    error.className = "persea-quick-shell__bar-err";
    error.id = `${uid}-err`;
    error.setAttribute("role", "alert");
    const cancel = button("button", "Cancel");
    cancel.addEventListener("click", () => this.hooks.onCancel());
    const submit = button("submit", "Keep");
    submit.classList.add("persea-quick-shell__btn--primary");
    foot.append(error, cancel, submit);

    form.append(scroll, foot);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit();
    });
    destination.addEventListener("change", () => { this.choice = this.shownOption(); });
    // A list that came while the choices were open waits until they are closed.
    destination.addEventListener("blur", () => this.refresh());

    this.element = form;
    this.titleEl = title;
    this.detailsEl = details;
    this.detailsSummaryEl = summary;
    this.submitBtn = submit;
    this.errorEl = error;
  }

  /** The shell that the form is open for. */
  get openFor(): string | undefined {
    return this.shell;
  }

  open(shell: string, title: string, name: string, takesFocus = true): void {
    this.shell = shell;
    this.titleEl.textContent = title;
    this.clearError();
    this.choice = undefined;
    this.showAgent(undefined);
    this.detailsEl.open = false;
    this.fields.name.value = name;
    this.fields.alias.value = "";
    this.element.hidden = false;
    this.refresh();
    if (!takesFocus) return;
    const input = this.fields.name as HTMLInputElement;
    input.focus();
    input.select();
  }

  retitle(title: string): void {
    this.titleEl.textContent = title;
  }

  close(): void {
    this.shell = undefined;
    this.agent = undefined;
    this.element.hidden = true;
    this.clearError();
  }

  /** Shows the agent's own fields. They stay hidden until their current text is known. */
  showAgent(agent: KeepAgentBase | undefined): void {
    this.agent = agent;
    for (const el of this.agentRows) el.hidden = !agent;
    this.detailsSummaryEl.textContent = agent ? "Optional: session alias & agent" : "Optional: tmux session alias";
    this.fields.agentName.value = agent?.alias ?? "";
    this.fields.agentNote.value = agent?.description ?? "";
  }

  /** Reads the destinations again. The operator's choice stays, even if it is gone: another place would get the session unasked. */
  refresh(): void {
    if (this.shell === undefined || this.choosing()) return;
    const select = this.fields.destination as HTMLSelectElement;
    const { options: offered, initial } = keepOptions(this.hooks.context());
    const doc = select.ownerDocument;
    const { choice } = this;
    const options = !choice || offered.some((option) => option.value === choice.value)
      ? offered
      : [...offered, { ...choice, label: `${choice.label.replace(/ \([^()]*\)$/, "")} (no longer available)`, disabled: true }];
    const value = choice?.value ?? initial;
    const same = options.length === this.options.length && options.every((option, index) => {
      const old = this.options[index];
      return old?.value === option.value && old.label === option.label && old.disabled === option.disabled;
    });
    this.options = options;
    if (!same) {
      const saved = doc.createElement("optgroup");
      saved.label = "Saved workspaces";
      const plain: HTMLElement[] = [];
      for (const option of options) {
        const el = doc.createElement("option");
        el.value = option.value;
        el.textContent = option.label;
        el.disabled = option.disabled;
        if (option.destination.kind === "workspace") saved.append(el);
        else plain.push(el);
      }
      select.replaceChildren(...plain, ...(saved.childElementCount > 0 ? [saved] : []));
    }
    if (select.value !== value) select.value = value;
  }

  /** The native list of destinations is open, and Escape belongs to it. */
  choosing(): boolean {
    try { return this.fields.destination.matches(":open"); } catch { return false; }
  }

  setBusy(busy: boolean): void {
    for (const el of Array.from(this.element.elements)) (el as KeepControl | HTMLButtonElement).disabled = busy;
    this.submitBtn.textContent = busy ? "Keeping\u2026" : "Keep";
    if (busy) this.clearError();
  }

  fail(message: string, field?: KeepField): void {
    this.clearError();
    this.errorEl.textContent = message;
    const control = field ? this.fields[field] : this.submitBtn;
    if (field) {
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", this.errorEl.id);
      if (this.detailsEl.contains(control)) this.detailsEl.open = true;
    }
    control.focus();
  }

  private submit(): void {
    if (this.shell === undefined) return;
    const { name, destination, alias, agentName, agentNote } = this.fields;
    const checked = validateKeep(
      { name: name.value, alias: alias.value, agentName: agentName.value, agentNote: agentNote.value },
      this.agent,
    );
    if (!checked.ok) {
      this.fail(checked.message, checked.field);
      return;
    }
    // What the operator saw on Enter counts, also when it was only the default.
    this.choice = this.shownOption();
    this.refresh();
    const option = this.shownOption();
    if (!option || option.disabled) {
      this.fail(`Not possible now: ${option?.label ?? "no destination"}. Choose another.`, "destination");
      return;
    }
    this.clearError();
    this.hooks.onSubmit(checked.values, option.destination);
  }

  private shownOption(): KeepOption | undefined {
    return this.options.find((option) => option.value === this.fields.destination.value);
  }

  private clearError(): void {
    this.errorEl.textContent = "";
    for (const control of Object.values(this.fields)) {
      control.removeAttribute("aria-invalid");
      control.removeAttribute("aria-describedby");
    }
  }
}
