const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const fs = require("node:fs");
const Protocol = require("../content/protocol.js");
const script = fs.readFileSync(require.resolve("../content/answer-tools.js"), "utf8");
const lookup = fs.readFileSync(require.resolve("../content/lookup.js"), "utf8");

class Element {
  constructor(className = "", text = "") {
    this.classes = className.split(" ");
    this.textContent = text;
    this.children = [];
    this.style = {};
    this.listeners = new Map();
  }
  append(...elements) {
    for (const element of elements) { element.parent = this; this.children.push(element); }
  }
  get childElementCount() { return this.children.length; }
  set className(name) { this.classes = name.split(" "); }
  createElementNS(ns, tag) {
    assert.equal(ns, "http://www.w3.org/1999/xhtml");
    assert.equal(tag, "dialog");
    return new Element();
  }
  get isConnected() { return Boolean(this.parent?.isConnected || this.root); }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  setAttribute(name, value) { this[name] = value; }
  matches(selector) { return this.classes.includes(selector.slice(1)); }
  querySelector(selector) {
    for (const child of this.children) {
      const result = child.matches(selector) ? child : child.querySelector(selector);
      if (result) return result;
    }
    return null;
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector); }
  contains(node) { return node === this || Boolean(node?.parent && this.contains(node.parent)); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  removeEventListener(type, fn) { if (fn === this.listeners.get(type)) this.listeners.delete(type); }
  dispatch(type, event = {}) { return this.listeners.get(type)?.(event); }
  click() { return this.dispatch("click"); }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }; }
}

const passage = {
  text: "A < B & C", pageNumber: 7, pageLabel: "iv", attachmentID: 19,
  position: { pageIndex: 6, rects: [[1, 2, 3, 4]] },
};
const plainText = entry => entry.text.replace("file:///PRIVATE", "Figure");

function fixture(selections = [passage], libraryID = 1) {
  const errors = [], follows = [], notes = [], writes = [];
  const parent = {
    id: 7, libraryID, key: "ARTICLE8", isRegularItem: () => true, isEditable: () => true,
  };
  const pdf = { id: 19, parentItemID: 7, libraryID, key: "PDF12345", isPDFAttachment: () => true };
  const picker = { file: "/export/chat.md", returnOK: 0, returnReplace: 2, init() {}, appendFilter() {}, show: async () => 0 };
  const context = {
    VersoModules: { Protocol },
    ChromeUtils: { importESModule: () => ({ FilePicker: function () { return picker; } }) },
    IOUtils: { writeUTF8: async (...args) => writes.push(args) },
    setTimeout: fn => fn(),
    Zotero: {
      Libraries: { userLibraryID: 1, get: id => ({ name: "My library", groupID: id === 2 ? 91 : undefined }) },
      Items: { get: id => [parent, pdf].find(item => item.id === id) },
      Item: class {
        constructor(type) { assert.equal(type, "note"); }
        setNote(html) { this.html = html; }
        async saveTx() { notes.push(this); }
      },
    },
  };
  vm.runInNewContext(lookup, context);
  vm.runInNewContext(script, context);
  const tools = context.VersoModules.AnswerTools;
  const doc = new Element(), root = new Element(), transcript = new Element();
  const article = new Element("vso-message"), actions = new Element(), body = new Element("vso-message-content");
  doc.root = true;
  doc.append(root);
  root.append(transcript);
  let selection = null;
  doc.defaultView = { getSelection: () => selection };
  const turn = {
    id: "turn-1", status: "completed",
    items: [
      { type: "userMessage", content: "Why <attention>?", selections },
      { type: "agentMessage", text: "internal commentary", phase: "commentary" },
      { type: "agentMessage", id: "answer-2", text: "One. Two. file:///PRIVATE" },
    ],
  };
  const view = {
    doc, manager: { locale: "en" }, elements: { root, transcript }, threadID: "thread-1", thread: { turns: [turn] },
    context: { itemID: 7, itemKey: "ARTICLE8", libraryID, title: "A/B", attachmentID: 19, pdfPath: "/PRIVATE" },
    contextEpoch: 1, showError: e => errors.push(e), followUp: async ref => follows.push(ref),
  };
  const create = (_doc, _tag, name, text) => new Element(name, text);
  tools.decorate(view, article, actions, Protocol.flattenTurns([turn]).at(-1),
    { create, createUIIcon: () => new Element(), plainText });
  article.append(body, actions);
  transcript.append(article);
  const find = name => root.querySelector(".vso-" + name);
  const select = (node = body) => {
    selection = { rangeCount: 1, toString: () => " Two. ", getRangeAt: () => ({
      commonAncestorContainer: node, getBoundingClientRect: () => node.getBoundingClientRect(),
    }) };
    transcript.dispatch("mouseup", { button: 0, target: body });
  };
  const note = () => {
    find("answer-more").click();
    find("answer-actions").children[1].click();
  };
  return { tools, parent, pdf, view, find, select, note, errors, follows, notes, writes, picker, context };
}

