const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const paper = { libraryID: 2, itemKey: "FIRST" };
const other = { libraryID: 2, itemKey: "SECOND" };
const quote = () => ({
  text: "FactStore", attachmentID: 7, pageNumber: 8, pageLabel: "viii",
  position: { pageIndex: 7, rects: [[5, 10, 20, 30]], nextPageRects: [[10, 2, 20, 4]] },
});
const ids = rows => Array.from(rows, row => row.threadID);

function fixture() {
  const f = { logs: [], writes: [], home: "", file: null };
  const ctx = vm.createContext({
    Zotero: { DataDirectory: { dir: "/store" } }, PathUtils: path,
    IOUtils: {
      exists: async file => f.file !== null,
      readJSON: async file => {
        if (f.file instanceof Error) throw f.file;
        return structuredClone(f.file);
      },
      makeDirectory: async () => {},
      writeJSON: async (file, data, options) => {
        f.writes.push({ file, options });
        if (f.beforeWrite) await f.beforeWrite();
        f.file = structuredClone(data);
      },
    },
  });
  for (const js of ["protocol", "paper-index"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../content/" + js + ".js"), "utf8"), ctx);
  }
  f.key = ctx.VersoModules.PaperIndex.key;
  f.open = async () => {
    const index = ctx.VersoModules.PaperIndex.create({
      getPreference: name => name === "codexHome" ? f.home : "",
      log: (msg, error) => f.logs.push(error),
    });
    await index.load();
    return index;
  };
  return f;
}

test("paper ownership survives restart, repeated opens and same-directory papers", async () => {
  const f = fixture();
  const index = await f.open();
  const selected = quote();
  index.record(paper, "branch", selected);
  selected.position.rects[0][0] = 9;
  index.record("2:FIRST", "main");
  index.record(other, "other");
  index.record(other, "main");
  index.record(paper, "branch");
  await index.flush();
  const copy = await f.open();
  assert.deepEqual(ids(copy.entries()).sort(), ["branch", "main", "other"]);
  assert.deepEqual(ids(copy.rows(paper)), ["branch", "main"]);
  assert.deepEqual(ids(copy.rows("2:SECOND")), ["other"]);
  assert.equal(copy.get("main").selection, null);
  assert.deepEqual(structuredClone(copy.get("branch").selection), quote());
  assert.equal(f.writes[0].file, "/store/verso/paper-chats.json");
  assert.equal(f.writes[0].options.tmpPath, f.writes[0].file + ".tmp");
  assert.equal(f.writes[0].options.flush, true);
  assert.equal(f.logs.length, 0);
});

test("anchor identity follows the physical passage, ignoring temporary selection IDs", () => {
  const { key } = fixture();
  const anchor = key(quote());
  assert.ok(anchor);
  assert.equal(key({ ...quote(), id: "temporary", pageLabel: "8" }), anchor);
  assert.notEqual(key({ ...quote(), attachmentID: 8 }), anchor);
  const moved = quote();
  moved.position.rects[0][0]++;
  assert.notEqual(key(moved), anchor);
  const cross = quote();
  cross.position.nextPageRects[0][0]++;
  assert.notEqual(key(cross), anchor);
  const next = quote();
  next.position.pageIndex++;
  assert.notEqual(key(next), anchor);
});

test("runtime changes isolate IDs and deletions across Codex stores", async () => {
  const f = fixture();
  let index = await f.open();
  index.record(paper, "same", quote());
  f.home = "/separate";
  assert.deepEqual(ids(index.entries()), []);
  assert.equal(index.get("same"), undefined);
  index.record(other, "same");
  await index.flush();
  index = await f.open();
  assert.deepEqual(ids(index.rows(other)), ["same"]);
  index.remove("same");
  await index.flush();
  index = await f.open();
  assert.equal(index.get("same"), undefined);
  f.home = "";
  assert.deepEqual(ids(index.entries()), ["same"]);
  assert.equal(index.get("same").paperKey, "2:FIRST");
});

test("corrupt, unsupported and unreadable files are never overwritten", async () => {
  for (const bad of [new Error("denied"), { version: 2, rows: [] }, { version: 1, rows: [{}] }]) {
    const f = fixture();
    f.file = bad;
    const index = await f.open();
    index.record(other, "new");
    await index.load();
    await index.flush();
    assert.equal(index.get("new").paperKey, "2:SECOND");
    assert.equal(f.logs.length, 1);
    assert.equal(f.writes.length, 0);
    assert.equal(f.file, bad);
  }
});

test("changes during an atomic write are serialized and the newest state wins", async () => {
  const f = fixture();
  const index = await f.open();
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  f.beforeWrite = () => new Promise(resolve => { release = resolve; entered(); });
  index.record(paper, "old");
  await waiting;
  f.beforeWrite = null;
  index.record(paper, "new", quote());
  index.remove("old");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.writes.length, 1);
  release();
  await index.flush();
  assert.deepEqual(ids((await f.open()).rows(paper)), ["new"]);
});

test("main chat pins keep the exact turn, survive reopening and disappear on revert or removal", async () => {
  const f = fixture();
  const index = await f.open();
  index.record(paper, "main");
  index.record(paper, "branch", quote());
  const line = quote();
  const second = { ...quote(), text: "Second passage" };
  const messages = [{ turnID: "turn1", selections: [line, second] }];
  assert.equal(index.recordQuotes(other, "main", messages), false);
  assert.equal(index.recordQuotes(paper, "branch", messages), false);
  assert.equal(index.recordQuotes(paper, "main", messages), true);
  assert.equal(index.recordQuotes(paper, "main", messages), false);
  index.recordQuotes(paper, "main", [{ turnID: "turn2", selections: [line] }]);
  index.record(paper, "main");
  line.position.rects[0][0] = 500;
  await index.flush();
  const copy = await f.open();
  assert.deepEqual(structuredClone(copy.get("main").references), [
    { turnID: "turn1", selection: quote() }, { turnID: "turn1", selection: second },
    { turnID: "turn2", selection: quote() },
  ]);
  assert.equal(copy.forgetTurn("main", "turn2"), true);
  assert.equal(copy.get("main").references.length, 2);
  copy.remove("main");
  await copy.flush();
  assert.equal((await f.open()).get("main"), undefined);
});
