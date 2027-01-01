/* Offline reader fixture. All papers, conversations and responses below are simulated. */
(async () => {
  const options = new URLSearchParams(location.search);
  if (options.has("width")) document.body.style.setProperty("--width", Math.max(260, Math.min(800, Number(options.get("width")) || 440)) + "px");
  if (["light", "dark"].includes(options.get("theme"))) document.documentElement.style.colorScheme = options.get("theme");
  const { SidebarManager, SidebarView } = window.VersoModules.Sidebar;
  const { messages, visual } = window.VersoDemo || {
    messages: await (await fetch("/locale/zh-CN/zotero-verso.ftl")).text(),
    visual: await (await fetch("/dev/sample-visual.html")).text(),
  };

  // The standalone browser lacks Zotero's Fluent API. Read simple strings and
  // attributes from the real translation file and keep fallbacks for plurals.
  const translations = new Map();
  let message;
  for (const line of messages.split("\n")) {
    const row = /^([\w-]+) =\s*(.*)/u.exec(line);
    const attr = /^\s+\.([\w-]+) = (.+)/u.exec(line);
    if (row) {
      message = { value: row[2] || null, attributes: [] };
      translations.set(row[1], message);
    } else if (attr && message) message.attributes.push({ name: attr[1], value: attr[2] });
  }
  window.Localization = class {
    formatValueSync(id, args) {
      return translations.get(id)?.value?.replace(/\{ \$(\w+) \}/gu, (_, key) => args?.[key] ?? "") ?? null;
    }
    formatMessagesSync(requests) {
      return requests.map(({ id, args }) => ({
        value: this.formatValueSync(id, args), attributes: translations.get(id)?.attributes,
      }));
    }
  };
  window.VersoModules.Localization.configure(() => "zh-CN");

  const article = document.querySelector("#paper");
  const quote = document.querySelector("#quote");
  const paper = {
    itemID: 1, attachmentID: 2, title: "Interpreting Interaction Effects",
    tabType: "reader", pdfPath: "/demo/papers/interactions/paper.pdf",
  };
  const selection = { attachmentID: paper.attachmentID, pageNumber: 8, pageLabel: "8", text: quote.textContent };
  const path = "/demo/visualizations/2026/12/30/slopes/slope.html";
  const marker = '\uE200visualize\uE202' + JSON.stringify({ path, mode: "wide" }) + '\uE201';
  const preferences = new Map(Object.entries({
    paperOnlyChats: true, paperThreads: "{}", language: "zh-CN",
  }));
  const listeners = new Set();
  const threads = new Map();
  function addThread(id, name, question, answer, selections, age = 0) {
    threads.set(id, {
      id, name, cwd: "/demo/papers/interactions", updatedAt: Date.now() / 1000 - age,
      turns: [{
        id: "first-" + id, status: "completed", items: [
          { id: "user-" + id, type: "userMessage", content: [{ type: "text", text: question }], selections },
          { id: "assistant-" + id, type: "agentMessage", phase: "final", text: answer },
        ],
      }],
    });
  }
  addThread("slopes", "负交互项与两组斜率", "交互项为负，为什么两条线都向上？",
    "负的是**斜率之差**。虚线的斜率是 0.8，实线的斜率是 0.8 + β。当 β 为 −0.5 时，两条线的斜率仍然都是正数。\n\n" + marker, [selection]);
  addThread("practice", "如何读懂表 2", "表 2 里的数字代表什么？",
    "每多练习一小时，第一组的预测得分增加 **0.8 分**，第二组增加 **0.3 分**。两组相差 0.5 分。", [], 3600);

  const emit = (method, params) => listeners.forEach(listener => listener({ type: "notification", method, params }));
  let next = 0;
  function editThread({ threadID, beforeTurnID }, fork) {
    const thread = structuredClone(threads.get(threadID));
    if (fork) thread.id = "preview-" + ++next;
    thread.turns = thread.turns.slice(0, thread.turns.findIndex(turn => turn.id === beforeTurnID));
    threads.set(thread.id, thread);
    return thread;
  }
  const client = {
    process: {}, account: {},
    visualizationRoot: () => "/demo",
    readVisualization: async file => file === path ? visual : "",
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    listModels: async () => [{
      model: "codex", displayName: "Codex", isDefault: true,
      defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"],
    }],
    listSkills: async () => [],
    listThreads: async ids => [...threads.values()].filter(thread => ids.includes(thread.id)).map(thread => ({ ...thread, label: thread.name, timestamp: thread.updatedAt * 1000 })),
    readThread: async id => structuredClone(threads.get(id)),
    startThread: async ({ cwd, title }) => {
      const thread = { id: "preview-" + ++next, name: title, cwd, turns: [], updatedAt: Date.now() / 1000 };
      threads.set(thread.id, thread);
      return structuredClone(thread);
    },
    revertThreadBeforeTurn: async request => editThread(request, false),
    forkThreadBeforeTurn: async request => editThread(request, true),
    startTurn: async ({ threadID, text, selections, images }) => {
      const id = "turn-" + ++next;
      const content = [{ type: "text", text }, ...images.map(({ url }) => ({ type: "image", url }))];
      const turn = { id, status: "inProgress", items: [{ id: "u-" + id, type: "userMessage", content, selections }] };
      threads.get(threadID).turns.push(turn);
      emit("turn/started", { threadId: threadID, turn: { id } });
      const chunks = [
        "离线示例回复\n\n",
        selections.length && /翻译/u.test(text) && selections[0].text === selection.text
          ? "这句话可以译为「交互项为负」。"
          : "把 β 调到 **−0.8**，第二组的斜率就是 0，实线会变成一条水平线。",
      ];
      chunks.forEach((delta, index) => setTimeout(() => {
        if (turn.status !== "inProgress") return;
        emit("item/agentMessage/delta", { threadId: threadID, turnId: id, itemId: "a-" + id, delta });
        if (index === chunks.length - 1) {
          turn.status = "completed";
          turn.items.push({ id: "a-" + id, type: "agentMessage", phase: "final", text: chunks.join("") });
          emit("turn/completed", { threadId: threadID, turn: { id, status: "completed" } });
        }
      }, (index + 1) * 430));
      return { id };
    },
    interruptTurn: async (threadID, turnID) => {
      threads.get(threadID).turns.find(turn => turn.id === turnID).status = "interrupted";
      emit("turn/completed", { threadId: threadID, turn: { id: turnID, status: "interrupted" } });
    },
    archiveThread: async id => threads.delete(id),
    deleteThread: async id => threads.delete(id),
    reconnect: async () => {}, respond() {},
  };
  const manager = new SidebarManager({
    client, getPreference: key => preferences.get(key), setPreference: (key, value) => preferences.set(key, value),
    log: (message, error) => { if (error) console.error(message, error); },
  });
  manager.getPdfText = async () => ({ text: "\f".repeat(7) + article.textContent, extractedPages: 8 });
  const view = new SidebarView(manager, { doc: document, body: document.querySelector("#preview"), tabType: "reader" });
  manager.views.set("preview", view);
  view.context = paper;
  view.contextEpoch = 1;
  manager.paperIndex.record(paper, "practice");
  manager.setPaperThread(paper, "slopes");
  view.renderContextAttachment();
  view.openPdfReference = ({ quote: text }) => {
    const found = [...article.querySelectorAll("mark, p, tr")].find(node => node.textContent.trim() === text)
      || [...article.querySelectorAll("p, tr")].find(node => node.textContent.includes(text)) || quote;
    found.scrollIntoView({ block: "center", behavior: "smooth" });
    found.animate([{ backgroundColor: "#8886" }, { backgroundColor: "transparent" }], { duration: 1050 });
  };
  function ask() {
    const selected = window.getSelection();
    const text = article.contains(selected.anchorNode) && article.contains(selected.focusNode) && selected.toString().trim();
    manager.addSelection(paper.attachmentID, { ...selection, text: text || quote.textContent });
    selected.removeAllRanges();
    view.elements.input.focus();
  }
  const button = document.querySelector("#ask");
  button.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", ask);
  quote.addEventListener("click", () => { if (window.getSelection().isCollapsed) ask(); });
  await view.refreshModels();
  await view.refreshThreads();
  view.elements.transcript.scrollTop = 0;
  window.addEventListener("pagehide", () => view.destroy(), { once: true });
})();
