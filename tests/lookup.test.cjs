const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");

global.VersoModules = { Protocol: require("../content/protocol.js") };
require("../content/visualize.js");
require("../content/markdown.js");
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
    replaceChildren(...nodes) { this.textContent = ""; this.children = []; this.append(...nodes); },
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
  function hits(node = list) {
    return node.attrs.role === "option" ? [node] : node.children.flatMap(hits);
  }
  return { view, lookup, doc, panel, input, owners, reads, opened, added, errors, searches, find, hits,
    groups: () => list.children.filter(row => row.attrs.role === "group"),
    active: () => hits().find(node => node.id === input.attrs["aria-activedescendant"]),
    more: find(panel, "vso-lookup-more"), status: find(panel, "vso-lookup-status"), type, tick, key, scope };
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
  const mark = f.hits()[0].children[1].children[1];
  assert.equal(mark.tag, "mark");
  assert.equal(mark.textContent, "needle");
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
  assert.equal(f.opened[0].kind, "passage");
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

test("history groups a paper once across chats and keeps each recent question above its own answer", async () => {
  const f = makeView();
  f.owners.set("another", "1:A");
  f.lookup.open("cite");
  f.scope("all");
  await flush();
  const a = f.groups().find(node => node.attrs["aria-label"] === "Attention");
  assert.equal(f.groups().length, 2);
  assert.equal(a.children[0].children[2].textContent, "本文");
  assert.equal(a.children.filter(n => n.classes === "vso-lookup-heading").length, 1);
  assert.deepEqual(a.children.slice(1).map(pair => f.hits(pair).map(n => n.dataset.kind)),
    [["question", "answer", "passage"], ["question", "answer"]]);
  assert.equal(f.find(a, "vso-lookup-meta"), undefined);
  assert.equal(f.find(a, "vso-lookup-page").textContent, "第 5 页");
  assert.equal(f.find(f.active(), "vso-lookup-hint").textContent, "引用提问");
  assert.ok(f.hits().every(node => node.attrs.role === "option"));
  f.key("ArrowDown");
  assert.equal(f.find(f.active(), "vso-lookup-hint").textContent, "引用回答");
  f.key("Enter");
  assert.equal(f.added[0].entryID, "a");
  assert.equal(f.added[0].threadID, "primary");
});

test("a match deep in an answer keeps its question visible and Enter cites only the hit", async () => {
  const f = makeView();
  f.lookup.open("cite");
  f.scope("all");
  await flush();
  f.type("NEEDLE");
  f.tick();
  const [question, answer] = f.hits();
  assert.equal(f.hits().length, 2);
  assert.equal(question.parent, answer.parent);
  assert.equal(f.find(question, "vso-lookup-body").textContent, "How does other work?");
  assert.equal(f.find(answer, "vso-lookup-body").children[1].textContent, "needle");
  assert.equal(f.active(), answer);
  f.key("Enter");
  assert.equal(f.added.length, 1);
  assert.equal(f.added[0].kind, "answer");
  assert.ok(f.added[0].text.includes("needle") && f.added[0].text.length <= 6000);
  assert.doesNotMatch(f.added[0].text, /How does|Users|secret/);
  assert.deepEqual(f.reads.sort(), ["other", "primary"]);
});

test("moving to the question in a matched turn cites only that question", async () => {
  const f = makeView();
  f.lookup.open("cite", "Residual");
  f.scope("all");
  await flush();
  assert.equal(f.active().dataset.kind, "answer");
  const [question] = f.hits();
  question.emit("mousemove");
  assert.equal(f.active(), question);
  question.click();
  assert.equal(f.added.length, 1);
  assert.equal(f.added[0].text, "How does primary work?");
  assert.equal(f.added[0].entryID, "q");
  assert.equal(f.added[0].position, undefined);
});

test("folded papers leave keyboard navigation, and a new query reveals matching turns again", async () => {
  const f = makeView();
  f.view.context.title = "Attention: A Study";
  f.lookup.open("cite");
  f.scope("all");
  await flush();
  const heading = () => f.find(f.groups()[0], "vso-lookup-heading");
  assert.equal(f.find(heading(), "vso-lookup-title").textContent, "Attention");
  assert.equal(heading().title, "Attention: A Study");
  heading().click();
  assert.equal(heading().attrs["aria-expanded"], "false");
  assert.equal(f.active().dataset.paper, "1:B");
  f.key("ArrowUp");
  assert.equal(f.active().dataset.paper, "1:B");
  f.find(f.groups()[1], "vso-lookup-heading").click();
  assert.equal(f.input.attrs["aria-activedescendant"], undefined);
  f.key("Enter");
  assert.equal(f.added.length, 0);
  assert.ok(f.status.hidden);
  heading().click();
  assert.equal(f.active().dataset.paper, "1:A");
  heading().click();
  f.type("study");
  f.tick();
  assert.equal(heading().attrs["aria-expanded"], "true");
  assert.equal(f.find(heading(), "vso-lookup-title").children[1].textContent, "Study");
  f.key("Enter");
  assert.equal(f.added[0].title, "Attention: A Study");
});

