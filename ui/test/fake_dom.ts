// The part of the DOM that the Markdown renderer, its previews and their dialog
// and the staged-text editor use, for tests that run in Node. It has no way to
// parse HTML.

const HTML_NS = "http://www.w3.org/1999/xhtml";
const dataAttribute = (key: string | symbol): string => `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export class FakeNode {
  parent: FakeNode | undefined;
  childNodes: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly ownerDocument = fakeDoc;
  readonly dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, key) => this.attrs.get(dataAttribute(key)),
    set: (_, key, value) => { this.attrs.set(dataAttribute(key), String(value)); return true; },
  });
  hidden = false;
  disabled = false;
  open = false;
  type = "";
  value = "";
  private readonly listeners: Array<Readonly<{ type: string; run: () => void }>> = [];

  constructor(readonly tag: string, readonly namespaceURI = HTML_NS, private readonly data = "") {}

  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(value: string) { this.attrs.set("class", value); }
  get textContent(): string { return this.data + this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value: string) { this.childNodes = []; if (value) this.append(new FakeNode("#text", "", value)); }
  get isConnected(): boolean { return this === fakeBody || this.parent?.isConnected === true; }

  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  toggleAttribute(name: string, on: boolean): void { if (on) this.attrs.set(name, ""); else this.attrs.delete(name); }
  addEventListener(type: string, run: () => void): void { this.listeners.push({ type, run }); }
  dispatch(type: string): void { for (const listener of this.listeners) if (listener.type === type) listener.run(); }
  click(): void { if (!this.disabled) this.dispatch("click"); }
  focus(): void { /* there is no focus to move */ }
  setSelectionRange(): void { /* nor a caret */ }
  showModal(): void { this.open = true; }
  close(): void { if (this.open) { this.open = false; this.dispatch("close"); } }
  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      const added = node.tag === "#fragment" ? node.childNodes : [node];
      for (const child of added) {
        child.remove();
        child.parent = this;
      }
      this.childNodes.push(...added);
    }
  }
  before(node: FakeNode): void {
    node.parent = this.parent;
    this.parent!.childNodes.splice(this.parent!.childNodes.indexOf(this), 0, node);
  }
  remove(): void {
    if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((node) => node !== this);
    this.parent = undefined;
  }
  replaceChildren(...nodes: FakeNode[]): void { this.childNodes = []; this.append(...nodes); }
  replaceWith(node: FakeNode): void { this.before(node); this.remove(); }
  contains(node: FakeNode): boolean { return node === this || this.all().includes(node); }
  all(): FakeNode[] { return this.childNodes.flatMap((child) => [child, ...child.all()]); }
  /** One of `tag`, `.class`, `[attribute]`, `tag[attribute="value"]`. */
  querySelectorAll(selector: string): FakeNode[] {
    const [, tag, name, attribute, value] = /^([\w-]*)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(selector)!;
    return this.all().filter((node) => (!tag || node.tag === tag)
      && (!name || node.className.split(" ").includes(name))
      && (!attribute || (value === undefined ? node.attrs.has(attribute) : node.attrs.get(attribute) === value)));
  }
  querySelector(selector: string): FakeNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

export const fakeDoc = {
  createDocumentFragment: () => new FakeNode("#fragment"),
  createElement: (tag: string) => new FakeNode(tag),
  createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
  createTextNode: (text: string) => new FakeNode("#text", "", text),
  querySelector: (selector: string) => fakeBody.querySelector(selector),
} as unknown as Document;

export const fakeBody = new FakeNode("body");
Object.assign(fakeDoc, { body: fakeBody });
