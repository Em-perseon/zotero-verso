#!/usr/bin/env node
import { readingSample, seedConversation, threadID, secondThreadID, secondTurnID } from "./fixture.mjs";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const argv = process.argv.slice(2);
const command = argv.shift();
function option(name, fallback = "") {
  const i = argv.indexOf(name);
  if (i === -1) return fallback;
  const value = argv[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${name}`);
  argv.splice(i, 2);
  return value;
}
const run = path.resolve(option("--run", path.join(root, "output/verification/current")));
const windowKind = option("--window", "main");
const entry = option("--entry", "library");
const fixturePDF = option("--pdf");
const captureLabel = option("--capture");
const captureWhen = option("--capture-when");
const scratch = path.join(run, "scratch");
const statePath = path.join(run, "instance.json");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
function state() {
  const value = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(value.run, run);
  assert.equal(value.profile, path.join(scratch, "profile"));
  return value;
}
function record(action, result) {
  fs.appendFileSync(path.join(run, "actions.jsonl"), `${JSON.stringify({ time: new Date().toISOString(), action, result })}\n`);
}
function fingerprint() {
  const hash = crypto.createHash("sha256");
  const tracked = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" });
  assert.equal(tracked.status, 0, "git ls-files failed");
  // Built JavaScript is not tracked, so the fingerprint stays stable across check and build runs.
  for (const relative of tracked.stdout.split("\0").filter(Boolean).sort()) {
    const file = path.join(root, relative);
    const linkedDirectory = fs.lstatSync(file).isSymbolicLink() && fs.statSync(file).isDirectory();
    const contents = linkedDirectory ? fs.readlinkSync(file) : fs.readFileSync(file);
    hash.update(relative).update(contents);
  }
  return hash.digest("hex");
}

class Marionette {
  queue = [];
  waiting = [];
  buffer = Buffer.alloc(0);
  id = 0;
  constructor(port) {
    this.socket = net.connect(port, "127.0.0.1");
    this.socket.on("error", error => this.fail(error));
    this.socket.on("close", () => this.fail(new Error("Marionette connection closed")));
    this.socket.on("data", chunk => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      while (true) {
        const colon = this.buffer.indexOf(":");
        if (colon < 0) return;
        const size = Number(this.buffer.subarray(0, colon).toString());
        if (!Number.isSafeInteger(size) || size < 0) return this.fail(new Error("Invalid Marionette frame"));
        if (this.buffer.length < colon + size + 1) return;
        const packet = JSON.parse(this.buffer.subarray(colon + 1, colon + size + 1));
        this.buffer = this.buffer.subarray(colon + size + 1);
        if (this.waiting.length) this.waiting.shift().resolve(packet);
        else this.queue.push(packet);
      }
    });
  }
  fail(error) { this.error = error; for (const pending of this.waiting.splice(0)) pending.reject(error); }
  next() {
    if (this.error) return Promise.reject(this.error);
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.socket.destroy(); reject(new Error("Marionette timed out after 30 seconds")); }, 30000);
      this.waiting.push({ resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    });
  }
  async call(name, parameters = {}) {
    const id = ++this.id;
    const body = Buffer.from(JSON.stringify([0, id, name, parameters]));
    this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
    const packet = await this.next();
    assert.equal(packet[1], id);
    if (packet[2]) throw new Error(`${name}: ${JSON.stringify(packet[2])}`);
    return packet[3];
  }
  async evaluate(script, args = [], async = false) {
    const response = await this.call(async ? "WebDriver:ExecuteAsyncScript" : "WebDriver:ExecuteScript", { script, args });
    return response.value;
  }
  async close() {
    try { if (!this.error) await this.call("WebDriver:DeleteSession"); }
    finally { this.socket.destroy(); }
  }
}

async function connect() {
  const s = state();
  assert.equal(s.cleaned, undefined, "Instance has already been cleaned");
  const port = Number(fs.readFileSync(path.join(s.profile, "MarionetteActivePort"), "utf8"));
  assert.ok(port > 0 && port < 65536);
  const client = new Marionette(port);
  try {
    const greeting = await client.next();
    assert.equal(greeting.marionetteProtocol, 3);
    // Zotero has no navigator:browser window. Windowless session creation skips
    // Firefox's startup wait; we then select the actual Zotero chrome window.
    const session = await client.call("WebDriver:NewSession", { "moz:windowless": true });
    assert.equal(session.capabilities["moz:processID"], s.pid);
    assert.equal(session.capabilities["moz:profile"], s.profile);
    await client.call("Marionette:SetContext", { value: "chrome" });
    const handles = await client.call("WebDriver:GetWindowHandles");
    const windows = [];
    for (const handle of handles) {
      await client.call("WebDriver:SwitchToWindow", { handle, focus: false });
      const url = await client.evaluate("return location.href;");
      windows.push({ handle, url });
    }
    const target = windows.find(w => windowKind === "preferences" ? /preferences\/preferences\.xhtml/.test(w.url) : /zoteroPane\.xhtml$/.test(w.url));
    assert.ok(target, `No ${windowKind} window: ${JSON.stringify(windows)}`);
    await client.call("WebDriver:SwitchToWindow", { handle: target.handle, focus: true });
    client.windows = windows;
    return client;
  } catch (error) { await client.close().catch(() => {}); throw error; }
}

async function doctor(client) {
  const s = state();
  const result = await client.evaluate(`
    const z = ChromeUtils.importESModule("chrome://zotero/content/zotero.mjs").Zotero;
    return {version: z.version, profile: z.Profile.dir, data: z.DataDirectory.dir,
      plugin: !!z.Verso, settings: z.Verso?.settings.read(),
      connected: z.Verso?.connected, binary: z.Verso?.binaryPath,
      url: location.href};
  `);
  assert.equal(result.profile, s.profile);
  assert.equal(result.data, path.join(scratch, "data"));
  assert.equal(result.settings?.codexHome, path.join(scratch, "runtime"));
  assert.equal(result.settings?.workingDirectory, path.join(scratch, "workspace"));
  assert.equal(result.plugin, true, "Plugin did not initialize");
  assert.ok(Number(result.version.split(".")[0]) >= 10, `Expected Zotero 10+, got ${result.version}`);
  const installed = JSON.parse(fs.readFileSync(path.join(s.profile, "extensions.json"), "utf8")).addons.find(a => a.id === "verso@zotero.local");
  assert.equal(installed?.version, s.version);
  assert.equal(installed?.active, true);
  assert.equal(fingerprint(), s.sourceHash, "Packaged source changed; cleanup and launch a new instance");
  result.build = { version: installed.version, sourceHash: s.sourceHash, xpiHash: s.xpiHash };
  return result;
}

async function launch() {
  assert.ok(!fs.existsSync(statePath), `Run already exists: ${run}. Use a fresh --run directory.`);
  fs.mkdirSync(run, { recursive: true, mode: 0o700 });
  const binary = process.env.ZOTERO_BIN || "/Applications/Zotero.app/Contents/MacOS/zotero";
  assert.ok(fs.existsSync(binary), `Set ZOTERO_BIN to the Zotero 10+ executable: ${binary}`);
  assert.equal(process.platform, "darwin", "This native Marionette recipe is verified on macOS only");
  const sourceHash = fingerprint();
  const setupLog = [];
  if (!fs.existsSync(path.join(root, "node_modules", "typescript"))) {
    const install = spawnSync("npm", ["ci"], { cwd: root, encoding: "utf8" });
    setupLog.push(`$ npm ci\n${(install.stdout || "") + (install.stderr || "")}`);
    assert.equal(install.status, 0, `npm ci failed; see ${run}/check.log`);
  }
  assert.equal(fingerprint(), sourceHash, "Source changed while preparing the build; retry with a fresh run");
  for (const name of ["check", "build"]) {
    const result = spawnSync("npm", ["run", name], { cwd: root, encoding: "utf8" });
    const setup = name === "check" ? setupLog.join("\n") : "";
    fs.writeFileSync(path.join(run, `${name}.log`), `${setup ? `${setup}\n` : ""}${result.stdout || ""}${result.stderr || ""}`);
    assert.equal(result.status, 0, `${name} failed; see ${run}/${name}.log`);
  }
  assert.equal(fingerprint(), sourceHash, "Source changed during packaging; retry with a fresh run");
  for (const dir of ["profile/extensions", "data", "runtime", "workspace"]) fs.mkdirSync(path.join(scratch, dir), { recursive: true, mode: 0o700 });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const xpi = path.join(root, "dist", `verso-${manifest.version}.xpi`);
  fs.copyFileSync(xpi, path.join(scratch, "profile/extensions/verso@zotero.local.xpi"));
  const codex = process.env.VERIFY_CODEX_BIN || spawnSync("which", ["codex"], { encoding: "utf8" }).stdout?.trim() || "";
  if (option("--fixture") === "visual") seedConversation(scratch);
  const prefs = {
    "marionette.port": 0, "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
    "extensions.zotero.useDataDir": true, "extensions.zotero.dataDir": path.join(scratch, "data"),
    "extensions.zotero.firstRun2": false, "extensions.zotero.firstRunGuidance": false,
    "extensions.zotero.automaticScraperUpdates": false, "extensions.zotero.sync.autoSync": false,
    "extensions.zotero.httpServer.enabled": false, "app.update.auto": false, "extensions.update.enabled": false,
    "extensions.zotero.verso.codexPath": codex,
    "extensions.zotero.verso.codexHome": path.join(scratch, "runtime"),
    "extensions.zotero.verso.workingDirectory": path.join(scratch, "workspace"),
    "intl.locale.requested": "en-US",
    "extensions.zotero.verso.language": "zh-CN",
  };
  const profile = path.join(scratch, "profile");
  fs.writeFileSync(path.join(profile, "user.js"), Object.entries(prefs).map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join("\n"));
  const xpiHash = crypto.createHash("sha256").update(fs.readFileSync(xpi)).digest("hex");
  await startInstance({ binary, profile, version: manifest.version, sourceHash, xpiHash });
}

async function restart() {
  const client = await connect();
  try {
    await doctor(client);
    await client.evaluate("Services.prefs.savePrefFile(null); return true;");
  } finally { await client.close(); }
  const previous = state();
  await stopOwned(previous);
  record("restart", { previousPID: previous.pid });
  await startInstance(previous);
}

async function startInstance({ binary, profile, version, sourceHash, xpiHash }) {
  const log = fs.openSync(path.join(run, "zotero.log"), "a");
  const args = ["--new-instance", "--profile", profile, "--marionette", "--remote-allow-system-access", "-ZoteroDebugText"];
  const child = spawn(binary, args, {
    detached: true, stdio: ["ignore", log, log], env: { ...process.env, MOZ_NO_REMOTE: "1" },
  });
  child.on("error", error => record("launch-error", error.message));
  child.unref(); fs.closeSync(log);
  assert.ok(child.pid, "Zotero did not start");
  json(statePath, { run, profile, pid: child.pid, binary, args, version,
    sourceHash, xpiHash, started: new Date().toISOString() });
  record("launch", { pid: child.pid, binary, args });
  try {
    for (let i = 0; i < 120; i++) {
      if (fs.existsSync(path.join(profile, "MarionetteActivePort")) && fs.existsSync(path.join(profile, "extensions.json"))) {
        let c;
        try {
          c = await connect();
          const result = await doctor(c);
          json(path.join(run, "doctor.json"), result);
          console.log(JSON.stringify({ run, pid: child.pid, ready: true, doctor: result }, null, 2));
          return;
        } catch (error) { if (i === 119) throw error; }
        finally { await c?.close(); }
      }
      await delay(500);
    }
    throw new Error("Zotero did not become ready; inspect zotero.log");
  } catch (error) { await cleanup(); throw error; }
}

const elementScript = `
  const parts = arguments[0].split(' >>> ');
  let scope = document;
  const frameOffsets = [];
  let e;
  for (let i = 0; i < parts.length; i++) {
    e = scope.querySelector(parts[i]);
    if (!e) throw new Error("Missing selector: " + parts[i]);
    if (i < parts.length - 1) {
      const r = e.getBoundingClientRect();
      frameOffsets.push({x:r.left+e.clientLeft,y:r.top+e.clientTop});
      scope = e.contentDocument; if (!scope) throw new Error('Frame has no document');
    }
  }
  if (!e) throw new Error("Missing selector: " + arguments[0]);
  if (!e.getClientRects().length || e.closest('[hidden],[collapsed="true"]') || !e.getBoundingClientRect().width) throw new Error("Hidden element: " + arguments[0]);
  if (e.disabled) throw new Error("Disabled element: " + arguments[0]);
`;
async function drive(client, action, selector, value = "", secondValue = "") {
  const scripts = {
    click: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    hover: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    dblclick: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    drag: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    drag2d: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    wheel: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    zoom: `${elementScript} e.scrollIntoView({block:'nearest'}); return true;`,
    "native-key": `${elementScript} e.focus(); return true;`,
    fill: `${elementScript} e.focus(); e.value = arguments[1]; for(const type of ['input','change'])e.dispatchEvent(new e.ownerDocument.defaultView.Event(type, {bubbles:true})); return e.value;`,
    select: `${elementScript} if (![...e.options].some(o=>o.value===arguments[1])) throw new Error('Unknown option'); e.value=arguments[1]; e.dispatchEvent(new e.ownerDocument.defaultView.Event('change',{bubbles:true})); return e.value;`,
    key: `${elementScript} e.focus(); e.dispatchEvent(new e.ownerDocument.defaultView.KeyboardEvent('keydown',{key:arguments[1],bubbles:true,cancelable:true})); return true;`,
    check: `${elementScript} if(e.checked !== (arguments[1]==='true')) e.click(); return e.checked;`,
  };
  assert.ok(scripts[action], `Unknown action ${action}`);
  if (["drag", "drag2d", "wheel", "zoom"].includes(action)) {
    const distances = [value, ...(["drag2d", "wheel"].includes(action) ? [secondValue] : [])];
    assert.ok(distances.every(distance => /^-?\d{1,4}$/.test(distance) && Math.abs(Number(distance)) <= 1000),
      "Distances must be integers from -1000 to 1000 CSS pixels");
  }
  const nativeKeys = { Enter: "\uE007", Escape: "\uE00C", Tab: "\uE004", Space: "\uE00D",
    ArrowLeft: "\uE012", ArrowUp: "\uE013", ArrowRight: "\uE014", ArrowDown: "\uE015" };
  if (action === "native-key") assert.ok(nativeKeys[value], "Unsupported native key");
  record("action", { action, selector, value, secondValue });
  let result = await client.evaluate(scripts[action], [selector, value]);
  if (["click", "hover", "dblclick", "drag", "drag2d", "wheel", "zoom"].includes(action)) {
    const point = await client.evaluate(`${elementScript}
      let point;
      const rects=[...e.getClientRects()];
      for (const [index,r] of rects.entries()) {
        const left=Math.max(0,r.left), right=Math.min(e.ownerDocument.defaultView.innerWidth,r.right);
        const top=Math.max(0,r.top), bottom=Math.min(e.ownerDocument.defaultView.innerHeight,r.bottom);
        if (right<=left || bottom<=top) continue;
        const x=Math.round((left+right)/2), y=Math.round((top+bottom)/2);
        const hit=e.ownerDocument.elementFromPoint(x,y);
        if (hit===e || e.contains(hit)) { point={x,y,rectangle:index}; break; }
      }
      if (!point) throw new Error('No unobscured pointer target: '+arguments[0]);
      let {x,y}=point;
      for (const offset of frameOffsets) {x+=offset.x; y+=offset.y;}
      return {x:Math.round(x), y:Math.round(y), rectangle:point.rectangle, rectangles:rects.length};`, [selector]);
    record("pointer-target", { selector, ...point });
    let actions;
    if (action === "wheel" || action === "zoom") {
      actions = [
        ...(action === "zoom" ? [{type:"key",id:"verification-zoom-modifier",actions:[
          {type:"keyDown",value:"\uE009"},{type:"pause",duration:200},{type:"keyUp",value:"\uE009"},
        ]}] : []),
        {type:"wheel",id:"verification-wheel",actions:[
          ...(action === "zoom" ? [{type:"pause",duration:0}] : []),
          {type:"scroll",origin:"viewport",x:point.x,y:point.y,
            deltaX:action === "zoom" ? 0 : Number(value), deltaY:Number(action === "zoom" ? value : secondValue),duration:200},
        ]},
      ];
    } else actions = [{ type: "pointer", id: "verification-mouse",
      parameters: { pointerType: "mouse" }, actions: [
        { type: "pointerMove", origin: "viewport", x: point.x, y: point.y, duration: 0 },
        ...(["drag", "drag2d"].includes(action) ? [
          { type: "pointerDown", button: 0 }, { type: "pause", duration: 100 },
          { type: "pointerMove", origin: "viewport", x: point.x + (action === "drag2d" ? Number(value) : 0),
            y: point.y + Number(action === "drag2d" ? secondValue : value), duration: 400 },
          { type: "pause", duration: 100 }, { type: "pointerUp", button: 0 },
        ] : Array.from({length:action === "hover" ? 0 : action === "dblclick" ? 2 : 1},()=>[
          { type: "pointerDown", button: 0 }, { type: "pause", duration: 100 },
          { type: "pointerUp", button: 0 },
        ]).flat()),
      ] }];
    try { await client.call("WebDriver:PerformActions", { actions }); }
    finally { await client.call("WebDriver:ReleaseActions"); }
    result = true;
  }
  else if (action === "native-key") {
    try {
      await client.call("WebDriver:PerformActions", {actions:[{type:"key",id:"verification-keyboard",actions:[
        {type:"keyDown",value:nativeKeys[value]},{type:"keyUp",value:nativeKeys[value]},
      ]}]});
    } finally { await client.call("WebDriver:ReleaseActions"); }
    result = true;
  }
  await delay(250);
  record("result", { action, selector, result });
  return result;
}

async function snapshot(client, label) {
  assert.match(label, /^[a-z0-9-]+$/);
  const dom = await client.evaluate(`
    return {title:document.title,url:location.href,
      text:document.documentElement.innerText,
      controls:[...document.querySelectorAll('button,input,textarea,select,toolbarbutton,menuitem,[role]')]
        .filter(e=>e.getClientRects().length&&!e.closest('[hidden],[collapsed="true"]')&&e.getBoundingClientRect().width)
        .map(e=>({tag:e.localName,id:e.id,class:e.getAttribute('class'),role:e.getAttribute('role'),
          label:e.getAttribute('aria-label')||e.getAttribute('label')||e.title,
          l10n:e.getAttribute('data-vso-l10n-id')||e.getAttribute('data-l10n-id'),text:e.textContent?.trim().slice(0,300),
          value:e.value,checked:e.checked,disabled:e.disabled,expanded:e.getAttribute('aria-expanded')}))};
  `);
  json(path.join(run, `${label}.dom.json`), dom);
  const png = await client.call("WebDriver:TakeScreenshot", { full: false });
  fs.writeFileSync(path.join(run, `${label}.png`), Buffer.from(png.value, "base64"));
  record("snapshot", { label, url: dom.url });
  return dom;
}

async function seed(client) {
  const pdf = entry === "reader" ? (fixturePDF ? path.resolve(fixturePDF) : path.join(scratch, "workspace", "Verification.pdf")) : "";
  if (fixturePDF) assert.ok(fs.existsSync(pdf) && /\.pdf$/iu.test(pdf), "Fixture PDF must be an existing local PDF");
  if (pdf && !fixturePDF) {
    const stream = readingSample;
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 8 0 R >> >> /Contents 4 0 R >>",
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic >>",
    ];
    let body = "%PDF-1.4\n";
    const offsets = [0];
    for (const [i, object] of objects.entries()) {
      offsets.push(Buffer.byteLength(body));
      body += `${i+1} 0 obj\n${object}\nendobj\n`;
    }
    const xref = Buffer.byteLength(body);
    body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
    body += offsets.slice(1).map(offset=>`${String(offset).padStart(10,"0")} 00000 n \n`).join("");
    body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    fs.writeFileSync(pdf, body);
  }
  const result = await client.evaluate(`
    const pdf=arguments[0];
    const done = arguments[arguments.length-1];
    (async()=>{
      await Zotero.uiReadyPromise;
      const items=[];
      for(const title of ['Interpreting Interaction Effects','Verification paper B']) {
        const item=new Zotero.Item('journalArticle');
        item.setField('title',title); item.setField('abstractNote','Disposable verification fixture.');
        item.setField('url','https://example.invalid/verification/paper-'+(items.length ? 'b' : 'a'));
        item.setField('date','2026'); await item.saveTx();
        const attachment=pdf&&(!items.length || arguments[1]) ? await Zotero.Attachments.importFromFile({file:pdf,parentItemID:item.id}) : null;
        items.push({id:item.id,libraryID:item.libraryID,key:item.key,title,attachmentID:attachment?.id});
      }
      return items;
    })().then(done,e=>done({error:e.message}));
  `, [pdf, command === "visual" && !fixturePDF], true);
  assert.ok(Array.isArray(result), JSON.stringify(result));
  json(path.join(run, "fixtures.json"), result);
  record("seed-data-only", result);
  return result;
}

async function checkColumn(client, selector, stage, expectChat = true) {
  const bounds = await client.evaluate(`
    const e = document.querySelector(arguments[0]);
    const column = e.closest("item-details");
    const box = column.getBoundingClientRect();
    const chat = e.getBoundingClientRect();
    const composer = e.querySelector('.vso-composer');
    const bottom = composer.getBoundingClientRect().bottom + parseFloat(getComputedStyle(composer).marginBottom);
    const outer = column.querySelector('.zotero-view-item');
    return {
      height: box.height, width: box.width,
      header: column.querySelector('item-pane-header').getBoundingClientRect().height,
      chat: chat.height,
      gaps: [chat.top-box.top, box.bottom-chat.bottom, chat.left-box.left, box.right-chat.right,
        box.bottom-bottom],
      overflow: outer.scrollHeight-outer.clientHeight,
      metadata: [...outer.children].some(p => p.dataset.pane && !p.contains(e) && p.getBoundingClientRect().height)
    };`, [selector]);
  record("column", {stage, ...bounds});
  assert.ok(bounds.height && bounds.width, stage);
  if (expectChat) {
    assert.equal(bounds.header, 0, stage);
    assert.equal(bounds.metadata, false, stage);
    assert.ok(bounds.gaps.every(n => Math.abs(n) <= 1), stage + ": " + JSON.stringify(bounds));
    assert.equal(bounds.overflow, 0, stage);
  } else {
    assert.equal(bounds.chat, 0, stage);
    assert.ok(bounds.header && bounds.metadata, stage);
  }
  return bounds;
}

async function prove(client) {
  assert.ok(["library", "reader"].includes(entry), "Use --entry library|reader");
  const prefix = entry === "reader" ? "#zotero-context-pane-inner item-details.deck-selected " : "#zotero-item-pane ";
  const ui = selector => prefix + selector;
  await doctor(client);
  const [paper, otherPaper] = await seed(client);
  if (command === "visual") {
    const key = "extensions.zotero.verso.storage." + encodeURIComponent(path.join(scratch, "runtime")) + ".paperThreads";
    if (entry === "reader" && otherPaper.attachmentID) {
      const saved = path.join(scratch, "runtime", "selected-text");
      fs.mkdirSync(saved, { recursive: true });
      json(path.join(saved, secondTurnID + ".json"), {
        text: "第二篇文献的研究方法",
        selections: [{ attachmentID: otherPaper.attachmentID, text: "The interaction", pageNumber: 1,
          pageLabel: "1", position: { pageIndex: 0, rects: [[72, 532, 190, 549]] } }],
      });
    }
    const bindings = JSON.stringify({
      [paper.libraryID + ":" + paper.key]: threadID,
      [otherPaper.libraryID + ":" + otherPaper.key]: secondThreadID,
    });
    await client.evaluate("Zotero.Prefs.set(arguments[0],arguments[1],true); return true;", [key,bindings]);
  }
  // The virtualized item list uses row indexes, not database IDs. Resolve the
  // fixture row through its user-visible title before clicking its DOM control.
  let row;
  for (let i = 0; i < 20 && !row; i++) {
    row = await client.evaluate(`return [...document.querySelectorAll('#zotero-items-tree [role="treeitem"]')].find(e=>e.textContent.includes('Interpreting Interaction Effects'))?.id;`);
    if (!row) await delay(250);
  }
  assert.ok(row, "Fixture row is missing; inspect the main-window DOM");
  await drive(client, "click", `#${row}`);
  if (entry === "reader") {
    await drive(client, "dblclick", `#${row}`);
    for (let i=0;i<40;i++) {
      if (await client.evaluate(`return Zotero_Tabs.selectedType === 'reader';`)) break;
      await delay(250);
    }
    assert.equal(await client.evaluate(`return Zotero_Tabs.selectedType;`), "reader");
    if (await client.evaluate(`return document.querySelector('#zotero-context-pane').collapsed;`)) {
      let point;
      for (let i=0;i<40&&!point;i++) {
        point=await client.evaluate(`const reader=Zotero.Reader.getByTabID(Zotero_Tabs.selectedID);
          const button=reader?._iframeWindow?.document.querySelector('.context-pane-toggle');
          if(!button)return null; const a=reader._iframe.getBoundingClientRect(),b=button.getBoundingClientRect();
          return {x:Math.round(a.left+b.left+b.width/2),y:Math.round(a.top+b.top+b.height/2)};`);
        if(!point)await delay(250);
      }
      assert.ok(point, "Reader context-pane toggle is missing");
      record("action",{action:"click-reader-context-toggle",point});
      await client.call("WebDriver:PerformActions",{actions:[{type:"pointer",id:"verification-reader-mouse",parameters:{pointerType:"mouse"},actions:[
        {type:"pointerMove",origin:"viewport",...point,duration:0},
        {type:"pointerDown",button:0},{type:"pause",duration:100},{type:"pointerUp",button:0},
      ]}]});
      await client.call("WebDriver:ReleaseActions");
      await delay(500);
      assert.equal(await client.evaluate(`return document.querySelector('#zotero-context-pane').collapsed;`),false);
    }
  }
  const sidenav = entry === "reader" ? "#zotero-context-pane-sidenav" : "#zotero-view-item-sidenav";
  const pane = await client.evaluate(`const e=[...document.querySelectorAll(arguments[0]+' [data-pane]')].find(e=>e.dataset.pane.includes('verso')); if(!e)return null; return arguments[0]+' [data-pane*="verso"]';`,[sidenav]);
  assert.ok(pane, "Verso sidenav button is missing");
  const shell = ui(".vso-shell");
  await checkColumn(client, shell, "initial", entry === "reader");
  await drive(client, "click", pane);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    const state = await client.evaluate(`${elementScript}
      const model = document.querySelector(arguments[1]);
      const header = e.closest('.vso-shell').querySelector('.vso-topbar');
      const bounds = header.getBoundingClientRect();
      const visible = bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight;
      return { visible, ready: !e.disabled && model && !model.disabled && !Zotero.Verso.settings.busy() };
    `,[ui(".vso-input"),ui(".vso-model-trigger")]).catch(()=>({visible:false,ready:false}));
    ready = state.visible && state.ready;
    if (ready) break;
    if (i === 3 && !state.visible) {
      await doctor(client);
      record("reopen-fixture-sidebar", { entry, reason: "Initial pane is not visible" });
      await drive(client, "click", pane);
    }
    await delay(500);
  }
  assert.ok(ready, "Sidebar initialization did not finish; inspect the native controls and CLI connection");
  await checkColumn(client, shell, "open");
  const controls = await client.evaluate(elementScript + `
    return [...e.querySelectorAll('.vso-add-button, .vso-send-button, .vso-topbar .vso-icon-button')].map(b => {
      const rect = b.getBoundingClientRect();
      return { width: rect.width, height: rect.height, label: b.getAttribute('aria-label') };
    });`, [shell]);
  assert.equal(controls.length, 4);
  assert.ok(controls.every(b => b.label && b.width >= 30 && b.width === b.height), JSON.stringify(controls));
  if (command === "visual") {
    // Exercise link persistence on a disposable item without opening an app or contacting ChatGPT.
    const binding = () => client.evaluate(`return JSON.parse(Zotero.Prefs.get(
      "extensions.zotero.verso.nativeChats", true) || "{}")[arguments[0]] || null;`, [paper.libraryID + ":" + paper.key]);
    await drive(client, "click", ui(".vso-native-trigger"));
    await drive(client, "click", ui('[data-vso-l10n-id="zotero-verso-native-bind"]'));
    const address = ui(".vso-native-editor input");
    await drive(client, "fill", address, "https://chatgpt.com/share/" + threadID);
    await drive(client, "click", ui(".vso-native-save"));
    assert.equal(await binding(), null);
    const link = "https://chatgpt.com/c/" + threadID;
    await drive(client, "fill", address, link + "?discard=1");
    await drive(client, "click", ui(".vso-native-save"));
    assert.equal(await binding(), link);
    await drive(client, "click", ui('[data-vso-l10n-id="zotero-verso-native-unlink"]'));
    assert.equal(await binding(), null);
    const prefix = ui(".vso-visual-frame");
    const slider = prefix + " >>> iframe >>> #beta";
    for (let i = 0; i < 50; i++) {
      if (await client.evaluate(elementScript + "return !!e.value;", [slider]).catch(() => false)) break;
      await delay(200);
    }
    const observe = () => client.evaluate(elementScript + "return { value: e.value, output: e.ownerDocument.querySelector('output').textContent };", [slider]);
    await delay(650);
    const frameState = await client.evaluate(elementScript + `
      const outer = e.contentDocument; const child = outer.querySelector('iframe');
      const viewport=child.contentDocument.documentElement;
      return {ready:e.dataset.ready, height:e.clientHeight, frame:outer.URL, childHeight:child.contentDocument.body.scrollHeight,
        overflowX:viewport.scrollWidth - viewport.clientWidth, overflowY:viewport.scrollHeight - viewport.clientHeight};
    `, [prefix]);
    assert.equal(frameState.ready, "true", JSON.stringify(frameState));
    assert.equal(frameState.overflowX, 0);
    assert.equal(frameState.overflowY, 0);
    const transcript = await client.evaluate(elementScript + `
      return Array.from(e.closest('.vso-message-content').children).map(n => n.localName);
    `, [prefix]);
    assert.deepEqual(transcript, ["p", "section", "p"]);
    const initial = await observe();
    await snapshot(client, "inline");
    await drive(client, "click", ui(".vso-visual-toggle"));
    await delay(300);
    await drive(client, "native-key", slider, "ArrowLeft");
    await delay(250);
    const changed = await observe();
    assert.notEqual(initial.value, changed.value);
    assert.notEqual(initial.output, changed.output);
    await snapshot(client, "expanded");
    await drive(client, "click", ui(".vso-visual-toggle"));
    await delay(300);
    assert.deepEqual(await observe(), changed);
    await delay(10500);
    assert.deepEqual(await observe(), changed);
    await drive(client, "fill", ui(".vso-input"), "保留草稿");
    assert.ok(await client.evaluate(elementScript + "return e.dataset.icon === 'send' && !!e.querySelector('svg');", [ui(".vso-send-button")]));
    await drive(client, "click", ui(".vso-add-button"));
    await snapshot(client, "composer-options");
    await drive(client, "click", ui(".vso-permissions-trigger"));
    await drive(client, "click", ui(".vso-permissions-card .vso-settings-back"));
    assert.ok(await client.evaluate(elementScript + "return document.activeElement === e;", [ui(".vso-permissions-trigger")]));
    await drive(client, "native-key", ui(".vso-permissions-trigger"), "Escape");
    await snapshot(client, "draft");
    await drive(client, "click", sidenav + ' [data-pane="info"]');
    await checkColumn(client, shell, "info", false);
    await drive(client, "click", pane);
    await checkColumn(client, shell, "back-to-chat");
    assert.equal(await client.evaluate(elementScript + "return e.value;", [ui(".vso-input")]), "保留草稿");
    assert.deepEqual(await observe(), changed);
    if (entry === "reader") {
      const textLayer = "browser.reader >>> iframe >>> .textLayer span";
      const host = ".vso-branch-host:not([hidden])";
      const branch = mode => host + '[data-mode="' + mode + '"]';
      const floatInput = branch("float") + " .vso-input";
      const readDraft = selector => client.evaluate(elementScript + "return e.value;", [selector]);
      await drive(client, "drag2d", textLayer, "115", "0");
      await delay(350);
      await drive(client, "click", "browser.reader >>> .vso-reader-ask");
      for (let i = 0; i < 40; i++) {
        if (await readDraft(branch("side") + " .vso-input").then(() => true, () => false)) break;
        await delay(100);
      }
      assert.equal(await readDraft(branch("side") + " .vso-input"), "");
      assert.ok(await client.evaluate(`
        const line = document.querySelector(".vso-passage-line");
        return document.querySelector(".vso-branch-pin[aria-current]") && line?.getBoundingClientRect().width > 65 &&
          getComputedStyle(line).pointerEvents === "none" && !document.querySelector(".vso-suggestion");
      `), "The selected line must be marked immediately without obscuring PDF gestures");
      await snapshot(client, "branch-first");
      await drive(client, "click", branch("side") + " .vso-branch-dock");
      assert.equal(await readDraft(floatInput), "");
      const draft = "为什么这个交互项为负？";
      await drive(client, "fill", floatInput, draft);
      await snapshot(client, "branch-floating");
      const left = () => client.evaluate(elementScript + "return e.getBoundingClientRect().left;", [host]);
      const beforeDrag = await left();
      await drive(client, "drag2d", branch("float") + " .vso-topbar", "35", "8");
      assert.ok(await left() > beforeDrag + 20, "Passage did not follow its title bar");
      await drive(client, "click", branch("float") + " .vso-branch-dock");
      assert.equal(await readDraft(branch("side") + " .vso-input"), draft);
      await snapshot(client, "branch-docked");
      await drive(client, "click", branch("side") + " .vso-branch-dock");
      assert.equal(await readDraft(floatInput), draft);
      await drive(client, "native-key", floatInput, "Escape");
      assert.ok(await client.evaluate("return !document.querySelector(arguments[0])?.getClientRects().length;", [host]),
        "Escape did not dismiss the passage conversation");
      assert.equal(await readDraft(ui(".vso-input")), "保留草稿");
      assert.deepEqual(await observe(), changed);
      await snapshot(client, "branch-returned");
      const toggle = sidenav + ' [data-action="toggle-pane"]';
      await drive(client, "click", toggle);
      await delay(300);
      assert.ok(await client.evaluate("return document.querySelector('#zotero-context-pane').collapsed;"));
      await drive(client, "hover", ".vso-branch-pin");
      assert.ok(await client.evaluate(`
        const line = document.querySelector(".vso-passage-line");
        return line && getComputedStyle(line).backgroundColor !== "rgba(0, 0, 0, 0)";
      `), "Hovering the pin must reveal the exact passage");
      await snapshot(client, "passage-hover");
      await drive(client, "click", ".vso-branch-pin");
      await delay(450);
      assert.ok(await client.evaluate(elementScript + `
        const pane = document.querySelector(arguments[1]).getBoundingClientRect();
        const r = e.getBoundingClientRect();
        return !document.querySelector("#zotero-context-pane").collapsed && r.width > 0
          && r.width === pane.width && r.left === pane.left && r.height === pane.height;
      `, [branch("side"), shell]), "Docking did not expand and cover the collapsed reader pane");
      assert.equal(await readDraft(branch("side") + " .vso-input"), draft);
      await drive(client, "click", branch("side") + " .vso-branch-close");
      assert.equal(await readDraft(ui(".vso-input")), "保留草稿");
      assert.deepEqual(await observe(), changed);
      await drive(client, "click", textLayer);
    }
    await drive(client, "fill", ui(".vso-input"), "");
    await drive(client, "click", sidenav + ' [data-pane="abstract"]');
    await checkColumn(client, shell, "abstract", false);
    await drive(client, "drag2d", "browser.reader >>> iframe >>> .textLayer span", "115", "0");
    await delay(350);
    await drive(client, "click", "browser.reader >>> .vso-reader-add");
    await delay(650);
    const selected = await client.evaluate(elementScript + `
      const chip = e.closest('.vso-shell').querySelector('.vso-attachments');
      return {focused: document.activeElement === e, quote: chip.textContent, draft: e.value};
    `, [ui(".vso-input")]);
    assert.ok(selected.quote.includes("negative"), "Selection missing");
    assert.ok(selected.focused, "Composer did not receive focus");
    assert.equal(selected.draft, "");
    const size = await checkColumn(client, shell, "selection");
    await snapshot(client, "selection");
    const original = await client.evaluate("return [window.outerWidth, window.outerHeight];");
    try {
      await client.evaluate("window.resizeTo(window.outerWidth, window.outerHeight < 800 ? 970 : 620); return true;");
      await delay(500);
      const resized = await checkColumn(client, shell, "resized");
      assert.notEqual(resized.height, size.height);
      await snapshot(client, "resized");
    } finally {
      await client.evaluate("window.resizeTo(arguments[0], arguments[1]); return true;", original);
      await delay(500);
    }
    await checkColumn(client, shell, "restored-size");
    await drive(client, "click", ui(".vso-thread-trigger"));
    await delay(500);
    const searchFocus = await client.evaluate(elementScript + `
      const root = e.closest(".vso-shell");
      const field = e.closest(".vso-search-box");
      const wasEnabled = root.classList.contains("vso-ax");
      try {
        return [false, true].map(enabled => {
          root.classList.toggle("vso-ax", enabled);
          const outer = getComputedStyle(field);
          return {
            focused: document.activeElement === e,
            inner: getComputedStyle(e).outlineStyle,
            rounded: parseFloat(outer.borderRadius) > 0,
            visible: outer.outlineStyle !== "none" && parseFloat(outer.outlineWidth) > 0,
          };
        });
      } finally {
        root.classList.toggle("vso-ax", wasEnabled);
      }
    `, [ui(".vso-thread-search")]);
    for (const state of searchFocus) {
      assert.deepEqual(state, { focused: true, inner: "none", rounded: true, visible: true });
    }
    await snapshot(client, "search-focus");
    const historyRows = () => client.evaluate(`
      return [...document.querySelectorAll(arguments[0])].map(e => e.querySelector(".vso-row-title").textContent);
    `, [ui(".vso-thread-row")]);
    for (const value of ["all", "paper"]) {
      const scope = ui('.vso-paper-only-filter input[value="' + value + '"]');
      await drive(client, "click", scope);
      assert.ok(await client.evaluate(elementScript + "return e.checked;", [scope]));
      const count = value === "all" ? 2 : 1;
      for (let i = 0; i < 30 && (await historyRows()).length !== count; i++) await delay(100);
      const rows = await historyRows();
      assert.equal(rows.length, count, JSON.stringify(rows));
      assert.ok(rows.some(title => title.includes("交互项")));
      if (value === "all") {
        assert.ok(rows.some(title => title.includes("第二篇文献")));
        await snapshot(client, "history-all-papers");
        await drive(client, "fill", ui(".vso-thread-search"), "外部项目");
        assert.deepEqual(await historyRows(), []);
        await drive(client, "fill", ui(".vso-thread-search"), "");
      }
    }
    await snapshot(client, "history");
    assert.equal(await client.evaluate(elementScript + "return e.textContent.includes('交互项');", [ui(".vso-thread-row")]), true);
    await drive(client, "click", ui(".vso-thread-row"));
    const chartReady = () => client.evaluate(
      "return document.querySelector(arguments[0])?.dataset.ready === 'true';", [prefix]);
    for (let i = 0; i < 80 && !await chartReady(); i++) await delay(100);
    assert.ok(await chartReady(), "The visualization must resize after reopening the conversation");
    await drive(client, "click", sidenav + ' [data-pane="context-notes"]');
    await drive(client, "click", sidenav + ' [data-action="toggle-pane"]');
    assert.ok(await client.evaluate("return document.querySelector('#zotero-context-pane').collapsed;"));
    // At fit width the old palette can cover the selected sentence. Clear
    // it on a different line before testing a new selection in collapsed mode.
    await drive(client, "click", fixturePDF ? "browser.reader >>> iframe >>> .textLayer span"
      : "browser.reader >>> iframe >>> .textLayer span:nth-of-type(2)");
    await drive(client, "drag2d", "browser.reader >>> iframe >>> .textLayer span", "99", "0");
    for (let i = 0; i < 25; i++) {
      if (await client.evaluate(`return !!Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)
        ?._iframeWindow?.document.querySelector(".vso-reader-add:not([disabled])");`)) break;
      await delay(100);
    }
    await drive(client, "click", "browser.reader >>> .vso-reader-add:not([disabled])");
    await delay(500);
    await checkColumn(client, shell, "collapsed-notes-to-chat");
    assert.ok(await client.evaluate(elementScript + `
      const b=e.getBoundingClientRect();
      return document.activeElement === e && document.elementFromPoint(b.x + 8, b.y + 8) === e;
    `, [ui(".vso-input")]), "The notes deck is covering the focused input");
    if (entry === "reader" && otherPaper.attachmentID) {
      await drive(client, "click", ui(".vso-thread-trigger"));
      await drive(client, "click", ui('.vso-paper-only-filter input[value="all"]'));
      await drive(client, "fill", ui(".vso-thread-search"), "第二篇文献");
      for (let i = 0; i < 30 && !(await historyRows()).length; i++) await delay(100);
      assert.equal((await historyRows()).length, 1);
      await drive(client, "click", ui(".vso-thread-row"));
      const switched = () => client.evaluate(`
        return Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)?.itemID === arguments[0] &&
          !!document.querySelector(arguments[1])?.textContent.includes("第二篇文献");
      `, [otherPaper.attachmentID, ui(".vso-transcript")]);
      for (let i = 0; i < 50 && !await switched(); i++) await delay(100);
      assert.ok(await switched(), "Selecting another paper must open its own PDF and conversation");
      await snapshot(client, "history-other-paper");
      await drive(client, "click", ui(".vso-topbar .vso-icon-button:last-child"));
      await delay(300);
      const empty = await client.evaluate(elementScript + `
        return { copy: e.textContent.trim(), buttons: e.querySelectorAll("button").length };
      `, [ui(".vso-empty")]);
      assert.equal(empty.buttons, 0);
      assert.ok(empty.copy.includes("PDF"), JSON.stringify(empty));
      await snapshot(client, "empty-chat");
      const mainPin = '.vso-branch-pin:not([hidden]):not([data-draft])';
      await drive(client, "click", mainPin);
      const restoredQuote = () => client.evaluate(`
        return !document.querySelector('.vso-branch-host:not([hidden])') &&
          document.querySelector(arguments[0])?.textContent.includes("The interaction");
      `, [ui(".vso-message-selection")]);
      for (let i = 0; i < 30 && !await restoredQuote(); i++) await delay(100);
      assert.ok(await restoredQuote(), "The margin pin must reopen the main question containing the quote");
      await snapshot(client, "main-quote");
      const reply = await client.evaluate(elementScript + "return e.textContent;", [ui(".vso-assistant")]);
      assert.match(reply, /Verification reply/);
      assert.doesNotMatch(reply, /codex-file-citation|fixtures|local paper/);
    }
    return { initial, changed, restored: true, frameState, selected };
  }
  await snapshot(client, "permissions-before");
  await drive(client, "click", ui(".vso-add-button"));
  await drive(client, "click", ui(".vso-permissions-trigger"));
  assert.equal(await client.evaluate(`return document.querySelector(arguments[0]).hidden;`,[ui(".vso-permissions-card")]), false);
  const defaults = await client.evaluate(`
    const root=document.querySelector(arguments[0]);
    const values=Object.fromEntries(['approvalPolicy','approvalsReviewer','sandbox'].map(key=>[
      key,root.querySelector('.vso-permission-field[data-permission="'+key+'"] .vso-model-choice').value]));
    values.networkAccess=root.querySelector('.vso-permission-network input').checked;
    return values;
  `,[prefix.trim()]);
  assert.deepEqual(defaults, {
    approvalPolicy:"on-request", approvalsReviewer:"auto_review", sandbox:"visualizations", networkAccess:true,
  }, "Fresh profile permission defaults differ from the documented defaults");
  await snapshot(client, "permissions-button-entry");
  const networkSelections = [];
  for (const value of [false, true]) {
    await drive(client, "click", ui(".vso-permission-network input"));
    const selected = await client.evaluate(`${elementScript} return {checked:e.checked,
      disabled:e.disabled,stored:Zotero.Prefs.get('extensions.zotero.verso.networkAccess',true)};`,
      [ui(".vso-permission-network input")]);
    assert.equal(selected.checked, value);
    assert.equal(selected.stored, value);
    assert.equal(selected.disabled, false);
    if (!value) {
      await drive(client, "key", ui(".vso-input"), "Escape");
      assert.ok(await client.evaluate("return document.querySelector(arguments[0]).hidden;", [ui(".vso-permissions-card")]));
      await drive(client, "click", ui(".vso-add-button"));
      await drive(client, "click", ui(".vso-permissions-trigger"));
      assert.equal(await client.evaluate(`${elementScript} return e.checked;`, [ui(".vso-permission-network input")]), false);
    }
    networkSelections.push(selected);
    await snapshot(client, `permissions-network-${value ? "on" : "off"}`);
  }
  const selections = [];
  for (const [key, values] of [
    ["approvalPolicy", ["untrusted", "never", "on-request"]],
    ["approvalsReviewer", ["auto_review", "user"]],
    ["sandbox", ["danger-full-access", "read-only", "visualizations", "workspace-write"]],
  ]) {
    const field = ui(`.vso-permission-field[data-permission="${key}"]`);
    for (const value of values) {
      await drive(client, "click", `${field} > .vso-model-choice`);
      const open = await client.evaluate(`${elementScript} return {
        button:e.querySelector('.vso-model-choice').getAttribute('aria-expanded'),
        list:!e.querySelector('.vso-model-options').hidden,
        nativeSelects:e.querySelectorAll('select').length};`, [field]);
      assert.equal(open.button, "true");
      assert.equal(open.list, true);
      assert.equal(open.nativeSelects, 0);
      await snapshot(client, `permissions-${key.toLowerCase()}-${value.replaceAll('_','-')}-options`);
      await drive(client, "click", `${field} [role="option"][data-value="${value}"]`);
      const selected = await client.evaluate(`${elementScript} return {
        stored:Zotero.Prefs.get('extensions.zotero.verso.'+arguments[1],true),
        value:e.querySelector('.vso-model-choice').value,
        expanded:e.querySelector('.vso-model-choice').getAttribute('aria-expanded'),
        selected:e.querySelector('[aria-selected="true"]')?.dataset.value,
        panelOpen:!e.closest('.vso-permissions-card').hidden,
        network:e.closest('.vso-permissions-card').querySelector('.vso-permission-network input').checked,
        networkDisabled:e.closest('.vso-permissions-card').querySelector('.vso-permission-network input').disabled};`, [field,key]);
      assert.equal(selected.stored, value);
      assert.equal(selected.value, value);
      assert.equal(selected.selected, value);
      assert.equal(selected.expanded, "false");
      assert.equal(selected.panelOpen, true);
      if (value === "danger-full-access") {
        assert.equal(selected.network, true);
        assert.equal(selected.networkDisabled, true);
      }
      selections.push({key,value,...selected});
      // Separate successive option and trigger clicks on overlapping menu rows.
      await delay(500);
    }
  }
  await snapshot(client, "permissions-changed");
  await drive(client, "key", ui(".vso-input"), "Escape");
  await drive(client, "fill", ui(".vso-input"), "/approvals");
  await drive(client, "key", ui(".vso-input"), "Enter");
  const result = await client.evaluate(`
    const root=document.querySelector(arguments[0]);
    const names=['approvalPolicy','approvalsReviewer','sandbox','networkAccess'];
    return {open:!root.querySelector('.vso-permissions-card').hidden,
      access:root.querySelector('.vso-permissions-trigger').dataset.access,
      input:root.querySelector('.vso-input').value,
      stored:Object.fromEntries(names.map(k=>[k,Zotero.Prefs.get('extensions.zotero.verso.'+k,true)])),
      messages:root.querySelectorAll('.vso-message').length};
  `,[prefix.trim()]);
  assert.equal(result.open, true);
  assert.equal(result.access, "workspace-write");
  assert.equal(result.stored.sandbox, "workspace-write");
  assert.equal(result.input, "");
  assert.equal(result.messages, 0);
  await snapshot(client, "permissions-slash-entry");
  // Persist the preference file for a second view outside the live controls.
  await client.evaluate("Services.prefs.savePrefFile(null); return true;");
  const disk = fs.readFileSync(path.join(state().profile, "prefs.js"), "utf8");
  assert.ok(disk.includes('user_pref("extensions.zotero.verso.sandbox", "workspace-write");'));
  const sessions = path.join(scratch, "runtime/sessions");
  assert.ok(!fs.existsSync(sessions) || fs.readdirSync(sessions).length === 0, "Local command created a session");
  json(path.join(run, "permissions-proof.json"), {feature:"commands-permissions",entry,entries:["composer menu","/approvals"],defaults,networkSelections,selections,result, persisted:true, sessionDirectoryEmpty:true, scope:"Native pointer clicks through permission choices and the network toggle, with preference persistence; no model response or approval request was tested"});
  return result;
}