test("history pagination never separates a question from its answer or merges equal turn IDs across chats", async () => {
  const f = makeView();
  for (let i = 0; i < 32; i++) f.owners.set("another" + i, "1:A");
  const read = f.view.client.readThread;
  f.view.client.readThread = async id => {
    const thread = await read(id);
    thread.turns[0].id = "same-id";
    return thread;
  };
  f.lookup.open("cite");
  f.scope("all");
  await flush();
  assert.equal(f.more.hidden, false);
  assert.equal(f.hits().length, 64);
  for (const pair of f.groups()[0].children.slice(1)) {
    const [q, a] = f.hits(pair);
    assert.equal(q.dataset.thread, a.dataset.thread);
    assert.deepEqual([q.dataset.kind, a.dataset.kind], ["question", "answer"]);
  }
  f.key("ArrowDown");
  f.more.click();
  assert.equal(f.hits().length, 68);
  assert.equal(f.active().dataset.kind, "answer");
  assert.equal(f.more.hidden, true);
});

test("formatting is removed from previews only, including title blocks, links and bold text", async () => {
  const f = makeView();
  const raw = "## 一、研究背景\n\n**论文标题：** Example\n\n作者对比了**两种方法**和[实验结果](https://example.com/)。";
  assert.equal(Lookup.preview(raw), "作者对比了两种方法和实验结果。");
  assert.match(Lookup.preview(raw, "研究背景"), /研究背景/u);
  assert.equal(Lookup.preview("## 只有标题"), "只有标题");
  assert.equal(Lookup.preview("> **加粗**\n\n- 第一项\n- 第二项"), "加粗 第一项 · 第二项");
  assert.match(Lookup.preview("x".repeat(1500) + "**关键字**", "关键字"), /^….{0,10}关键字$/u);
  f.view.client.readThread = async id => ({ id, turns: [{ id: "only", items: [
    { id: "a", type: "agentMessage", phase: "final", text: raw },
  ] }] });
  f.lookup.open("cite");
  f.scope("all");
  await flush();
  assert.equal(f.find(f.hits()[0], "vso-lookup-body").textContent, "作者对比了两种方法和实验结果。");
  f.key("Enter");
  assert.equal(f.added[0].text, raw);
});

test("group headings are never keyboard targets and show more keeps the chosen result", async () => {
  const f = makeView();
  f.owners.set("third", "1:C");
  for (let i = 0; i < 18; i++) f.owners.set("older" + i, "1:B");
  f.lookup.open();
  await flush();
  assert.equal(f.hits().length, 32);
  assert.equal(f.more.hidden, false);
  for (let i = 0; i < 31; i++) f.key("ArrowDown");
  const active = f.hits()[31].dataset;
  assert.ok(active.thread.startsWith("older"));
  f.more.click();
  assert.equal(f.hits().length, 43);
  assert.equal(f.more.hidden, true);
  assert.deepEqual(f.hits().find(node => node.attrs["aria-selected"] === "true").dataset, active);
  f.key("Enter");
  assert.equal(f.opened[0].threadID, active.thread);
  assert.equal(f.opened[0].kind, active.kind);
});

test("a slow current paper stays first without changing an explicit choice while loading", async () => {
  const f = makeView();
  const read = f.view.client.readThread;
  let finish;
  f.view.client.readThread = id => id === "primary"
    ? new Promise(resolve => { finish = () => resolve(read(id)); }) : read(id);
  f.lookup.open();
  await flush();
  f.tick();
  assert.deepEqual(f.groups().map(row => row.attrs["aria-label"]), ["BERT"]);
  f.key("ArrowDown");
  finish();
  await flush();
  assert.deepEqual(f.groups().map(row => row.attrs["aria-label"]), ["Attention", "BERT"]);
  f.key("Enter");
  assert.equal(f.opened[0].threadID, "other");
  assert.equal(f.opened[0].kind, "answer");
});
