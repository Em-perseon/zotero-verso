const test = require("node:test");
const assert = require("node:assert/strict");
const Protocol = require("../content/protocol.js");

global.VersoModules = { Protocol };
require("../content/interactive-ui.js");
require("../content/codex-client.js");

const { CodexAppServerClient } = global.VersoModules.CodexClient;

test("selected passages survive a new client, stay with their own turn and storage root", async t => {
  const path = require("node:path").posix;
  const root = "/fixtures/selected-text-storage";
  const files = new Map();
  const previous = { IOUtils: global.IOUtils, PathUtils: global.PathUtils };
  t.after(() => Object.assign(global, previous));
  global.PathUtils = path;
  global.IOUtils = {
    exists: async target => files.has(target),
    makeDirectory: async () => {},
    writeJSON: async (target, value) => { files.set(target, JSON.stringify(value)); },
    readJSON: async target => JSON.parse(files.get(target)),
  };
  const create = (storage = root) => {
    const client = new CodexAppServerClient({ getPreference: key => key === "codexHome" ? storage : "" });
    client.connect = async () => client;
    client.request = async method => {
      if (method === "thread/read") return { thread: { id: "fixture-chat" } };
      if (method === "thread/turns/list") return { data: [
        { id: "quoted-turn", items: [{ type: "userMessage", content: [{ type: "text", text: "Explain this" }] }] },
        { id: "other-turn", items: [{ type: "userMessage", content: [{ type: "text", text: "Next question" }] }] },
      ] };
      return { turn: { id: "quoted-turn" } };
    };
    return client;
  };
  const selections = Protocol.mergeContextSelections(null, [
    { text: "A synthetic passage with <plain> text.\nThe full second line.", pageNumber: 7, pageLabel: "vii" },
  ]);
  await create().startTurn({ threadID: "fixture-chat", text: "Explain this", selections });
  const entries = Protocol.flattenTurns((await create().readThread("fixture-chat")).turns);
  assert.deepEqual(entries[0].selections, selections);
  assert.deepEqual(entries[1].selections, []);
  assert.deepEqual(Protocol.flattenTurns((await create(path.join(root, "other-storage")).readThread("fixture-chat")).turns)[0].selections, []);
  files.set(path.join(root, "selected-text", "quoted-turn.json"), JSON.stringify({ text: "Different question", selections }));
  assert.deepEqual(Protocol.flattenTurns((await create().readThread("fixture-chat")).turns)[0].selections, []);
});

test("a display-history write failure never retries an already accepted question", async t => {
  const previous = { IOUtils: global.IOUtils, PathUtils: global.PathUtils };
  t.after(() => Object.assign(global, previous));
  global.PathUtils = require("node:path");
  global.IOUtils = { makeDirectory: async () => { throw new Error("Fixture storage unavailable"); } };
  const errors = [];
  const client = new CodexAppServerClient({ getPreference: () => "/fixtures/storage", log: message => errors.push(message) });
  client.connect = async () => client;
  let sends = 0;
  client.request = async method => { if (method === "turn/start") sends++; return { turn: { id: "accepted-turn" } }; };
  assert.equal((await client.startTurn({ threadID: "fixture-chat", text: "Explain", selections: [{ text: "A sample passage." }] })).id, "accepted-turn");
  assert.equal(sends, 1);
  assert.deepEqual(errors, ["Could not save selected text for message history"]);
});

async function withImmediateLockWait(run) {
  const original = global.setTimeout;
  global.setTimeout = (callback, delay, ...args) => original(callback, delay === 500 ? 0 : delay, ...args);
  try { await run(); }
  finally { global.setTimeout = original; }
}

test("waits for an external reader's writer lock before sending exactly once", async () => {
  await withImmediateLockWait(async () => {
    const client = new CodexAppServerClient();
    client.connect = async () => client;
    const calls = [];
    let resumes = 0;
    client.request = async (method) => {
      calls.push(method);
      if (method === "thread/resume" && ++resumes < 3) {
        throw new Error("thread fixture-chat already has an active writer");
      }
      return { turn: { id: "fixture-turn" } };
    };
    const turn = await client.startTurn({ threadID: "fixture-chat", text: "Explain the sample" });
    assert.equal(turn.id, "fixture-turn");
    assert.deepEqual(calls, ["thread/resume", "thread/resume", "thread/resume", "turn/start"]);
  });
});

test("persistent writer contention is bounded, localized and never sends the message", async () => {
  await withImmediateLockWait(async () => {
    const client = new CodexAppServerClient();
    client.connect = async () => client;
    let attempts = 0;
    client.request = async method => {
      assert.equal(method, "thread/resume");
      attempts++;
      throw new Error("thread fixture-chat already has an active writer");
    };
    await assert.rejects(client.startTurn({ threadID: "fixture-chat", text: "Explain" }),
      error => error.l10nID === "zotero-verso-error-thread-busy");
    assert.ok(attempts > 1 && attempts <= 21);
    assert.equal(client.loadedThreads.has("fixture-chat"), false);
    client.request = async () => ({ turn: { id: "retry-turn" } });
    assert.equal((await client.startTurn({ threadID: "fixture-chat", text: "Explain" })).id, "retry-turn");
  });
});