test("a selection in one answer offers follow-up without changing the original turn", async () => {
  const f = fixture();
  f.select(f.view.elements.transcript); // Selection spans multiple messages.
  assert.equal(f.find("answer-actions"), null);
  f.select();
  await f.find("answer-actions").children[0].click();
  assert.equal(f.follows.length, 1);
  assert.deepEqual({ ...f.follows[0] }, {
    kind: "answer", role: "assistant", title: "A/B", paperKey: "1:ARTICLE8", text: "Two.",
    threadID: "thread-1", turnID: "turn-1", entryID: "answer-2", question: "Why <attention>?",
  });
  assert.equal(f.view.thread.turns.length, 1);
  assert.equal(f.find("answer-actions"), null);
  assert.equal(f.view.doc.listeners.size, 0);
});

test("whole answers use cleaned text, detached sources are never attributed to this PDF", async () => {
  const f = fixture([{ ...passage, source: { kind: "answer", title: "Other paper" } }]);
  f.find("answer-more").click();
  await f.find("answer-actions").children[0].click();
  assert.equal(f.follows[0].text, "One. Two. Figure");
  assert.equal(f.follows[0].attachmentID, undefined);
  f.note();
  await f.find("note-save").click();
  assert.match(f.notes[0].html, /\[S1\] Quoted AI response · Other paper/);
  assert.doesNotMatch(f.notes[0].html, /page=7|Passage/);
  f.view.followUp = async () => { throw new Error("Cannot create draft"); };
  f.find("answer-more").click();
  await f.find("answer-actions").children[0].click();
  assert.equal(f.errors[0].message, "Cannot create draft");
});

test("note confirmation preserves the source, separates edits and escapes all HTML", async () => {
  const f = fixture();
  f.select();
  f.find("answer-actions").children[1].click();
  assert.equal(f.notes.length, 0);
  assert.equal(f.find("note-answer").value, "Two.");
  f.find("note-answer").value = "<img src=x onerror='bad'>\nTwo.";
  f.find("note-thoughts").value = "<script>mine</script>";
  const save = f.find("note-save");
  await Promise.all([save.click(), save.click()]);
  assert.equal(f.notes.length, 1);
  const { parentID, libraryID, html } = f.notes[0];
  assert.equal(parentID, 7);
  assert.equal(libraryID, 1);
  assert.match(html, /Why &lt;attention&gt;\?/);
  assert.match(html, /<blockquote><p>A &lt; B &amp; C<\/p><\/blockquote>/);
  assert.match(html, /zotero:\/\/open-pdf\/library\/items\/PDF12345\?page=7/);
  assert.match(html, /p\. iv/);
  assert.match(html, /AI response.*&lt;img.*<br>Two\..*My thoughts.*&lt;script&gt;mine/);
  assert.doesNotMatch(html, /<img|<script|PRIVATE/);
  assert.equal(f.find("note-dialog"), null);
});

