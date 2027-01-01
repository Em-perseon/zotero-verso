const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../content/visualize.js"), "utf8");
const root = "/demo/.codex";
const threadID = "demo-1";
const relative = "visualizations/2026/12/30/demo-1/chart.html";
const file = root + "/" + relative;
const ref = { path: file, title: "Example", mode: "wide" };
const marker = value => "\uE200visualize\uE202" + JSON.stringify(value) + "\uE201";
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));

function load(extras = {}) {
  const host = vm.createContext({ TextEncoder, TextDecoder, ...extras });
  vm.runInContext(source, host);
  return host.VersoModules.Visualize;
}

test("keeps Markdown and multiple original charts in order, including CRLF and title-free references", () => {
  const parts = load().split(`**before**\r\n\r\n${marker(ref)}\r\ntext\r\n${marker({ path: file })}\r\n  after`);
  assert.deepEqual(plain(parts), [
    { kind: "text", text: "**before**" },
    { kind: "visual", path: file, title: "Example", wide: true },
    { kind: "text", text: "text" },
    { kind: "visual", path: file, title: "", wide: false },
    { kind: "text", text: "  after" },
  ]);
});

test("ignores inline tokens and fenced examples and recovers after malformed references", () => {
  const token = marker(ref);
  for (const text of ["plain", "prefix " + token, "    " + token, token + " suffix",
    "~~~js\n" + token + "\n~~~", "````\n```\n" + token + "\n````"]) {
    assert.deepEqual(plain(load().split(text)), [{ kind: "text", text }]);
  }
  const result = load().split("~~~js\n" + token + "\n~~~\n\uE200visualize\uE202bad\uE201\n" + token);
  assert.equal(result[1].path, "");
  assert.equal(result[2].path, file);
});

function fixture(options = {}, reference = ref, host = {}) {
  const port = { close() { this.closed = true; } };
  const doc = {
    defaultView: {
      MessageChannel: class { port1 = port; port2 = { close() {} }; },
      setTimeout(callback) { return callback; },
      clearTimeout() {},
    },
    createElementNS(_ns, tag) { return this.createElement(tag); },
    createElement(tag) {
      const classes = new Set();
      return {
        tag, ownerDocument: doc, children: [], dataset: {}, style: {}, attrs: {}, events: {},
        classList: {
          toggle(name, value) { if (value) classes.add(name); else classes.delete(name); },
          contains(name) { return classes.has(name); },
        },
        append(...elements) { this.children.push(...elements); },
        replaceChildren(...elements) { this.children = elements; },
        setAttribute(key, value) { this.attrs[key] = value; },
        hasAttribute(key) { return key in this.attrs; },
        addEventListener(name, fn) { this.events[name] = fn; },
        removeEventListener(name) { delete this.events[name]; },
        remove() { this.removed = true; },
      };
    },
  };
  const parent = doc.createElement("article");
  const view = load(host).mount(parent, reference, { threadID, root, unavailable: "无法显示", ...options });
  return { section: parent.children[0], view, port };
}

test("rejects wrong threads, wrong roots, traversal, malformed dates and alternate extensions before any read", async () => {
  let reads = 0;
  for (const invalid of [file.replace(threadID, "demo-2"), file.replace(root, root + "2"),
    file.replace("12/30", "00/30"), file.replace("2026/", ""), file + "/../other.html",
    file + ":a.html", file + ".txt", file + "\0.html", file + "\\..\\other.html", "file://" + file,
    "https://invalid.example/test.html", "", undefined]) {
    const { section } = fixture({ readFile() { reads++; } }, { path: invalid });
    await settle();
    assert.equal(section.children[0].textContent, "无法显示", invalid);
  }
  assert.equal(reads, 0);
});

test("reads a Windows path, encapsulates chart markup, resizes, expands without reloading and disposes", async () => {
  const windowsPath = ("D:" + file).replaceAll("/", "\\");
  const html = "<script>document.body.dataset.ready = 'ok'</script><input type=range>";
  const { section, view, port } = fixture({
    root: "D:\\demo\\.codex\\", readFile: async target => { assert.equal(target, windowsPath); return html; },
    expand: "放大", collapse: "收起",
  }, { ...ref, path: windowsPath });
  await settle();
  const [toolbar, frame] = section.children;
  assert.equal(frame.attrs.sandbox, "allow-scripts");
  assert.equal(frame.attrs.type, "content");
  assert.equal(frame.attrs.referrerpolicy, "no-referrer");
  let connected = false;
  frame.contentWindow = { postMessage() { connected = true; } };
  frame.contentDocument = { URL: "about:blank" };
  frame.events.load();
  assert.equal(connected, false);
  frame.contentDocument = null;
  frame.events.load();
  assert.equal(connected, true);
  assert.ok(!frame.srcdoc.includes(html));
  assert.match(frame.srcdoc, /frame-src 'none'/u);
  assert.match(frame.srcdoc, /connect-src 'none'/u);
  const inner = JSON.parse(frame.srcdoc.match(/child\.srcdoc = (".*");/u)[1]);
  assert.ok(inner.endsWith(html));
  port.onmessage({ data: 192.5 });
  assert.equal(frame.style.height, "193px");
  port.onmessage({ data: "40000px" });
  assert.equal(frame.style.height, "193px");
  port.onmessage({ data: 40000 });
  assert.equal(frame.style.height, "6000px");
  const button = toolbar.children[1];
  button.events.click();
  assert.equal(button.attrs["aria-label"], "收起");
  assert.equal(button.attrs["aria-expanded"], "true");
  assert.equal(section.children[1], frame);
  port.onmessage({ data: "close" });
  assert.equal(button.attrs["aria-label"], "放大");
  assert.equal(button.attrs["aria-expanded"], "false");
  view.dispose();
  view.dispose();
  assert.ok(frame.removed && section.removed && port.closed);
});