test("concurrent loads share one resume while duplicate sends are rejected per thread", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => client;
  let release;
  const resumed = new Promise(resolve => { release = resolve; });
  const calls = [];
  client.request = async (method, params) => {
    calls.push([method, params.threadId]);
    if (method === "thread/resume" && params.threadId === "fixture-chat") await resumed;
    return { turn: { id: "fixture-turn" } };
  };
  const first = client.startTurn({ threadID: "fixture-chat", text: "First" });
  const load = client.ensureThreadLoaded("fixture-chat");
  let duplicateError;
  const duplicate = client.startTurn({ threadID: "fixture-chat", text: "Duplicate" })
    .catch(error => { duplicateError = error; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(duplicateError?.l10nID, "zotero-verso-error-thread-busy");
    await client.startTurn({ threadID: "other-chat", text: "Independent" });
  }
  finally { release(); await Promise.all([first, load, duplicate]); }
  assert.equal(calls.filter(([method, id]) => method === "thread/resume" && id === "fixture-chat").length, 1);
  assert.equal(calls.filter(([method, id]) => method === "turn/start" && id === "fixture-chat").length, 1);
});

test("unloaded thread notifications invalidate cached ownership before the next send", async () => {
  for (const notification of [
    { method: "thread/closed", params: { threadId: "fixture-chat" } },
    { method: "thread/status/changed", params: { threadId: "fixture-chat", status: { type: "notLoaded" } } },
  ]) {
    const client = new CodexAppServerClient();
    client.connect = async () => client;
    client.loadedThreads.add("fixture-chat");
    client._handleMessage(notification);
    const calls = [];
    client.request = async method => { calls.push(method); return { turn: { id: "fixture-turn" } }; };
    await client.startTurn({ threadID: "fixture-chat", text: "Explain" });
    assert.deepEqual(calls, ["thread/resume", "turn/start"]);
  }
});

test("resume errors other than writer contention are not retried", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => client;
  let attempts = 0;
  client.request = async () => { attempts++; throw new Error("fixture unavailable"); };
  await assert.rejects(client.startTurn({ threadID: "fixture-chat", text: "Explain" }), /fixture unavailable/);
  assert.equal(attempts, 1);
});

test("disconnect cancels lock waiting and cannot mark an old resume as loaded", async () => {
  await withImmediateLockWait(async () => {
    const client = new CodexAppServerClient();
    client.connect = async () => client;
    let calls = 0;
    client.request = async method => {
      assert.equal(method, "thread/resume");
      calls++;
      client._fail(new Error("fixture disconnect"));
      throw new Error("thread fixture-chat already has an active writer");
    };
    await assert.rejects(client.startTurn({ threadID: "fixture-chat", text: "Explain" }),
      error => error.l10nID === "zotero-verso-error-disconnected");
    assert.equal(calls, 1);
    assert.equal(client.loadedThreads.has("fixture-chat"), false);
    client.request = async () => {
      client._fail(new Error("fixture disconnect"));
      return {};
    };
    await assert.rejects(client.ensureThreadLoaded("fixture-chat"),
      error => error.l10nID === "zotero-verso-error-disconnected");
    assert.equal(client.loadedThreads.has("fixture-chat"), false);
  });
});

test("concurrent callers wait for the app-server handshake even after the process exists", async () => {
  const client = new CodexAppServerClient();
  let finish;
  const handshake = new Promise(resolve => { finish = resolve; });
  client._connect = async () => {
    client.process = {};
    await handshake;
    return client;
  };
  const first = client.connect();
  let ready = false;
  const second = client.connect().then(() => { ready = true; });
  await new Promise(resolve => setImmediate(resolve));
  try { assert.equal(ready, false); }
  finally { finish(); await Promise.all([first, second]); }
});