test("cancel, switch, revoked permission and standalone PDF never create notes", async () => {
  const f = fixture();
  f.note();
  f.find("note-cancel").click();
  f.note();
  f.view.threadID = "thread-2";
  await f.find("note-save").click();
  assert.equal(f.find("note-dialog"), null);
  f.view.threadID = "thread-1";
  f.note();
  f.parent.isEditable = () => false;
  await f.find("note-save").click();
  assert.match(f.find("note-status").textContent, /editable parent/);
  f.find("note-cancel").click();
  f.parent.isEditable = () => true;
  f.parent.isRegularItem = () => false;
  f.note();
  assert.match(f.errors[0].message, /editable parent/);
  assert.equal(f.notes.length, 0);
});

test("dismissal detaches events and stale panels cannot follow up after a thread switch", async () => {
  const f = fixture();
  f.find("answer-more").click();
  f.find("answer-more").click();
  assert.equal(f.find("answer-actions"), null);
  f.select();
  f.view.threadID = "thread-2";
  await f.find("answer-actions").children[0].click();
  assert.equal(f.follows.length, 0);
  f.select();
  assert.equal(f.find("answer-actions"), null);
  f.view.threadID = "thread-1";
  f.select();
  assert.ok(f.find("answer-actions"));
  f.tools.dispose(f.view);
  assert.equal(f.view.doc.listeners.size, 0);
  assert.equal(f.view.elements.transcript.listeners.size, 0);
  assert.equal(f.find("answer-actions"), null);
});

test("branch sources are listed once, and a shared note can only be saved under its owning paper", async () => {
  const source = { text: "another answer", source: { kind: "answer", title: "Other" } };
  const f = fixture([source], 2);
  f.view.branch = { selection: source };
  f.view.manager.locale = "zh-CN";
  f.note();
  assert.match(f.find("note-shared").textContent, /群组/);
  assert.equal(f.find("note-preview").childElementCount, 2);
  f.view.manager.paperChatOwners = () => new Map([["thread-1", "2:OTHER"]]);
  await f.find("note-save").click();
  assert.match(f.find("note-status").textContent, /权限/);
  assert.equal(f.notes.length, 0);
});

test("export logs visible messages and scoped PDF links, never crop bytes, local paths or commentary", async () => {
  const f = fixture([passage, { ...passage, pageNumber: 5, text: "region label", region: true }], 2);
  f.view.thread.turns.push({ id: "turn-2", items: [
    { type: "userMessage", content: "And then? /Users/example/PRIVATE" },
    { type: "agentMessage", text: "Next <script> ![tracking](https://example.test/pixel)" },
  ] });
  assert.equal(await f.tools.exportChat(f.view, plainText), true);
  const [[path, markdown, options]] = f.writes;
  assert.equal(path, f.picker.file);
  assert.equal(f.picker.defaultString, "A B.md");
  assert.equal(options.mode, "create");
  assert.match(markdown, /groups\/91\/items\/PDF12345\?page=7/);
  assert.match(markdown, /PDF region.*page=5/);
  assert.match(markdown, /> A &lt; B & C/);
  assert.match(markdown, /One\. Two\. Figure[\s\S]*And then\?[\s\S]*Next &lt;script&gt;/);
  assert.doesNotMatch(markdown, /region label|PRIVATE|commentary|<script>|!\[tracking/);
});

test("export respects cancellation, paper changes, filtered attachment links and confirmed overwrite", async () => {
  const f = fixture();
  f.picker.show = async () => 1;
  assert.equal(await f.tools.exportChat(f.view, plainText), false);
  f.picker.show = async () => { f.view.contextEpoch++; return 0; };
  assert.equal(await f.tools.exportChat(f.view, plainText), false);
  assert.equal(f.writes.length, 0);
  f.pdf.parentItemID = 44;
  f.picker.show = async () => 2;
  assert.equal(await f.tools.exportChat(f.view, plainText), true);
  assert.equal(f.writes[0][2].mode, "overwrite");
  assert.doesNotMatch(f.writes[0][1], /zotero:\/\//);
});
