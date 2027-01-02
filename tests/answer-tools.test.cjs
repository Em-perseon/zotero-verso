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

function fixture(selections = [passage], libraryID = 1, shared = {}) {
  const prefs = shared.prefs ||= new Map();
  const notes = shared.notes ||= [];
  const errors = [], follows = [], writes = [];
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
      Notes: { _editorInstances: [] },
      DB: {
        executeTransaction(write, options) {
          const result = (shared.pending || Promise.resolve()).then(write).then(() => options?.onCommit?.());
          shared.pending = result.catch(() => {});
          return result;
        },
      },
      Items: {
        get: id => [parent, pdf, ...notes].find(item => item.id === id),
        getByLibraryAndKey: (library, key) => notes.find(n => n.libraryID === library && n.key === key),
        loadDataTypes: async () => {},
      },
      Item: class {
        constructor(type) { assert.equal(type, "note"); }
        setNote(html) { this.html = html; }
        get parentItemID() { return this.parentID; }
        isNote() { return true; }
        isEditable() { return true; }
        getNote() { return this.html; }
        async save() {
          if (this.id) return;
          this.id = 100 + notes.length;
          this.key = "NOTE0" + this.id;
          notes.push(this);
        }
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
    doc, manager: { locale: "en", getPreference: key => prefs.get(key), setPreference: (key, value) => prefs.set(key, value) },
    elements: { root, transcript }, threadID: shared.threadID || "thread-1", thread: { turns: [turn] },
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
  return { tools, parent, pdf, view, find, select, note, prefs, errors, follows, notes, writes, picker, context };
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

test("a paper keeps one reading note across sessions, chats and renames, including last-minute edits", async () => {
  const shared = {};
  const f = fixture([passage], 1, shared);
  f.note();
  await f.find("note-save").click();
  const [note] = f.notes;
  assert.match(note.html, /^<h1>Reading notes · A\/B<\/h1><h2>01\s/);
  note.setNote(note.html.replace("Reading notes · A/B", "Renamed by reader"));
  const other = fixture([], 1, { ...shared, threadID: "thread-2" });
  other.view.context.attachmentID = 51;
  other.note();
  const rich = '<div data-citation-items="%5B%5D" data-schema-version="10">' + note.html +
    '<p><strong>My changes</strong><img data-attachment-key="MYIMAGE1"></p>';
  other.context.Zotero.Notes._editorInstances.push({ _item: note, saveSync: () => note.setNote(rich + "</div>") });
  other.find("note-answer").value = "Second explanation";
  await other.find("note-save").click();
  assert.equal(f.notes.length, 1);
  assert.ok(note.html.startsWith(rich + "<hr><h2>02"));
  assert.match(note.html, /Second explanation<\/p><\/div>$/);
});

test("deleting an earlier section and formatting the last title keeps numbering distinct", async () => {
  const f = fixture();
  f.note();
  await f.find("note-save").click();
  f.notes[0].setNote("<h1>My title</h1><h2><strong>02　Revised</strong></h2>");
  f.note();
  await f.find("note-save").click();
  assert.match(f.notes[0].html, /Revised.*<hr><h2>03/);
});

test("only a confirmed, nonempty first save creates a note and binding", async () => {
  const f = fixture();
  let constructions = 0;
  f.context.Zotero.Item = class extends f.context.Zotero.Item {
    constructor(type) { super(type); constructions++; }
  };
  f.note();
  assert.equal(f.find("note-target"), null);
  f.find("note-cancel").click();
  f.note();
  f.find("note-answer").value = "   ";
  f.find("note-answer").dispatch("input");
  await f.find("note-save").click();
  assert.equal(f.find("note-save").disabled, true);
  assert.equal(constructions, 0);
  assert.equal(f.notes.length, 0);
  assert.equal(f.prefs.size, 0);
  f.find("note-answer").value = "First answer";
  f.find("note-answer").dispatch("input");
  await f.find("note-save").click();
  assert.equal(constructions, 1);
  assert.equal(f.prefs.size, 1);
  assert.match(f.notes[0].html, /First answer/);
  f.note();
  f.find("note-cancel").click();
  assert.equal(constructions, 1);
  assert.doesNotMatch(f.notes[0].html, /<hr>/);
});

test("a same-title note is not adopted, and libraries with matching paper keys stay separate", async () => {
  const shared = {};
  const f = fixture([], 1, shared);
  const own = new f.context.Zotero.Item("note");
  own.parentID = 7;
  own.libraryID = 1;
  own.setNote("<h1>Reading notes · A/B</h1><p>Personal</p>");
  await own.save();
  const group = fixture([], 2, shared);
  for (const view of [f, group, f]) {
    view.note();
    await view.find("note-save").click();
  }
  assert.equal(f.notes.length, 3);
  assert.equal(own.html, "<h1>Reading notes · A/B</h1><p>Personal</p>");
  assert.match(f.notes[1].html, /<h2>02/);
  assert.doesNotMatch(f.notes[2].html, /<h2>02/);
  assert.equal(f.notes[2].libraryID, 2);
});

test("moving or trashing a note never creates a replacement before the next confirmed save", async () => {
  for (const change of [
    note => { note.deleted = true; }, note => { note.parentID = 8; }, note => { note.libraryID = 42; },
  ]) {
    const f = fixture();
    f.note();
    await f.find("note-save").click();
    const [old] = f.notes;
    const original = old.html;
    change(old);
    f.note();
    assert.equal(f.notes.length, 1);
    await f.find("note-save").click();
    f.note();
    await f.find("note-save").click();
    assert.equal(f.notes.length, 2);
    assert.equal(old.html, original);
    assert.match(f.notes[1].html, /<h2>02/);
  }
});

test("a read-only note or a damaged schema wrapper is left unchanged without creating duplicates", async () => {
  const f = fixture();
  f.note();
  await f.find("note-save").click();
  const [note] = f.notes;
  note.setNote('<div data-schema-version="10"><p>Missing end tag</p>');
  const old = note.html;
  f.note();
  await f.find("note-save").click();
  assert.match(f.find("note-status").textContent, /left unchanged/);
  note.isEditable = () => false;
  await f.find("note-save").click();
  assert.match(f.find("note-status").textContent, /read-only/);
  assert.equal(note.html, old);
  assert.equal(f.notes.length, 1);
});

test("competing first saves serialize, and a delayed save cannot follow a paper switch", async () => {
  const shared = {};
  const first = fixture([], 1, shared), second = fixture([], 1, shared);
  first.note();
  second.note();
  first.find("note-answer").value = "earlier";
  second.find("note-answer").value = "later";
  await Promise.all([first.find("note-save").click(), second.find("note-save").click()]);
  assert.equal(shared.notes.length, 1);
  assert.match(shared.notes[0].html, /earlier.*<hr>.*later/);
  first.note();
  first.find("note-answer").value = "stale";
  const saving = first.find("note-save").click();
  first.view.contextEpoch++;
  await saving;
  assert.doesNotMatch(shared.notes[0].html, /stale/);
  assert.equal(first.find("note-dialog"), null);
});

test("a failed save never pins a note, and a failed preference write cannot invite a duplicate save", async () => {
  const f = fixture();
  const save = f.context.Zotero.Item.prototype.save;
  f.context.Zotero.Item.prototype.save = async () => { throw new Error("Disk full"); };
  f.note();
  await f.find("note-save").click();
  assert.equal(f.prefs.size, 0);
  assert.match(f.find("note-status").textContent, /Disk full/);
  f.context.Zotero.Item.prototype.save = save;
  f.view.manager.setPreference = () => { throw new Error("Preferences locked"); };
  await f.find("note-save").click();
  assert.equal(f.notes.length, 1);
  assert.match(f.find("note-status").textContent, /Note saved/);
  assert.equal(f.find("note-save").disabled, true);
  assert.equal(f.find("note-cancel").disabled, false);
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

test("Markdown and its suggested filename omit paths in titles, sources and PDF selections", async () => {
  const f = fixture([
    { ...passage, text: "See /Users/PRIVATE/paper.tex for details" },
    { text: "Original finding", source: { kind: "answer", title: "Other file:///PRIVATE/title.pdf" } },
  ]);
  f.view.context.title = "A paper /home/PRIVATE/draft.pdf";
  assert.equal(await f.tools.exportChat(f.view, plainText), true);
  const markdown = f.writes[0][1];
  assert.match(markdown, /A paper/);
  assert.match(markdown, /See .* for details/);
  assert.match(markdown, /Other .*\n\n> Original finding/);
  assert.doesNotMatch(markdown, /PRIVATE/);
  assert.doesNotMatch(f.picker.defaultString, /PRIVATE/);
});