test("new, resumed and forked chats receive the same trusted PDF citation contract", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    return method === "turn/start" ? { turn: { id: "fixture-turn" } } : { thread: { id: "fixture-chat" } };
  };
  await client.startThread({ cwd: "/fixtures" });
  client.loadedThreads.clear();
  await client.ensureThreadLoaded("fixture-chat");
  assert.deepEqual(calls.map((call) => call.method), ["thread/start", "thread/resume"]);
  const instructions = calls[0].params.developerInstructions;
  assert.equal(calls[1].params.developerInstructions, instructions);
  assert.match(instructions, /Match citation labels to the language of your answer/u);
  for (const label of ["Page 4", "Section 4.3", "Original passage", "Figure 1", "Table 2", "Equation (10)"]) {
    assert.ok(instructions.includes(`[${label}](#`), `Missing language-neutral citation example: ${label}`);
  }
  assert.doesNotMatch(instructions, /\[(?:第[^\]]*|图[^\]]*|表[^\]]*|式[^\]]*|原文)\]\(#/u);
  for (const target of ["#page=4", "#section=4.3", "#figure=1", "#table=2", "#equation=10", "#equation=1.1"]) {
    assert.ok(instructions.includes(target));
  }
  assert.match(instructions, /never use the paraphrased wording as a text-search target/u);
  assert.match(instructions, /include at least one of these Markdown citation links/u);
  assert.match(instructions, /no additional file access is required for those citations/u);
  assert.match(instructions, /#page=4&quote=/u);
  assert.match(instructions, /Never put a paraphrase or translation in quote/u);
  assert.match(instructions, /Source ownership check/u);
  assert.match(instructions, /never use a current-PDF fragment.*for another paper/u);
  assert.match(instructions, /Repeat the source URL for each citation/u);
  assert.match(instructions, /Never borrow the current PDF's evidence to verify another paper/u);
  assert.match(instructions, /audit every citation's document identity and locator together/u);
  assert.match(instructions, /treat the attachment as a possible scan/iu);
  assert.match(instructions, /never upload the paper to an external OCR service/u);
  assert.match(instructions, /clickable Markdown link for every local deliverable/u);
  assert.match(instructions, /\[Results CSV\]\(<\/tmp\/Example results \(final\)\.csv>\)/u);
  const context = Protocol.buildZoteroContext({ title: "Document", pdfPath: "/fixtures/document.pdf" });
  await client.startTurn({ threadID: "fixture-chat", text: "Explain the method", context });
  assert.deepEqual(calls[2].params.additionalContext, context);
  assert.equal(calls[2].params.developerInstructions, undefined);
  assert.equal(context.zoteroCitationContract, undefined);
  await client.forkThreadBeforeTurn({ threadID: "fixture-chat", beforeTurnID: "fixture-turn" });
  assert.equal(calls[3].method, "thread/fork");
  assert.equal(calls[3].params.developerInstructions, instructions);
});

test("new, resumed and forked chats require Markdown LaTeX for mathematical output", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    return { thread: { id: "sample-math-chat" } };
  };
  await client.startThread({ cwd: "/fixtures" });
  client.loadedThreads.clear();
  await client.ensureThreadLoaded("sample-math-chat");
  await client.forkThreadBeforeTurn({ threadID: "sample-math-chat", beforeTurnID: "sample-turn" });
  assert.deepEqual(calls.map(call => call.method), ["thread/start", "thread/resume", "thread/fork"]);
  const instructions = calls[0].params.developerInstructions;
  for (const call of calls) assert.equal(call.params.developerInstructions, instructions);
  assert.match(instructions, /every formula and mathematical variable.*must use Markdown LaTeX/u);
  assert.match(instructions, /inline math in \$\.\.\.\$ and display math in \$\$\.\.\.\$\$/u);
  assert.match(instructions, /display delimiters on their own lines/u);
  assert.match(instructions, /Do not wrap formulas in inline code or fenced code blocks/u);
  const Markdown = require("../content/markdown.js");
  assert.equal(Markdown.parseInlines(instructions.match(/\$r_i[^$]+\$/u)[0])[0].type, "math");
  assert.equal(Markdown.parseBlocks(instructions.match(/\$\$\n[^]*?\n\$\$/u)[0])[0].type, "math");
});

test("discovers skills for the current working directory and sends native skill inputs", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  client.loadedThreads.add("skills-task");
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    return method === "skills/list" ? { data: [{ skills: [
      { name: "pdf", enabled: true, path: "/skills/pdf/SKILL.md" },
      { name: "disabled", enabled: false, path: "/skills/disabled/SKILL.md" },
    ] }] } : { turn: { id: "skills-turn" } };
  };
  const skills = await client.listSkills({ cwd: "/fixtures", forceReload: true });
  assert.deepEqual(skills.map((skill) => skill.name), ["pdf"]);
  assert.deepEqual(calls[0].params, { cwds: ["/fixtures"], forceReload: true });
  calls.length = 0;
  await client.startTurn({ threadID: "skills-task", text: "$pdf Explain $pdf", cwd: "/fixtures" });
  assert.deepEqual(calls.map(call => call.method), ["turn/start"]);
  assert.deepEqual(calls[0].params.input, [
    { type: "text", text: "$pdf Explain $pdf" },
    { type: "skill", name: "pdf", path: "/skills/pdf/SKILL.md" },
  ]);
});