test("Gecko request observer blocks only its own frame descendants and releases on cleanup", async () => {
  let listener;
  const obs = {
    addObserver(value) { listener = value; },
    removeObserver(value) { assert.equal(listener, value); listener = null; },
  };
  const { section, view } = fixture({ readFile: async () => "<p>Chart</p>" }, ref, { Services: { obs }, Ci: {} });
  await settle();
  const frame = section.children[1];
  frame.browsingContext = { id: 42 };
  const cancelled = [];
  for (const context of [{ id: 45 }, { id: 46, parent: frame.browsingContext }, frame.browsingContext]) {
    listener.observe({ QueryInterface: () => ({
      loadInfo: { frameBrowsingContext: context },
      cancel() { cancelled.push(context.id); },
    }) });
  }
  assert.deepEqual(cancelled, [46, 42]);
  view.dispose();
  assert.equal(listener, null);
});

test("expired files and oversized UTF-8 fallback quietly, late reads cannot recreate disposed charts", async () => {
  for (const readFile of [() => { throw new Error("secret"); }, () => " ", () => "文".repeat(350000)]) {
    const { section } = fixture({ readFile });
    await settle();
    assert.equal(section.children[0].textContent, "无法显示");
  }
  let complete;
  const { section, view } = fixture({ readFile: () => new Promise(r => { complete = r; }) });
  view.dispose();
  complete("<p>too late</p>");
  await settle();
  assert.equal(section.children.length, 0);
});

test("native read rejects linked parents and files, oversized files and invalid UTF-8", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "verso-visual-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const filePath = path.join(home, relative);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const reads = [];
  const host = {
    Cc: { "@mozilla.org/file/local;1": { createInstance: () => ({
      initWithPath(file) { this.stat = fs.lstatSync(file); },
      isSymlink() { return this.stat.isSymbolicLink(); },
      isFile() { return this.stat.isFile(); },
      isDirectory() { return this.stat.isDirectory(); },
    }) } },
    Ci: {}, PathUtils: path, IOUtils: { async read(file, { maxBytes }) {
      reads.push(file);
      return fs.readFileSync(file).subarray(0, maxBytes);
    } },
  };
  const open = async () => {
    const { section, view } = fixture({ root: home }, { ...ref, path: filePath }, host);
    await settle();
    const result = section.children.at(-1).tag;
    view.dispose();
    return result;
  };
  fs.writeFileSync(filePath, "<p>saved original</p>");
  assert.equal(await open(), "iframe");
  fs.writeFileSync(filePath, Buffer.from([0xff, 0xfe]));
  assert.equal(await open(), "p");
  fs.writeFileSync(filePath, "x".repeat(1024 * 1024 + 1));
  assert.equal(await open(), "p");
  fs.unlinkSync(filePath);
  if (process.platform === "win32") return;
  fs.writeFileSync(path.join(home, "other.html"), "<p>unrelated</p>");
  fs.symlinkSync(path.join(home, "other.html"), filePath);
  assert.equal(await open(), "p");
  const directory = path.dirname(filePath);
  fs.renameSync(directory, directory + "-original");
  fs.symlinkSync(directory + "-original", directory);
  assert.equal(await open(), "p");
  assert.equal(reads.length, 3);
});

test("the isolated chart uses installed Visualize styles and falls back safely if they are unavailable", async () => {
  const css = path.posix.join(root, "plugins/cache/openai-curated-remote/visualize/1.12.0/skills/visualize/assets/visualize.css");
  const native = ":root { --viz-series-1: royalblue }";
  for (const sheet of [native, null, "</style><script>bad()</script>"]) {
    const host = {
      PathUtils: path.posix, Ci: {},
      Cc: { "@mozilla.org/file/local;1": { createInstance: () => ({
        initWithPath(target) { this.target = target; },
        isSymlink: () => false,
        isDirectory() { return !this.isFile(); },
        isFile() { return this.target === file || this.target === css; },
      }) } },
      IOUtils: {
        getChildren: async dir => [dir + "/1.9.0", dir + "/1.12.0", dir + "/invalid"],
        read: async target => {
          if (target === file) return Buffer.from("<p>Original figure</p>");
          if (target !== css || !sheet) throw new Error("unavailable");
          return Buffer.from(sheet);
        },
      },
    };
    const { section, view } = fixture({}, ref, host);
    await settle();
    const frame = section.children[1];
    const inner = JSON.parse(frame.srcdoc.match(/child\.srcdoc = (".*");/u)[1]);
    assert.equal(inner.includes(native), sheet === native);
    assert.equal(inner.includes("bad()"), false);
    assert.ok(inner.endsWith("<p>Original figure</p>"));
    assert.equal(frame.attrs.sandbox, "allow-scripts");
    view.dispose();
  }
});
