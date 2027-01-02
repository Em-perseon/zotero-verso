const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");

global.VersoModules = { Protocol: require("../content/protocol.js") };
require("../content/visualize.js");
require("../content/paper-index.js");
require("../content/lookup.js");
const { Lookup } = global.VersoModules;

function create(doc, tag, classes = "", text = "") {
  return {
    tag, classes, textContent: text, attrs: {}, dataset: {}, children: [], handlers: {},
    addEventListener(name, fn) { this.handlers[name] = fn; },
    removeEventListener(name) { delete this.handlers[name]; },
    emit(name, props) { this.handlers[name]?.({ target: this, ...props }); },
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    contains(node) { return node === this || this.children.some(child => child.contains(node)); },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    focus() { doc.activeElement = this; doc.emit("focusin", { target: this }); },
    click() { this.emit("click"); },
    scrollIntoView() {},
  };
}

const position = { pageIndex: 4, rects: [[12, 34, 56, 78]] };
function makeView() {
  const doc = create();
  const timers = new Set();
  doc.defaultView = Object.assign(create(), {
    Zotero_Tabs: { selectedID: "paper" },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const owners = new Map([["primary", "1:A"], ["other", "1:B"]]);
  const opened = [], added = [], errors = [], reads = [], searches = [];
  const note = {
    id: 4, parentItemID: 3, annotationType: "highlight", annotationText: "Causal masking",
    annotationPageLabel: "v", annotationPosition: JSON.stringify(position), annotationComment: "private note",
  };
  const paper = (id, key, title) => ({
    id, key, libraryID: 1, getField: name => name === "title" ? title : "An abstract for " + title,
    isRegularItem: () => true, getAttachments: () => id === 1 ? [3] : [],
  });
  const items = [paper(1, "A", "Attention"), paper(2, "B", "BERT"),
    { id: 3, parentItemID: 1, isPDFAttachment: () => true, getAnnotations: () => [
      note, { ...note, deleted: true }, { ...note, annotationType: "note" },
    ] },
    note, paper(5, "C", "Diffusion"),
  ];
  global.Zotero = {
    Items: {
      getByLibraryAndKeyAsync: async (library, key) => items.find(it => it.libraryID === library && it.key === key),
      getAsync: async id => items.find(it => it.id === id),
    },
    Search: class {
      addCondition(field, op, value) { this.params = [field, op, value]; }
      async search() {
        searches.push([this.libraryID, ...this.params]);
        return this.params[0] === "annotationText" ? [4] : [5];
      }
    },
  };
  const view = {
    doc, context: { title: "Attention", libraryID: 1, itemKey: "A", pdfPath: "/Users/me/private.pdf" },
    elements: { root: create(doc), input: create(doc) },
    manager: {
      locale: "zh-CN", paperChatOwners: () => owners, getPreference: name => name === "codexHome" ? "default" : false,
      paperIndex: { get: id => id === "primary" ? { references: [{
        turnID: "turn-primary", selection: { text: "A chosen line", attachmentID: 3, position },
      }] } : null },
    },
    client: { async readThread(id) {
      reads.push(id);
      return { id, cwd: "/Users/me", turns: [{ id: "turn-" + id, items: [
        { id: "q", type: "userMessage", content: [{ type: "text", text: "How does " + id + " work?" }],
          selections: [{ text: "Referenced answer", source: { kind: "answer" } }, { text: "Cropped region", region: true }] },
        { id: "cmd", type: "commandExecution", command: "private activity" },
        { id: "thinking", type: "agentMessage", phase: "commentary", text: "private commentary" },
        { id: "a", type: "agentMessage", phase: id === "primary" ? "final" : "final_answer",
          text: id === "primary" ? "Residual connections\n:codex-file-citation{path=\"/Users/me/private.pdf\"}"
            : "x".repeat(8000) + "needle /Users/me/secret \n\uE200visualize\uE202{\"path\":\"/tmp/chart.html\",\"title\":\"Plot\"}\uE201" },
      ] }] };
    } },
    closePopovers() {}, showError(error) { errors.push(error); },
    async openReference(ref) { opened.push(ref); },
    addReference(ref) { added.push(ref); return true; },
  };
  const lookup = Lookup.mount(view, { create, createUIIcon: create });
  const panel = view.elements.root.children[0];
  function find(node, cls) {
    return node.classes.split(" ").includes(cls) ? node :
      node.children.map(child => find(child, cls)).find(Boolean);
  }
  const input = find(panel, "vso-lookup-query");
  const list = find(panel, "vso-lookup-list");
  function type(value) { input.value = value; input.emit("input"); }
  function tick() { for (const fn of [...timers]) { timers.delete(fn); fn(); } }
  function key(key, isComposing = false) {
    panel.emit("keydown", { key, target: input, isComposing, preventDefault() {}, stopPropagation() {} });
  }
  const scope = name => find(panel, "vso-lookup-scopes").children.find(it => it.dataset.scope === name).click();
  return { view, lookup, doc, panel, input, owners, reads, opened, added, errors, searches,
    hits: () => list.children, status: find(panel, "vso-lookup-status"), type, tick, key, scope };
}

test("history searches both papers, keeps true passages separate and jumps to the exact final answer", async () => {
  const f = makeView();
  f.lookup.open();
  await flush();
  assert.deepEqual(f.reads.sort(), ["other", "primary"]);
  assert.deepEqual(f.hits().map(it => it.dataset.kind).sort(), ["answer", "answer", "passage", "question", "question"]);
  f.type("need");
  f.type("NEEDLE");
  f.tick();
  assert.equal(f.hits().length, 1);
  assert.deepEqual(f.hits()[0].dataset, { kind: "answer", thread: "other", turn: "turn-other", paper: "1:B" });
  assert.match(f.hits()[0].children[1].textContent, /needle/);
  f.key("Enter", true);
  assert.equal(f.opened.length, 0);
  f.key("Enter");
  const [answer] = f.opened;
  assert.equal(answer.entryID, "a");
  assert.equal(answer.title, "BERT");
  assert.equal(answer.position, undefined);
  assert.ok(answer.text.length <= 6000 && answer.text.includes("needle"));
  assert.doesNotMatch(JSON.stringify(answer), /Users|tmp|private|secret|chart\.html/);
  assert.deepEqual(f.reads.sort(), ["other", "primary"]);
  assert.ok(f.panel.hidden);
});

test("cite picks a title and abstract outside chat history or a native text highlight, without Codex", async () => {
  const f = makeView();
  f.lookup.open("cite");
  await flush();
  assert.deepEqual(f.hits().map(it => it.dataset.kind), ["paper", "annotation", "paper"]);
  f.type("D");
  f.type("Diffusion");
  f.tick();
  await flush();
  assert.deepEqual(f.searches, [[1, "title", "contains", "Diffusion"], [1, "annotationText", "contains", "Diffusion"]]);
  f.hits()[0].click();
  assert.deepEqual(f.added[0], { kind: "paper", paperKey: "1:C", title: "Diffusion", text: "Diffusion\n\nAn abstract for Diffusion" });
  assert.equal(f.doc.activeElement, f.view.elements.input);
  f.lookup.open("cite", "masking");
  await flush();
  f.key("Enter");
  assert.deepEqual(f.added[1], { kind: "annotation", paperKey: "1:A", title: "Attention", text: "Causal masking",
    position, pageLabel: "v", pageNumber: 5, attachmentID: 3 });
  assert.deepEqual(f.reads, []);
});

test("cite history keeps the exact selected passage and user entry, without sending anything", async () => {
  const f = makeView();
  f.lookup.open("cite", "chosen line");
  f.scope("all");
  await flush();
  f.key("Enter");
  assert.deepEqual(f.added, [{ kind: "passage", role: "user",
    entryID: "q", threadID: "primary", turnID: "turn-primary", paperKey: "1:A", title: "Attention",
    text: "A chosen line", position, attachmentID: 3, pageNumber: 5, pageLabel: "" }]);
  assert.deepEqual(f.opened, []);
});

test("restricting scope and keyboard navigation, Escape, outside focus and teardown", async () => {
  const f = makeView();
  f.lookup.open();
  f.scope("current");
  await flush();
  assert.deepEqual(f.reads, ["primary"]);
  assert.equal(f.hits().length, 3);
  f.key("ArrowDown");
  f.key("Enter");
  assert.equal(f.opened[0].kind, "question");
  f.lookup.open();
  f.key("Escape");
  assert.equal(f.doc.activeElement, f.view.elements.input);
  assert.ok(f.panel.hidden);
  f.lookup.open();
  f.doc.emit("focusin", { target: f.view.elements.input });
  assert.ok(f.panel.hidden);
  f.lookup.destroy();
  assert.equal(f.view.elements.root.children.length, 0);
  assert.deepEqual(f.doc.handlers, {});
});

test("ownership changes, partial failures and tab switches do not leak or navigate to stale threads", async () => {
  const f = makeView();
  const read = f.view.client.readThread;
  f.view.client.readThread = async id => {
    if (id === "other") throw new Error("/Users/me/socket");
    return read(id);
  };
  f.lookup.open();
  await flush();
  assert.equal(f.status.textContent, "部分内容暂时无法读取");
  f.owners.delete("primary");
  f.hits()[0].click();
  assert.deepEqual(f.opened, []);
  await flush();
  assert.deepEqual(f.hits(), []);
  f.owners.set("primary", "1:A");
  f.lookup.open();
  await flush();
  f.doc.defaultView.Zotero_Tabs.selectedID = "other-tab";
  f.key("Enter");
  assert.ok(f.panel.hidden);
  assert.deepEqual(f.opened, []);
});

test("at most two thread reads overlap on quick open, close and reopen, and jump errors are surfaced", async () => {
  const f = makeView();
  for (let i = 0; i < 10; i++) f.owners.set("extra" + i, "1:A");
  let active = 0, peak = 0;
  const read = f.view.client.readThread;
  f.view.client.readThread = async id => {
    peak = Math.max(peak, ++active);
    await flush();
    active--;
    return read(id);
  };
  f.lookup.open();
  await flush();
  f.lookup.close();
  f.lookup.open("search", "Residual");
  for (let i = 0; i < 12; i++) await flush();
  assert.equal(peak, 2);
  assert.equal(f.hits().length, 1);
  f.view.openReference = async () => { throw new Error("No longer available"); };
  f.key("Enter");
  await flush();
  assert.match(f.errors[0].message, /No longer available/);
});