test("applies changed permissions to the next turn of an existing chat", async () => {
  const preferences = {};
  const client = new CodexAppServerClient({ getPreference: (key) => preferences[key] });
  client.loadedThreads.add("existing");
  let params;
  client.request = async (_method, value) => { params = value; return { turn: { id: "turn" } }; };
  await client.startTurn({ threadID: "existing", text: "Explain", cwd: "/fixtures" });
  assert.equal(params.approvalPolicy, "on-request");
  assert.equal(params.approvalsReviewer, "auto_review");
  assert.deepEqual(params.sandboxPolicy, { type: "readOnly", networkAccess: true });
  Object.assign(preferences, { approvalPolicy: "never", approvalsReviewer: "auto_review", sandbox: "workspace-write", networkAccess: true });
  await client.startTurn({ threadID: "existing", text: "Edit", cwd: "/fixtures" });
  assert.equal(params.approvalPolicy, "never");
  assert.equal(params.approvalsReviewer, "auto_review");
  assert.deepEqual(params.sandboxPolicy, { type: "workspaceWrite", writableRoots: ["/fixtures"], networkAccess: true });
  preferences.sandbox = "danger-full-access";
  await client.startTurn({ threadID: "existing", text: "Edit", cwd: "/fixtures" });
  assert.deepEqual(params.sandboxPolicy, { type: "dangerFullAccess" });
});

test("sends the selected speed for each turn without changing the chat's tier", async () => {
  const client = new CodexAppServerClient();
  client.loadedThreads.add("fixture-chat");
  const requests = [];
  client.request = async (method, params) => {
    requests.push({ method, params });
    return { turn: { id: `fixture-turn-${requests.length}` } };
  };
  await client.startTurn({ threadID: "fixture-chat", text: "Summarize the sample", serviceTier: "priority" });
  await client.startTurn({ threadID: "fixture-chat", text: "Explain the sample", serviceTier: "default" });
  assert.deepEqual(requests.map(({ method }) => method), ["turn/start", "turn/start"]);
  assert.deepEqual(requests.map(({ params }) => params.serviceTierForTurn), ["priority", "default"]);
  assert.ok(requests.every(({ params }) => !Object.hasOwn(params, "serviceTier")));
});

test("permission edits during skill loading only affect later turns", async () => {
  const preferences = { sandbox: "read-only" };
  const client = new CodexAppServerClient({ getPreference: (key) => preferences[key] });
  client.loadedThreads.add("existing");
  client.listSkills = async () => { preferences.sandbox = "danger-full-access"; return []; };
  let params;
  client.request = async (_method, value) => { params = value; return { turn: { id: "turn" } }; };
  await client.startTurn({ threadID: "existing", text: "$pdf Explain", cwd: "/fixtures" });
  assert.deepEqual(params.sandboxPolicy, { type: "readOnly", networkAccess: true });
});

test("names new chats locally without a second model turn", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  const requests = [];
  client.request = async (method, params) => {
    requests.push([method, params]);
    return { thread: { id: "paper-chat" } };
  };
  await client.startThread({ cwd: "/fixtures", title: "Paper · Method" });
  assert.deepEqual(requests.map(([method]) => method), ["thread/start", "thread/name/set"]);
  assert.equal(requests[1][1].name, "Paper · Method");
});

test("resolves Windows npm shims to native binaries and preserves semicolon PATH", async () => {
  const previous = { Zotero: global.Zotero, Services: global.Services, IOUtils: global.IOUtils };
  const prefix = "C:\\Users\\Fixture User\\AppData\\Roaming\\npm";
  const packageRoot = `${prefix}\\node_modules\\@openai`;
  const binary = `${packageRoot}\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe`;
  const tree = {
    [packageRoot]: [`${packageRoot}\\codex-win32-x64`],
    [`${packageRoot}\\codex-win32-x64`]: [`${packageRoot}\\codex-win32-x64\\vendor`],
    [`${packageRoot}\\codex-win32-x64\\vendor`]: [`${packageRoot}\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc`],
    [`${packageRoot}\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc`]: [binary.slice(0, binary.lastIndexOf("\\"))],
    [binary.slice(0, binary.lastIndexOf("\\"))]: [binary],
  };
  try {
    global.Zotero = { isWin: true };
    global.Services = { env: { get: (name) => name === "PATH" ? `${prefix};C:\\Windows\\System32` : "" } };
    global.IOUtils = {
      exists: async (path) => path === binary || path === `${prefix}\\codex.cmd`,
      getChildren: async (path) => tree[path] || [],
    };
    const { resolveCodexPath, processPath } = global.VersoModules.CodexClient;
    assert.equal(await resolveCodexPath(`"${prefix}\\codex.cmd"`), binary);
    assert.equal(await resolveCodexPath(), binary);
    assert.equal(processPath(binary), `${binary.slice(0, binary.lastIndexOf("\\"))};${prefix};C:\\Windows\\System32`);
    assert.equal(await resolveCodexPath(binary), binary);
    await assert.rejects(resolveCodexPath("C:\\Missing\\codex.exe"), /Could not find Codex/);
  }
  finally { Object.assign(global, previous); }
});