async function stopOwned(s) {
  const processInfo = spawnSync("ps", ["-p", String(s.pid), "-o", "command="], { encoding: "utf8" });
  if (processInfo.stderr?.includes("not permitted")) throw new Error("Process inspection needs host permission; rerun cleanup outside the command sandbox");
  assert.ok(processInfo.status === 0 || (processInfo.status === 1 && !processInfo.stderr?.trim()), "Could not establish process ownership; scratch preserved");
  if (processInfo.stdout?.trim()) {
    assert.ok(processInfo.stdout.includes(s.profile), "PID no longer belongs to this verification profile");
    // Capture only descendants of this recorded instance before signalling it.
    const listing = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
    assert.equal(listing.status, 0, "Cannot inspect instance descendants");
    const rows = listing.stdout.trim().split("\n").map(line=>line.trim().split(/\s+/).map(Number));
    const owned = new Set([s.pid]);
    for (let changed = true; changed;) {
      changed = false;
      for (const [pid, parent] of rows) if (owned.has(parent) && !owned.has(pid)) { owned.add(pid); changed = true; }
    }
    process.kill(s.pid, "SIGTERM");
    for (let i = 0; i < 30; i++) {
      try { process.kill(s.pid, 0); await delay(100); } catch { break; }
    }
    for (const pid of [...owned].reverse()) {
      try { process.kill(pid, "SIGTERM"); } catch (error) { if(error.code!=="ESRCH") throw error; }
    }
    for (let i = 0; i < 50; i++) {
      const alive = [...owned].filter(pid=>{try{process.kill(pid,0);return true;}catch{return false;}});
      if (!alive.length) break;
      if (i === 49) throw new Error(`Owned processes still alive: ${alive.join(",")}. Evidence and scratch preserved.`);
      await delay(100);
    }
    record("stopped-owned-processes", [...owned]);
  }
}