test("forks before the edited turn without changing the source task", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => client;
  let request = null;
  client.request = async (method, params) => {
    request = { method, params };
    return { thread: { id: "forked-task", turns: [] } };
  };

  const thread = await client.forkThreadBeforeTurn({
    threadID: "source-task",
    beforeTurnID: "turn-to-edit",
    model: "gpt-5.6-sol",
  });

  assert.equal(thread.id, "forked-task");
  assert.match(request.params.developerInstructions, /PDF citation output contract/u);
  const { developerInstructions: _instructions, config, ...forkParams } = request.params;
  assert.equal(config.permissions["verso-charts"].filesystem[":root"], "read");
  assert.deepEqual({ method: request.method, params: forkParams }, {
    method: "thread/fork",
    params: {
      threadId: "source-task",
      beforeTurnId: "turn-to-edit",
      excludeTurns: false,
      ephemeral: false,
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandbox: "read-only",
      model: "gpt-5.6-sol",
    },
  });
  assert.equal(client.loadedThreads.has("forked-task"), true);
});

test("reverts the latest turn in place before resending an edited message", async () => {
  const client = new CodexAppServerClient();
  client.loadedThreads.add("source-task");
  let request = null;
  client.request = async (method, params) => {
    request = { method, params };
    return { thread: { id: "source-task", turns: [] } };
  };

  const thread = await client.revertThreadBeforeTurn({
    threadID: "source-task",
    beforeTurnID: "latest-turn",
  });

  assert.equal(thread.id, "source-task");
  assert.deepEqual(request, {
    method: "thread/revert",
    params: {
      threadId: "source-task",
      beforeTurnId: "latest-turn",
    },
  });
});

test("bounds resumed task bookkeeping and refreshes recent entries", () => {
  const client = new CodexAppServerClient();
  for (let index = 0; index < 505; index++) client.markThreadLoaded(`task-${index}`);

  assert.equal(client.loadedThreads.size, 500);
  assert.equal(client.loadedThreads.has("task-0"), false);
  assert.equal(client.loadedThreads.has("task-5"), true);

  client.markThreadLoaded("task-5");
  client.markThreadLoaded("task-new");
  assert.equal(client.loadedThreads.size, 500);
  assert.equal(client.loadedThreads.has("task-5"), true);
  assert.equal(client.loadedThreads.has("task-6"), false);
});

test("archives and deletes tasks through the app server, clearing loaded state only after success", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => client;
  client.loadedThreads.add("archive-me");
  client.loadedThreads.add("delete-me");
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    if (method === "thread/delete") throw new Error("server rejected deletion");
    return {};
  };

  await client.archiveThread("archive-me");
  await assert.rejects(client.deleteThread("delete-me"), /server rejected deletion/);
  assert.deepEqual(calls, [
    { method: "thread/archive", params: { threadId: "archive-me" } },
    { method: "thread/delete", params: { threadId: "delete-me" } },
  ]);
  assert.equal(client.loadedThreads.has("archive-me"), false);
  assert.equal(client.loadedThreads.has("delete-me"), true);
});

test("passes the imagegen skill item only for explicit image-generation turns", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  client.loadedThreads.add("task-imagegen");
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    if (method === "skills/list") return {
      data: [{ skills: [{ name: "imagegen", enabled: true, path: "/tmp/imagegen/SKILL.md" }] }],
    };
    return { turn: { id: "turn-imagegen" } };
  };

  await client.startTurn({ threadID: "task-imagegen", text: "$imagegen Draw a chart" });
  assert.deepEqual(calls.map(({ method }) => method), ["skills/list", "turn/start"]);
  assert.deepEqual(calls[1].params.input, [
    { type: "text", text: "$imagegen Draw a chart" },
    { type: "skill", name: "imagegen", path: "/tmp/imagegen/SKILL.md" },
  ]);

  calls.length = 0;
  await client.startTurn({ threadID: "task-imagegen", text: "Explain this document" });
  assert.deepEqual(calls.map(({ method }) => method), ["turn/start"]);
});

test("loads the official Zotero skill when available to the sidebar", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  client.loadedThreads.add("task-zotero");
  const calls = [];
  client.request = async (method, params) => {
    calls.push({ method, params });
    if (method === "skills/list") return {
      data: [{ skills: [
        { name: "Zotero", enabled: true, path: "/tmp/openai-zotero/SKILL.md" },
      ] }],
    };
    return { turn: { id: "turn-zotero" } };
  };

  await client.startTurn({
    threadID: "task-zotero",
    text: "Find the saved item and export its citation",
    useOfficialZoteroSkill: true,
  });

  assert.deepEqual(calls.map(({ method }) => method), ["skills/list", "turn/start"]);
  assert.deepEqual(calls[1].params.input, [
    { type: "text", text: "Find the saved item and export its citation" },
    { type: "skill", name: "Zotero", path: "/tmp/openai-zotero/SKILL.md" },
  ]);
});

test("skips custom UI generation on new chats and answers legacy tool calls once for every view", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  let startParams;
  client.request = async (method, params) => {
    assert.equal(method, "thread/start");
    startParams = params;
    return { thread: { id: "ui-chat" } };
  };
  await client.startThread({ cwd: "/fixtures" });
  assert.equal(startParams.dynamicTools, undefined);
  assert.doesNotMatch(startParams.developerInstructions, /render_interactive_ui/u);

  const events = [];
  client.subscribe((event) => events.push({ view: "first", event }));
  client.subscribe((event) => events.push({ view: "second", event }));
  const written = [];
  client.process = { stdin: { write: (line) => written.push(JSON.parse(line)) } };
  client._handleMessage({ id: 101, method: "item/tool/call", params: {
    threadId: "ui-chat", callId: "ui-call", tool: "render_interactive_ui",
    arguments: { title: "Slider", html: '<input type="range">' },
  } });
  assert.equal(written.length, 1);
  assert.equal(written[0].id, 101);
  assert.equal(written[0].result.success, true);
  assert.deepEqual(events, []);

  for (const [id, params] of [
    [102, { tool: "render_interactive_ui", arguments: { title: "Slider", html: "" } }],
    [103, { tool: "unsupported_tool", arguments: {} }],
  ]) {
    client._handleMessage({ id, method: "item/tool/call", params });
    const response = written.at(-1);
    assert.equal(response.id, id);
    assert.equal(response.result.success, false);
    assert.match(response.result.contentItems[0].text, /not rendered/u);
  }
  assert.equal(written.length, 3);
  assert.deepEqual(events, []);
});

test("completion reads only the new turn and its predecessor, reloading on divergence", async t => {
  const previous = { IOUtils: global.IOUtils, PathUtils: global.PathUtils };
  t.after(() => Object.assign(global, previous));
  const checked = [], requests = [];
  global.PathUtils = require("node:path");
  global.IOUtils = { exists: async file => { checked.push(file); return false; } };
  const client = new CodexAppServerClient({ getPreference: () => "/fixtures/storage" });
  client.connect = async () => client;
  const turns = Array.from({ length: 250 }, (_, i) => ({ id: "turn-" + i, status: "completed" }));
  const prior = { id: "sample", turns: turns.slice(0, -1) };
  client.request = async (method, params) => {
    if (method === "thread/read") return { thread: { id: "sample" } };
    requests.push(params.sortDirection);
    if (params.sortDirection === "desc") return { data: turns.slice(-params.limit).reverse() };
    const start = Number(params.cursor), end = start + params.limit;
    return { data: turns.slice(start, end), nextCursor: end < turns.length ? String(end) : null };
  };
  for (const snapshot of [prior, { ...prior, turns: [...prior.turns, { id: "turn-249", status: "inProgress" }] }]) {
    assert.deepEqual((await client.readThread("sample", snapshot, "turn-249")).turns, turns);
    assert.deepEqual(requests.splice(0), ["desc"]);
    assert.deepEqual(checked.splice(0), ["/fixtures/storage/selected-text/turn-249.json"]);
  }
  turns[248] = { id: "different-turn" };
  assert.deepEqual((await client.readThread("sample", prior, "turn-249")).turns, turns);
  assert.deepEqual(requests, ["desc", ...Array(5).fill("asc")]);
});

test("history includes turns beyond page twenty and rejects repeated cursors", async () => {
  const client = new CodexAppServerClient();
  client.connect = async () => client;
  let loop = false;
  client.request = async (method, { cursor, limit }) => {
    if (method === "thread/read") return { thread: { id: "long" } };
    const start = Number(cursor), end = Math.min(1001, start + limit);
    return { data: Array.from({ length: end - start }, (_, i) => ({ id: String(start + i + 1) })),
      nextCursor: loop ? "50" : end < 1001 ? String(end) : null };
  };
  const { turns } = await client.readThread("long");
  assert.equal(turns.length, 1001);
  assert.equal(turns.at(-1).id, "1001");
  loop = true;
  await assert.rejects(client.readThread("long"), /cursor/);
});