async function cleanup() {
  if (!fs.existsSync(statePath)) return;
  const s = state();
  if (s.cleaned) return;
  await stopOwned(s);
  if (fs.existsSync(scratch)) {
    const trash = spawnSync("trash", [scratch], { encoding: "utf8" });
    assert.equal(trash.status, 0, trash.error?.message || trash.stderr?.trim() || "Could not move scratch to Trash");
    assert.ok(!fs.existsSync(scratch), "Scratch still exists after moving it to Trash");
  }
  s.cleaned = new Date().toISOString(); json(statePath, s);
  const artifacts = fs.readdirSync(run).filter(name => name !== "scratch");
  json(path.join(run, "cleanup.json"), {cleaned:s.cleaned,scratchRemoved:!fs.existsSync(scratch),evidence:artifacts});
  console.log(JSON.stringify({ cleaned: true, run, evidence: artifacts }, null, 2));
}

async function main() {
  if (command === "launch") return launch();
  if (command === "cleanup") return cleanup();
  if (command === "restart") return restart();
  assert.ok(["visual","open-settings","doctor","windows","focus","seed","prove","snapshot","read","click","hover","dblclick","drag","drag2d","wheel","zoom","fill","key","native-key","select","check","close-window"].includes(command), "Use launch [--fixture visual]|visual --entry reader|restart|open-settings|doctor|windows|focus|seed|prove|snapshot LABEL|read SCRIPT_FILE|click SELECTOR|hover SELECTOR|dblclick SELECTOR|drag SELECTOR DELTA_Y|drag2d SELECTOR DELTA_X DELTA_Y|wheel SELECTOR DELTA_X DELTA_Y|zoom SELECTOR DELTA_Y|fill SELECTOR VALUE|key SELECTOR KEY|native-key SELECTOR KEY|select SELECTOR VALUE|check SELECTOR true|close-window --window preferences|cleanup --run DIRECTORY [--entry library|reader]");
  const client = await connect();
  try {
    let result;
    if (command === "doctor") { result = await doctor(client); json(path.join(run, "doctor.json"), result); }
    else if (command === "open-settings") {
      await doctor(client);
      result = await client.evaluate(`
        const menu = document.getElementById("menu_EditPreferencesItem");
        if (!menu || menu.disabled) throw new Error("Zotero Settings command unavailable");
        menu.doCommand();
        return menu.id;`);
      record("open-settings", result);
    }
    else if (command === "windows") result = client.windows;
    else if (command === "focus") { result = await client.evaluate("window.focus(); return document.title;"); record("focus", { title: result }); }
    else if (command === "seed") result = await seed(client);
    else if (command === "prove" || command === "visual") result = await prove(client);
    else if (command === "snapshot") result = {path:run,label:argv[0],controls:(await snapshot(client,argv[0])).controls.length};
    else if (command === "read") { result=await client.evaluate(fs.readFileSync(argv[0],"utf8")); record("read",{file:argv[0],result}); }
    else if (command === "close-window") {
      assert.equal(windowKind, "preferences", "Only the isolated preferences window can be closed");
      result = await client.evaluate("window.close(); return true;");
      record("close-window", { window: "preferences", result });
    }
    else {
      result = await drive(client, command, argv[0], argv[1], argv[2]);
      if (captureLabel) {
        if (captureWhen) {
          const observation = fs.readFileSync(captureWhen, "utf8");
          const started = Date.now();
          let state;
          while (!(state = await client.evaluate(observation))) {
            assert.ok(Date.now() - started < 10000, "Capture condition was not observed within 10 seconds");
            await delay(50);
          }
          record("capture-condition", { file: captureWhen, state });
        }
        else await delay(150);
        await snapshot(client, captureLabel);
      }
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (command === "prove" || command === "visual") await snapshot(client, "failed-proof").catch(() => {});
    throw error;
  } finally { await client.close(); }
}

try { await main(); }
catch (error) {
  console.error(error.stack);
  if (command === "prove") await cleanup().catch(cleanupError => console.error(`Cleanup failed: ${cleanupError.message}`));
  process.exitCode = 1;
}