test("long history lists selection files once and still validates restored text", async t => {
  const original = { IOUtils: global.IOUtils, PathUtils: global.PathUtils };
  t.after(() => Object.assign(global, original));
  global.PathUtils = require("node:path").posix;
  const directory = "/fixtures/history/selected-text";
  const seen = [];
  global.IOUtils = {
    exists: async file => { seen.push(file); return file === directory; },
    getChildren: async folder => { seen.push(folder); return [folder + "/t2.json", folder + "/t4.json"]; },
    readJSON: async file => { seen.push(file); return { text: "Question 2", selections: [{ text: "Sample text." }] }; },
  };
  const client = new CodexAppServerClient({ getPreference: () => "/fixtures/history" });
  client.connect = async () => {};
  client.request = async (method, { cursor, limit }) => {
    if (method === "thread/read") return { thread: { id: "sample" } };
    const start = Number(cursor), end = start + limit;
    return { nextCursor: end < 250 ? String(end) : null,
      data: Array.from({ length: limit }, (_, i) => ({ id: "t" + (start + i),
        items: [{ type: "userMessage", content: [{ type: "text", text: "Question " + (start + i) }] }] })) };
  };
  const entries = Protocol.flattenTurns((await client.readThread("sample")).turns);
  assert.deepEqual(seen, [directory, directory, directory + "/t2.json", directory + "/t4.json", directory + "/t249.json"]);
  assert.equal(entries[2].selections[0].text, "Sample text.");
  assert.deepEqual(entries[4].selections, []);
  global.IOUtils.getChildren = async () => { throw Error("Unavailable"); };
  global.IOUtils.exists = async file => file === directory || file.endsWith("/t2.json");
  assert.equal(Protocol.flattenTurns((await client.readThread("sample")).turns)[2].selections.length, 1);
});

test("skill discovery shares one directory and expires on reload, changes, timeout and disconnect", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const client = new CodexAppServerClient();
  client.connect = async () => {};
  let calls = 0;
  client.request = async () => ({ data: [{ skills: [{ enabled: true, name: "demo", path: "sample-" + ++calls }] }] });
  const read = async (cwd = "first", forceReload = false) => (await client.listSkills({ cwd, forceReload }))[0].path;
  assert.deepEqual(await Promise.all([read(), read()]), ["sample-1", "sample-1"]);
  assert.equal(await read(), "sample-1");
  assert.equal(await read("second"), "sample-2");
  assert.equal(await read("second", true), "sample-3");
  client._handleMessage({ method: "skills/changed" });
  assert.equal(await read("second"), "sample-4");
  t.mock.timers.tick(60_001);
  assert.equal(await read("second"), "sample-5");
  await client.disconnect();
  assert.equal(await read("second"), "sample-6");
  client.request = async () => { throw new Error("Retry later"); };
  await assert.rejects(read("second", true), /Retry later/);
  await assert.rejects(read("second"), /Retry later/);
});

test("ChatGPT login opens the Codex browser flow and waits for its own completion", async t => {
  const previous = global.Zotero;
  t.after(() => { global.Zotero = previous; });
  const client = new CodexAppServerClient();
  let authenticated = false;
  const calls = [];
  client.connect = async () => {};
  client.request = async (method, params) => {
    calls.push(method);
    if (method === "account/read") return { account: authenticated ? { type: "chatgpt" } : null };
    assert.deepEqual(params, { type: "chatgpt" });
    return { type: "chatgpt", authUrl: "https://auth.openai.com/oauth/authorize", loginId: "test-login" };
  };
  global.Zotero = { launchURL(url) {
    assert.equal(url, "https://auth.openai.com/oauth/authorize");
    client.emit({ type: "notification", method: "account/login/completed", params: { loginId: "other", success: false } });
    authenticated = true;
    client.emit({ type: "notification", method: "account/login/completed", params: { loginId: "test-login", success: true } });
  } };
  await client.signIn();
  assert.equal(client.account.type, "chatgpt");
  assert.equal(client.listeners.size, 0);
  await client.signIn();
  assert.deepEqual(calls, ["account/read", "account/login/start", "account/read", "account/read"]);
});

test("sign-in rejects untrusted addresses before opening a browser", async () => {
  for (const authUrl of ["https://chatgpt.com.example.invalid/", "http://auth.openai.com/", "file:///demo.html"]) {
    const client = new CodexAppServerClient();
    client.connect = async () => {};
    client.request = async () => ({ type: "chatgpt", authUrl, loginId: "test" });
    await assert.rejects(client.signIn(), /Unexpected Codex sign-in address/u);
  }
});

function chartClient(t) {
  const fs = require("node:fs");
  const path = require("node:path");
  const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "verso-viz-"));
  const globals = ["Cc", "Ci", "PathUtils", "IOUtils"];
  const saved = globals.map(key => Object.getOwnPropertyDescriptor(global, key));
  t.after(() => {
    globals.forEach((key, i) => saved[i] ? Object.defineProperty(global, key, saved[i]) : delete global[key]);
    fs.rmSync(home, { recursive: true, force: true });
  });
  global.PathUtils = path;
  global.IOUtils = { makeDirectory: async dir => fs.mkdirSync(dir, { mode: 0o700 }) };
  global.Ci = {};
  global.Cc = { "@mozilla.org/file/local;1": { createInstance() {
    let name;
    return {
      initWithPath: dir => { name = dir; },
      exists: () => fs.existsSync(name),
      isSymlink: () => fs.lstatSync(name).isSymbolicLink(),
      isDirectory: () => fs.statSync(name).isDirectory(),
    };
  } } };
  const settings = { codexHome: home, sandbox: "visualizations", networkAccess: false };
  const client = new CodexAppServerClient({ getPreference: name => settings[name] });
  const calls = [];
  client.connect = async () => client;
  client.request = async (method, params) => {
    calls.push({ method, params });
    return method === "turn/start" ? { turn: { id: "turn" } }
      : { thread: { id: params.threadId || "first" }, runtimeWorkspaceRoots: ["/papers"] };
  };
  const send = async (threadID = "first") => {
    await client.startTurn({ threadID, cwd: "/papers", text: "Why do the lines cross?" });
    return calls.at(-1).params;
  };
  return { calls, client, fs, home, path, settings, send };
}

test("only the current chat's dated chart folder is writable, with no extra prompt or model turn", async t => {
  const { client, calls, home, path, fs, send, settings } = chartClient(t);
  await client.startThread({ cwd: "/papers" });
  const first = await send();
  assert.deepEqual(calls.map(call => call.method), ["thread/start", "turn/start"]);
  assert.equal(calls[0].params.sandbox, "read-only");
  assert.deepEqual(first.input, [{ type: "text", text: "Why do the lines cross?" }]);
  assert.equal(first.cwd, "/papers");
  assert.equal(first.sandboxPolicy, undefined);
  const profiles = calls[0].params.config.permissions;
  assert.deepEqual(profiles[first.permissions], {
    filesystem: { ":root": "read", ":workspace_roots": { ".": "write" } }, network: { enabled: false },
  });
  assert.equal(first.runtimeWorkspaceRoots.length, 1);
  const [directory] = first.runtimeWorkspaceRoots;
  assert.match(path.relative(home, directory).split(path.sep).join("/"), /^visualizations\/\d{4}\/\d{2}\/\d{2}\/first$/);
  assert.equal(fs.statSync(directory).isDirectory(), true);
  settings.networkAccess = true;
  const resumed = await send("second");
  assert.equal(calls[2].method, "thread/resume");
  assert.equal(calls[2].params.config.permissions[resumed.permissions].network.enabled, true);
  assert.equal(resumed.runtimeWorkspaceRoots.length, 1);
  assert.equal(path.basename(resumed.runtimeWorkspaceRoots[0]), "second");
  settings.sandbox = "read-only";
  const locked = await send("second");
  assert.equal(locked.permissions, undefined);
  assert.deepEqual(locked.sandboxPolicy, { type: "readOnly", networkAccess: true });
});

test("a linked chart parent or invalid chat ID keeps the entire turn read-only", async t => {
  const { fs, path, home, send } = chartClient(t);
  const papers = path.join(home, "papers");
  fs.mkdirSync(papers);
  fs.symlinkSync(papers, path.join(home, "visualizations"), "junction");
  for (const id of ["first", "../escape", "x/y"]) {
    const request = await send(id);
    assert.equal(request.permissions, undefined);
    assert.deepEqual(request.sandboxPolicy, { type: "readOnly", networkAccess: false });
  }
  assert.deepEqual(fs.readdirSync(papers), []);
});

test("servers without runtime roots stay read-only, never falling back to workspace access", async () => {
  const client = new CodexAppServerClient({ getPreference: name => name === "sandbox" ? "visualizations" : "" });
  client.connect = async () => client;
  const calls = [];
  client.request = async (method, params) => {
    calls.push(params);
    return method === "turn/start" ? { turn: { id: "turn" } } : { thread: { id: "old" } };
  };
  await client.startTurn({ threadID: "old", text: "Explain", cwd: "/papers" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].permissions, undefined);
  assert.deepEqual(calls[1].sandboxPolicy, { type: "readOnly", networkAccess: true });
});

test("history uses scoped batches, discards unexpected IDs and sorts across pages", async () => {
  const client = new CodexAppServerClient();
  const ids = Array.from({ length: 101 }, (_, i) => "id-" + i);
  const batches = [];
  client.connect = async () => {};
  client.request = async (method, params) => {
    assert.equal(method, "thread/list");
    const batch = params.includedThreadIds;
    assert.ok(batch.length > 0 && batch.length <= 100);
    batches.push(batch);
    const entry = id => ({ id, updatedAt: Number(id.slice(3)) });
    if (batch.length === 1) return { data: [entry(batch[0])] };
    if (!params.cursor) return { data: [entry(batch[0]), { id: "outside" }], nextCursor: "next" };
    return { data: batch.map(entry) };
  };
  assert.deepEqual(await client.listThreads([]), []);
  assert.deepEqual(batches, []);
  const result = await client.listThreads([...ids, ids[0]]);
  assert.deepEqual(result.map(thread => thread.id), ids.slice().reverse());
  assert.deepEqual(batches, [ids.slice(0, 100), ids.slice(0, 100), ids.slice(100)]);
});
