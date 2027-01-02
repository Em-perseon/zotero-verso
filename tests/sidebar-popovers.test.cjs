const test = require("node:test");
const assert = require("node:assert/strict");

global.VersoModules = {
  Protocol: require("../content/protocol.js"), CodexClient: {}, Markdown: {},
};
require("../content/localization.js");
require("../content/preferences.js");
require("../content/native-chat.js");
require("../content/sidebar.js");
const { SidebarView } = global.VersoModules.Sidebar;

function mountedView() {
  const listeners = new Map();
  const doc = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatch(type, target, path = [target, doc]) {
      const event = { type, target, composedPath: () => path };
      for (const listener of listeners.get(type) || []) listener(event);
    },
    createElement(tag = "div") {
      return {
        ownerDocument: doc, localName: tag, children: [], dataset: {}, attributes: {}, hidden: false, value: "", listeners: new Map(),
        get childElementCount() { return this.children.length; },
        style: { setProperty() {} },
        classList: {
          values: new Set(),
          add(value) { this.values.add(value); },
          remove(value) { this.values.delete(value); },
          contains(value) { return this.values.has(value); },
          toggle(value, enabled) { if (enabled) this.values.add(value); else this.values.delete(value); },
        },
        setAttribute(key, value) { this.attributes[key] = value; },
        getAttribute(key) { return this.attributes[key]; },
        removeAttribute(key) { delete this.attributes[key]; },
        addEventListener(type, listener) { this.listeners.set(type, listener); },
        removeEventListener(type) { this.listeners.delete(type); },
        click() { this.listeners.get("click")?.({ target: this, currentTarget: this, stopPropagation() {} }); },
        append(...children) {
          for (const child of children) { child.parentNode = this; this.children.push(child); }
        },
        appendChild(child) { this.append(child); return child; },
        insertBefore(child, anchor) {
          child.remove();
          child.parentNode = this;
          this.children.splice(this.children.indexOf(anchor), 0, child);
        },
        prepend(...children) { this.children.unshift(...children); },
        replaceChildren(...children) { this.children = []; this.append(...children); },
        remove() { this.parentNode.children = this.parentNode.children.filter(child => child !== this); },
        contains(target) {
          for (let node = target; node; node = node.parentNode) if (node === this) return true;
          return false;
        },
        querySelector(selector) {
          const children = this.children.flatMap(child => [child, ...(child.children || [])]);
          return children.find(child => selector === "button" ? child.localName === "button"
            : child.attributes?.["aria-selected"] === "true");
        },
        getBoundingClientRect: () => ({ top: 650, bottom: 707 }), focus() { doc.activeElement = this; },
      };
    },
    createElementNS() { return this.createElement(); },
  };
  const view = Object.assign(Object.create(SidebarView.prototype), {
    doc, body: doc.createElement(), manager: {
      getPreference() {},
      modelSettings: () => ({ read: () => "", catalog: () => [], save() {}, refresh: async () => [] }),
    },
    setStatus() {}, applyWorkProcessPreference() {}, renderContextAttachment() {},
    updateComposerState() {}, lockInitialShellHeight() {},
  });
  view.mount();
  return view;
}

test("composer and sent messages expose complete selected text as plain text", () => {
  const view = mountedView();
  const selection = { id: "sample-selection", pageNumber: 3, text: `${"A sample passage. ".repeat(12)}\n<plain text>` };
  view.context = { attachmentID: 2 };
  view.images = [];
  view.manager.getSelections = () => [selection];
  view.manager.getLiveSelection = () => null;
  const removed = [];
  view.manager.removeSelection = (attachment, id) => removed.push([attachment, id]);
  SidebarView.prototype.renderContextAttachment.call(view);
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const nodes = flatten(view.elements.attachments);
  assert.equal(view.elements.attachments.hidden, false);
  const text = nodes.find(node => node.className === "vso-selection-text");
  assert.equal(text.textContent, selection.text);
  assert.equal(text.children.length, 0);
  nodes.find(node => node.className === "vso-attachment-remove").click();
  assert.deepEqual(removed, [[2, selection.id]]);

  const entry = view.appendEntry({ role: "user", text: "", selections: [selection] });
  const quote = flatten(entry).find(node => node.className === "vso-selection-text");
  assert.equal(quote.textContent, selection.text);
  assert.equal(quote.children.length, 0);
});

test("each completed reply shows its own completion time", () => {
  const view = mountedView();
  const first = view.appendEntry({ role: "assistant", completedAt: 1796340000 });
  view.appendEntry({ role: "user" });
  const second = view.appendEntry({ role: "assistant", completedAt: 1796343600 });
  view.appendEntry({ role: "user" });
  const streaming = view.appendEntry({ role: "assistant" }, { streaming: true });
  const replyTime = node => node.children.flatMap(child => child.children)
    .find(child => child.localName === "time")?.dateTime;
  assert.equal(replyTime(first), new Date(1796340000 * 1000).toISOString());
  assert.equal(replyTime(second), new Date(1796343600 * 1000).toISOString());
  assert.equal(replyTime(streaming), undefined);
});

test("paper context stays out of the composer while the add menu remains available", () => {
  const view = mountedView();
  view.context = { attachmentID: 2, title: "Sample document", pdfPath: "/fixtures/document.pdf" };
  view.images = [];
  view.manager.getPreference = () => false;
  view.manager.getSelections = () => [];
  view.manager.getLiveSelection = () => null;
  SidebarView.prototype.renderContextAttachment.call(view);
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const attachment = flatten(view.elements.attachments);
  assert.equal(view.elements.attachments.hidden, true);
  assert.ok(!attachment.some(node => node.textContent === "Sample document"));
  assert.ok(!attachment.some(node => node.className === "vso-attachment-remove"));
  assert.ok(!flatten(view.elements.root).some(node => /vso-context-mode|vso-context-option/u.test(node.className || "")));
  view.elements.contextAddButton.click();
  assert.equal(view.elements.contextPopover.hidden, false);
  assert.ok(view.elements.contextPopover.children.includes(view.elements.imageOption));
  assert.ok(view.elements.contextPopover.children.includes(view.elements.generateImageOption));
});

function conversation(t, entries) {
  const view = mountedView();
  const { transcript } = view.elements;
  transcript.style.removeProperty = () => {};
  transcript.clientHeight = 600;
  transcript.scrollHeight = 1400;
  transcript.getBoundingClientRect = () => ({ top: 100, bottom: 700 });
  const markdown = global.VersoModules.Markdown;
  const previous = markdown.appendMarkdown;
  markdown.appendMarkdown = (_doc, node, text) => { node.textContent = text; };
  t.after(() => { markdown.appendMarkdown = previous; });
  view.renderTranscript(entries);
  transcript.scrollTop = 0;
  const nodes = transcript.children.filter(node => view.transcriptEntries.get(node).entry.role === "user");
  nodes.forEach((node, i) => {
    node.getBoundingClientRect = () => ({ top: 117 + i * 400 - transcript.scrollTop, bottom: 156 + i * 400 - transcript.scrollTop });
  });
  return view;
}

test("the timeline appears on the second question, ignores answer headings and resets on a chat switch", t => {
  const view = conversation(t, [{ role: "user", text: "First" }, { role: "assistant", text: "## Heading?" }]);
  const { transcript } = view.elements;
  const { nav } = view.timeline;
  const [rail] = nav.children;
  assert.equal(nav.hidden, true);
  view.positionMessageAtTop = () => {};
  view.appendOptimisticUser("Second", [], [{ text: "A long quote", pageNumber: 3 }]);
  assert.equal(nav.hidden, false);
  const body = transcript.children.at(-1).children[0];
  assert.deepEqual(body.children.map(child => child.className), ["vso-message-content", "vso-message-selections"]);
  assert.deepEqual(rail.children.map(tick => tick.getAttribute("aria-label")), ["First", "Second"]);
  const stale = rail.children[0];
  view.renderEmpty("", "");
  assert.equal(nav.hidden, true);
  assert.equal(rail.children.length, 0);
  view.positionMessageAtTop = () => assert.fail("a stale tick must not navigate in a new chat");
  stale.click();
});

test("scrolling updates the active question and jumping by node preserves the draft and transcript", t => {
  const view = conversation(t, [
    { role: "user", text: "Same question" }, { role: "assistant", text: "Answer" },
    { role: "user", text: "Same question" }, { role: "assistant", text: "Other answer" },
    { role: "user", text: "Final question" },
  ]);
  const { transcript, input } = view.elements;
  const [rail] = view.timeline.nav.children;
  const before = transcript.children.slice();
  input.value = "Unsent draft";
  function scroll(y) {
    transcript.scrollTop = y;
    transcript.listeners.get("scroll")();
    return rail.children.map(tick => tick.getAttribute("aria-current") === "location");
  }
  assert.deepEqual(scroll(0), [true, false, false]);
  assert.deepEqual(scroll(125), [true, false, false]);
  assert.deepEqual(scroll(410), [false, true, false]);
  assert.deepEqual(scroll(800), [false, false, true]);
  let target;
  view.positionMessageAtTop = node => { target = node; };
  rail.children[1].click();
  assert.equal(target, before[2]);
  assert.equal(rail.children[1].tabIndex, 0);
  assert.equal(rail.children[2].tabIndex, -1);
  assert.equal(input.value, "Unsent draft");
  assert.deepEqual(transcript.children, before);
  view.timeline.destroy();
  assert.equal(transcript.listeners.has("scroll"), false);
});

test("preview and keyboard navigation support quotes, image-only questions and long chats", t => {
  const view = conversation(t, [
    { role: "user", text: "", selections: [{ text: "Quote\n <example>" }] },
    { role: "assistant", text: "Details" },
    ...Array.from({ length: 60 }, (_, n) => ({ role: "user", text: "Question " + n })),
    { role: "user", text: "", images: [{ url: "unavailable" }] },
  ]);
  const [rail, preview] = view.timeline.nav.children;
  const [quote] = rail.children;
  assert.equal(rail.children.length, 62);
  assert.equal(rail.children.at(-1).getAttribute("data-vso-l10n-id"), "zotero-verso-timeline-image");
  quote.listeners.get("pointerenter")();
  assert.equal(preview.hidden, false);
  assert.equal(preview.children[0].textContent, "1 / 62");
  assert.equal(preview.children[1].textContent, "Quote <example>");
  assert.equal(preview.children[1].childElementCount, 0);
  const key = (key, target) => rail.listeners.get("keydown")({ key, target, preventDefault() {}, stopPropagation() {} });
  key("Escape", quote);
  assert.equal(preview.hidden, true);
  key("End", quote);
  assert.equal(view.doc.activeElement, rail.children.at(-1));
  key("Home", view.doc.activeElement);
  key("ArrowDown", view.doc.activeElement);
  assert.equal(view.doc.activeElement, rail.children[1]);

  // The rail must still follow the transcript after keyboard focus moved to its end.
  key("End", view.doc.activeElement);
  Object.assign(rail, { clientHeight: 200, scrollHeight: 1240, scrollTop: 1040 });
  rail.children.forEach((node, index) => Object.assign(node, { offsetTop: index * 20, offsetHeight: 20 }));
  const { transcript } = view.elements;
  transcript.scrollTop = 0;
  transcript.listeners.get("scroll")();
  assert.ok(rail.scrollTop <= 0);
  assert.equal(quote.getAttribute("aria-current"), "location");
});

test("opening the chat picker loads history on demand", () => {
  const view = mountedView();
  let loads = 0;
  view.renderThreadPicker = () => {};
  view.refreshThreads = async () => { loads++; };
  view.togglePopover("threads");
  assert.equal(loads, 1);
  view.togglePopover("threads");
  assert.equal(loads, 1);
});

test("history changes scope without losing the search or creating a new conversation", () => {
  const view = mountedView();
  const { scopeInputs, paperOnlyFilter, threadSearch, threadList } = view.elements;
  const changes = [];
  view.manager.setPreference = (key, value) => changes.push([key, value]);
  let refreshes = 0;
  view.refreshThreads = () => refreshes++;
  threadSearch.value = "slope";
  assert.equal(scopeInputs[0].name, scopeInputs[1].name);
  for (const value of ["all", "paper"]) {
    threadList.scrollTop = 120;
    const target = scopeInputs.find(input => input.value === value);
    paperOnlyFilter.listeners.get("change")({ target });
    assert.equal(threadList.scrollTop, 0);
    assert.equal(threadSearch.value, "slope");
  }
  assert.equal(refreshes, 2);
  assert.deepEqual(changes, [["paperOnlyChats", false], ["paperOnlyChats", true]]);
});

test("the options menu skips disabled actions and Back restores the previous row", () => {
  const view = mountedView();
  const e = view.elements;
  e.contextAddButton.click();
  e.generateImageOption.disabled = true;
  function key(value) {
    view.handlers.dismissKeydown({ key: value, target: view.doc.activeElement,
      preventDefault() {}, stopPropagation() {} });
  }
  key("ArrowDown");
  assert.equal(view.doc.activeElement, e.modelTrigger);
  key("End");
  assert.equal(view.doc.activeElement, e.permissionsButton);
  key("ArrowRight");
  assert.equal(e.permissionsCard.hidden, false);
  e.permissionsCard.children[0].click();
  assert.equal(view.doc.activeElement, e.permissionsButton);
  assert.equal(e.contextPopover.hidden, false);
  key("ArrowDown");
  assert.equal(view.doc.activeElement, e.imageOption);
});

test("the send icon and its accessible label follow preparing, stopping and idle states", () => {
  const view = mountedView();
  const { sendButton, input } = view.elements;
  view.models = [];
  view.images = [];
  const update = () => SidebarView.prototype.updateComposerState.call(view);
  input.value = "Why?";
  update();
  assert.equal(sendButton.disabled, false);
  assert.equal(sendButton.dataset.icon, "send");
  view.manager.preparationFor = () => true;
  update();
  assert.equal(sendButton.disabled, true);
  assert.equal(sendButton.dataset.icon, "pending");
  view.manager.preparationFor = () => false;
  view.running = true;
  update();
  assert.equal(sendButton.getAttribute("aria-label"), "Stop generating");
  assert.equal(sendButton.dataset.icon, "stop");
  view.running = false;
  input.value = "";
  update();
  assert.equal(sendButton.getAttribute("aria-label"), "Send");
  assert.equal(sendButton.dataset.icon, "send");
  assert.equal(sendButton.disabled, true);
});

test("the compact composer opens both settings panels from the plus button", () => {
  const view = mountedView();
  view.renderModelControls = () => {};
  const { composer, contextAddButton, contextPopover, modelTrigger, permissionsButton,
    modelPopover, permissionsCard, accessNotice, input, sendButton } = view.elements;
  assert.ok(composer.contains(input) && composer.contains(sendButton));
  assert.ok(accessNotice.hidden);
  for (const [action, panel] of [[modelTrigger, modelPopover], [permissionsButton, permissionsCard]]) {
    assert.equal(composer.contains(action), false);
    contextAddButton.click();
    assert.ok(!contextPopover.hidden && contextPopover.contains(action));
    action.click();
    assert.ok(contextPopover.hidden && !panel.hidden);
    assert.equal(panel.style.bottom, contextPopover.style.bottom);
    view.closePopovers("", { restoreFocus: true });
    assert.equal(view.doc.activeElement, contextAddButton);
  }
});

test("the native section summary follows the active chat and clears for a new chat", async () => {
  const view = mountedView();
  view.item = { id: 1 };
  view.threads = [{ id: "first", name: "Sample discussion" }];
  view.threadID = "first";
  view.sectionSummaryRevision = 0;
  view.setSectionSummary = value => { view.summary = value; };
  view.renderThreadPicker = () => {};
  view.updateThreadHeader();
  assert.equal(view.summary, "Sample discussion");
  view.threads[0].name = "Updated discussion";
  view.updateThreadHeader();
  assert.equal(view.summary, "Updated discussion");
  view.threadID = "";
  view.thread = null;
  view.updateThreadHeader();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.summary, "New chat");
  view.item = null;
  view.updateThreadHeader();
  assert.equal(view.summary, "");
});

test("the title menu avoids echoing the question but keeps deliberate titles", () => {
  const view = mountedView();
  view.context = { title: "Paper" };
  view.threads = [];
  view.thread = { id: "sample", preview: "Why is the slope positive?" };
  view.updateThreadHeader();
  assert.equal(view.elements.threadTitle.textContent, "Chats");
  view.thread.name = "Paper · Why is the slope positive?";
  view.updateThreadHeader();
  assert.equal(view.elements.threadTitle.textContent, "Chats");
  view.thread.name = "Interaction effects";
  view.updateThreadHeader();
  assert.equal(view.elements.threadTitle.textContent, "Interaction effects");
});

test("a pending new-chat translation cannot overwrite a selected chat's native title", async () => {
  const view = mountedView();
  let translate;
  view.doc.l10n = { formatValue: () => new Promise(resolve => { translate = resolve; }) };
  view.item = { id: 1 };
  view.threads = [];
  view.sectionSummaryRevision = 0;
  view.setSectionSummary = value => { view.summary = value; };
  view.renderThreadPicker = () => {};
  view.updateThreadHeader();
  view.threadID = "second";
  view.thread = { id: "second", name: "Another discussion" };
  view.updateThreadHeader();
  translate("New chat");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.summary, "Another discussion");
});

test("permission controls do not dismiss their panel on Zotero's retargeted click", () => {
  const view = mountedView();
  view.togglePopover("permissions");
  const select = view.elements.permissionInputs.approvalPolicy;
  view.doc.dispatch("pointerdown", select);
  view.doc.dispatch("mousedown", select);
  const chromeWindow = {};
  view.doc.dispatch("mouseup", { localName: "menuitem" });
  view.doc.dispatch("click", chromeWindow, [chromeWindow, view.doc]);
  assert.equal(view.elements.permissionsCard.hidden, false);
});

test("permission choices support keyboard navigation and Escape closes only the option list", () => {
  const view = mountedView();
  const preferences = new Map();
  Object.assign(view.manager, {
    getPreference: key => preferences.get(key),
    setPreference: (key, value) => preferences.set(key, value),
    views: new Map([[1, view]]),
  });
  view.togglePopover("permissions");
  const choice = view.elements.choices.approvalsReviewer;
  const key = value => choice.field.listeners.get("keydown")({
    key: value, currentTarget: choice.field, target: view.doc.activeElement,
    preventDefault() {}, stopPropagation() {},
  });
  choice.button.focus();
  key("ArrowDown");
  assert.equal(view.doc.activeElement.dataset.value, "user");
  key("Enter");
  assert.equal(preferences.get("approvalsReviewer"), "user");
  choice.button.click();
  key("Escape");
  assert.equal(choice.options.hidden, true);
  assert.equal(view.elements.permissionsCard.hidden, false);
  assert.equal(view.doc.activeElement, choice.button);
});

test("permission choices update other sidebars during a reply without changing the active turn", () => {
  const view = mountedView();
  const other = mountedView();
  const preferences = new Map();
  const manager = {
    getPreference: key => preferences.get(key),
    setPreference: (key, value) => preferences.set(key, value),
    views: new Map([[1, view], [2, other]]),
  };
  view.manager = other.manager = manager;
  view.running = true;
  view.turnID = "active-turn";
  view.togglePopover("permissions");
  view.elements.permissionInputs.sandbox.click();
  view.elements.choices.sandbox.options.children.find(option => option.dataset.value === "workspace-write").click();
  assert.equal(other.elements.permissionInputs.sandbox.value, "workspace-write");
  assert.equal(other.elements.permissionsButton.dataset.access, "workspace-write");
  assert.equal(other.elements.accessNotice.hidden, false);
  assert.equal(other.elements.accessNotice.textContent, "Write access");
  assert.equal(view.running, true);
  assert.equal(view.turnID, "active-turn");
});

test("pressing outside dismisses the panel while pressing its controls keeps it open", () => {
  const view = mountedView();
  view.togglePopover("permissions");
  view.doc.dispatch("pointerdown", view.elements.permissionInputs.sandbox);
  assert.equal(view.elements.permissionsCard.hidden, false);
  view.doc.dispatch("pointerdown", view.body);
  assert.equal(view.elements.permissionsCard.hidden, true);
});

test("Escape returns focus to the visible plus button from all composer panels", () => {
  const view = mountedView();
  view.renderModelControls = () => {};
  for (const [name, control, trigger] of [
    ["permissions", view.elements.permissionInputs.approvalPolicy, view.elements.permissionsButton],
    ["model", view.elements.modelChoice, view.elements.modelTrigger],
    ["context", view.elements.imageOption, view.elements.contextAddButton],
  ]) {
    view.togglePopover(name);
    control.focus();
    const event = { key: "Escape", prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    view.handlers.dismissKeydown(event);
    assert.equal(event.prevented, true);
    assert.ok(view.doc.activeElement === view.elements.contextAddButton, `${name} returns focus to the plus button`);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
  }
});

test("closing popovers after an outside press preserves the user's new focus", () => {
  const view = mountedView();
  view.togglePopover("permissions");
  view.elements.input.focus();
  view.doc.dispatch("pointerdown", view.elements.input);
  view.closePopovers();
  assert.equal(view.doc.activeElement, view.elements.input);
});

test("Escape closes a chat's context menu before its picker and restores the row", () => {
  const view = mountedView();
  const row = view.doc.createElement("button");
  view.elements.threadList.append(row);
  view.elements.threadPopover.hidden = false;
  view.openThreadContextMenu("sample-chat", 100, 100, row);
  view.handlers.dismissKeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(view.elements.threadContextMenu.hidden, true);
  assert.equal(view.elements.threadPopover.hidden, false);
  assert.ok(view.doc.activeElement === row);
  view.handlers.dismissKeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(view.elements.threadPopover.hidden, true);
  assert.ok(view.doc.activeElement === view.elements.threadButton);
});

test("permission names include their field and the current selected value", () => {
  const view = mountedView();
  const preferences = new Map();
  view.manager.getPreference = key => preferences.get(key);
  view.manager.setPreference = (key, value) => preferences.set(key, value);
  view.manager.views = new Map([[1, view]]);
  view.togglePopover("permissions");
  const choice = view.elements.choices.sandbox;
  const fieldLabel = choice.field.children[0];
  assert.deepEqual(choice.button.getAttribute("aria-labelledby").split(" "), [fieldLabel.id, choice.text.id]);
  assert.ok(choice.text.id);
  assert.equal(choice.text.textContent, "Read only");
  choice.button.click();
  choice.options.children.find(option => option.dataset.value === "workspace-write").click();
  assert.equal(choice.text.textContent, "Write in the working folder");
});

test("the model trigger describes its current model, effort and visible speed", () => {
  const view = mountedView();
  view.models = [{ model: "sample-model", displayName: "Sample model", supportedReasoningEfforts: ["low"], serviceTiers: [{ id: "priority" }] }];
  view.applyModelSelection("sample-model", "low", "priority");
  const { modelTrigger, modelTriggerName, modelTriggerEffort, modelTriggerSpeed } = view.elements;
  assert.equal(modelTrigger.getAttribute("aria-describedby"), [modelTriggerName.id, modelTriggerEffort.id, modelTriggerSpeed.id].join(" "));
  assert.ok(modelTriggerName.id);
  view.applyModelSelection("sample-model", "low", "default");
  assert.equal(modelTrigger.getAttribute("aria-describedby"), [modelTriggerName.id, modelTriggerEffort.id].join(" "));
});

test("AX presentation follows the host state and stops observing when destroyed", t => {
  const original = global.Services;
  t.after(() => { global.Services = original; });
  const observers = new Set();
  global.Services = {
    appinfo: { accessibilityEnabled: false },
    obs: {
      addObserver(observer, topic) { assert.equal(topic, "a11y-init-or-shutdown"); observers.add(observer); },
      removeObserver(observer, topic) { assert.equal(topic, "a11y-init-or-shutdown"); observers.delete(observer); },
    },
  };
  const view = mountedView();
  assert.equal(view.elements.root.classList.contains("vso-ax"), false);
  assert.equal(observers.size, 1);
  for (const observer of observers) observer.observe(null, "a11y-init-or-shutdown", "1");
  assert.equal(view.elements.root.classList.contains("vso-ax"), true);
  for (const observer of observers) observer.observe(null, "a11y-init-or-shutdown", "0");
  assert.equal(view.elements.root.classList.contains("vso-ax"), false);
  view.pendingRequests = new Map();
  view.hidePendingResponse = () => {};
  view.destroy();
  assert.equal(observers.size, 0);
});

test("a retargeted pointer inside the composed path does not dismiss the model panel", () => {
  const view = mountedView();
  view.renderModelControls = () => {};
  view.togglePopover("model");
  const host = {};
  view.doc.dispatch("pointerdown", host, [view.elements.modelChoice, view.elements.modelPopover, host]);
  assert.equal(view.elements.modelPopover.hidden, false);
});

test("destroying a sidebar removes its outside-pointer listener", () => {
  const view = mountedView();
  view.pendingRequests = new Map();
  view.hidePendingResponse = () => {};
  view.togglePopover("permissions");
  view.destroy();
  view.doc.dispatch("pointerdown", view.body);
  assert.equal(view.elements.permissionsCard.hidden, false);
});

test("composer menu model, reasoning and speed choices leave defaults intact and new chats use defaults", () => {
  const view = mountedView();
  const defaults = { model: "first", reasoningEffort: "high", serviceTier: "default" };
  const preferences = new Map(Object.entries(defaults));
  view.manager.getPreference = key => preferences.get(key);
  view.manager.setPreference = (key, value) => preferences.set(key, value);
  view.models = [
    { model: "first", displayName: "First", supportedReasoningEfforts: ["low", "high"], defaultReasoningEffort: "high", serviceTiers: [] },
    { model: "second", displayName: "Second", supportedReasoningEfforts: ["low", "high"], defaultReasoningEffort: "high", serviceTiers: [{ id: "priority", name: "Fast", description: "Faster responses" }] },
  ];
  view.threadID = "sample-current-chat";
  view.thread = { model: "first", reasoningEffort: "high" };
  view.applyModelSelection("first", "high");
  view.togglePopover("model");
  const modelOption = view.elements.modelOptions.children[1];
  view.doc.dispatch("pointerdown", modelOption);
  modelOption.click();
  assert.equal(view.elements.modelChoiceText.textContent, "Second");
  assert.equal(view.elements.modelTriggerName.textContent, "Second");
  assert.equal(preferences.get("model"), "first");
  const effortOption = view.elements.effortOptions.children[0];
  view.doc.dispatch("pointerdown", effortOption);
  effortOption.click();
  assert.equal(view.elements.effortChoiceText.textContent, "Low");
  assert.equal(view.elements.modelTriggerEffort.textContent, "Low");
  assert.equal(preferences.get("reasoningEffort"), "high");
  const fastOption = view.elements.speedOptions.children[1];
  assert.equal(fastOption.dataset.value, "priority");
  fastOption.click();
  assert.equal(preferences.get("serviceTier"), "default");
  assert.equal(view.selectedServiceTier, "priority");
  assert.equal(view.elements.modelTriggerSpeed.hidden, false);
  view.setModels([...view.models]);
  assert.equal(view.selectedModel, "second");
  assert.equal(view.selectedEffort, "low");
  assert.equal(view.selectedServiceTier, "priority", "catalog refresh keeps the current chat's speed");
  view.elements.modelOptions.children[0].click();
  assert.equal(view.selectedServiceTier, "default");
  assert.equal(view.elements.speedOptions.children.length, 1);
  assert.equal(view.elements.modelTriggerSpeed.hidden, true);
  assert.equal(view.elements.modelPopover.hidden, false);
  view.elements.modelOptions.children[1].click();
  view.elements.speedOptions.children[1].click();
  assert.equal(view.selectedModel, "second");
  assert.equal(view.selectedServiceTier, "priority");
  view.manager.clearPaperThread = () => {};
  for (const method of ["hidePendingResponse", "clearResponseScrollSpace", "cancelEdit", "renderEmpty", "updateThreadHeader"]) {
    view[method] = () => {};
  }
  view.newTask();
  assert.equal(view.selectedModel, defaults.model);
  assert.equal(view.selectedEffort, defaults.reasoningEffort);
  assert.equal(view.selectedServiceTier, defaults.serviceTier);
  for (const [key, value] of Object.entries(defaults)) assert.equal(preferences.get(key), value);
});

test("permission fields use the model choice control and persist mouse selections without dismissing the panel", () => {
  const view = mountedView();
  const preferences = new Map();
  Object.assign(view.manager, {
    getPreference: key => preferences.get(key),
    setPreference: (key, value) => preferences.set(key, value),
    views: new Map([[1, view]]),
  });
  view.togglePopover("permissions");
  for (const [key, value] of [["approvalPolicy", "never"], ["approvalsReviewer", "auto_review"], ["sandbox", "workspace-write"]]) {
    const button = view.elements.permissionInputs[key];
    assert.equal(button.localName, "button");
    view.doc.dispatch("pointerdown", button);
    button.click();
    const choice = view.elements.choices[key];
    assert.equal(choice.options.hidden, false);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    const option = choice.options.children.find(child => child.dataset.value === value);
    view.doc.dispatch("pointerdown", option);
    option.click();
    assert.equal(preferences.get(key), value);
    assert.equal(button.value, value);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(choice.options.hidden, true);
    assert.equal(view.elements.permissionsCard.hidden, false);
  }
  view.togglePopover("permissions");
  view.togglePopover("permissions");
  assert.equal(view.elements.permissionInputs.sandbox.value, "workspace-write");
});

test("only one permission list opens at a time and full access keeps network access enabled", () => {
  const view = mountedView();
  const preferences = new Map();
  Object.assign(view.manager, {
    getPreference: key => preferences.get(key),
    setPreference: (key, value) => preferences.set(key, value),
    views: new Map([[1, view]]),
  });
  view.togglePopover("permissions");
  view.elements.permissionInputs.approvalPolicy.click();
  view.elements.permissionInputs.sandbox.click();
  assert.equal(view.elements.choices.approvalPolicy.options.hidden, true);
  const full = view.elements.choices.sandbox.options.children.find(option => option.dataset.value === "danger-full-access");
  full.click();
  assert.equal(view.elements.accessNotice.hidden, false);
  assert.equal(view.elements.accessNotice.textContent, "Full access");
  assert.equal(view.elements.permissionInputs.networkAccess.checked, true);
  assert.equal(view.elements.permissionInputs.networkAccess.disabled, true);
  assert.equal(preferences.get("networkAccess"), true);
});


test("waiting feedback shows only status without elapsed time across phases", t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
  const view = mountedView();
  view.showPendingResponse();
  t.after(() => view.hidePendingResponse());
  const label = () => view.pendingResponseNode.children.find(child => child.className === "vso-pending-response-label");
  const elapsed = () => view.pendingResponseNode.children.find(child => child.className === "vso-pending-response-elapsed");
  const hint = () => view.pendingResponseNode.children.find(child => child.className === "vso-pending-response-hint");
  assert.equal(label().textContent, "Working…");
  assert.equal(elapsed(), undefined);
  assert.equal(hint(), undefined);
  assert.equal(view.pendingResponseNode.parentNode, view.elements.waitingArea);
  assert.equal(view.elements.waitingArea.hidden, false);
  t.mock.timers.tick(20000);
  assert.equal(elapsed(), undefined);
  t.mock.timers.tick(1000);
  assert.equal(elapsed(), undefined);
  assert.equal(hint(), undefined);
  view.showPendingResponse("interactive");
  assert.equal(label().textContent, "Generating interactive view…");
  assert.equal(elapsed(), undefined);
  const pending = view.pendingResponseNode;
  view.hidePendingResponse();
  t.mock.timers.tick(5000);
  assert.equal(pending.children.length, 1);
  assert.equal(view.elements.transcript.children.includes(pending), false);
  assert.equal(view.elements.waitingArea.hidden, true);
  view.showPendingResponse();
  assert.equal(elapsed(), undefined);
});

test("settings select only catalog models and keep the choice inside the plugin", async () => {
  const preferences = new Map();
  const models = [
    { model: "sample-default", displayName: "Sample default", isDefault: true, supportedReasoningEfforts: [] },
    { model: "sample-alternative", displayName: "Sample alternative", supportedReasoningEfforts: [] },
  ];
  const manager = new global.VersoModules.Sidebar.SidebarManager({
    client: { listModels: async () => models },
    getPreference: key => preferences.get(key),
    setPreference: (key, value) => preferences.set(key, value),
  });
  const view = mountedView();
  view.manager = manager;
  manager.views.set(1, view);
  await manager.refreshModelCatalog();
  const root = view.doc.createElement();
  global.VersoModules.Preferences.mountModels(root, manager.modelSettings());
  const select = root.children.find(node => node.className === "vso-default-model-select");
  assert.deepEqual(select.children.map(option => option.value), ["", "sample-default", "sample-alternative"]);
  select.value = "sample-alternative";
  select.listeners.get("change")();
  assert.deepEqual([...preferences], [["model", "sample-alternative"]]);
  assert.equal(view.selectedModel, "sample-alternative");
  view.threadID = "sample-existing-chat";
  select.value = "";
  select.listeners.get("change")();
  assert.equal(preferences.get("model"), "");
  assert.equal(view.selectedModel, "sample-alternative", "changing the default leaves existing chats alone");
  view.threadID = "";
  select.listeners.get("change")();
  assert.equal(view.selectedModel, "sample-default");
  manager.modelSettings().save("sample-not-listed");
  assert.equal(preferences.get("model"), "");
});

test("model refresh falls back when a saved model disappears and preserves the catalog on failure", async () => {
  const models = [
    { model: "sample-other", supportedReasoningEfforts: [] },
    { model: "sample-default", isDefault: true, supportedReasoningEfforts: [] },
  ];
  const preferences = new Map([["model", "sample-removed"]]);
  let requests = 0, resolve;
  const client = { listModels: () => { requests++; return new Promise(done => { resolve = done; }); } };
  const manager = new global.VersoModules.Sidebar.SidebarManager({
    client, getPreference: key => preferences.get(key), setPreference: (key, value) => preferences.set(key, value),
  });
  const view = mountedView();
  view.manager = manager;
  view.selectedModel = "sample-removed";
  manager.views.set(1, view);
  const root = view.doc.createElement();
  global.VersoModules.Preferences.mountModels(root, manager.modelSettings());
  const select = root.children.find(node => node.className === "vso-default-model-select");
  const button = root.children.find(node => node.className === "vso-settings-actions").children[0];
  const status = root.children.find(node => node.className === "vso-model-settings-status");
  const pending = button.listeners.get("click")();
  const second = manager.refreshModelCatalog();
  assert.equal(button.disabled, true);
  assert.equal(select.disabled, true);
  assert.equal(requests, 1);
  resolve(models);
  await Promise.all([pending, second]);
  assert.equal(view.selectedModel, "sample-default");
  assert.equal(preferences.get("model"), "");
  assert.equal(select.value, "");
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /refreshed \(2\)/);
  preferences.set("model", "sample-other");
  client.listModels = async () => { throw new Error("Sample catalog unavailable"); };
  const options = select.children;
  await button.listeners.get("click")();
  assert.equal(select.children, options);
  assert.equal(manager.modelCatalog, models);
  assert.equal(preferences.get("model"), "sample-other");
  assert.match(status.textContent, /Sample catalog unavailable/);
  assert.equal(button.disabled, false);
});

test("default reasoning and Fast save immediately for new chats and follow model capabilities", async () => {
  const preferences = new Map();
  const models = [
    { model: "sample-default", isDefault: true, supportedReasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high", serviceTiers: [{ id: "priority" }] },
    { model: "sample-basic", supportedReasoningEfforts: ["low"], defaultReasoningEffort: "low", serviceTiers: [] },
  ];
  const manager = new global.VersoModules.Sidebar.SidebarManager({
    client: { listModels: async () => models },
    getPreference: key => preferences.get(key), setPreference: (key, value) => preferences.set(key, value),
  });
  const view = mountedView();
  view.manager = manager;
  manager.views.set(1, view);
  await manager.refreshModelCatalog();
  const root = view.doc.createElement();
  const settings = global.VersoModules.Preferences.mountModels(root, manager.modelSettings());
  const select = root.children.find(node => node.className === "vso-default-model-select");
  const effort = root.children.find(node => node.className === "vso-default-reasoning-select");
  const fast = root.children.find(node => node.className === "vso-default-fast-label").children[0];
  assert.deepEqual(effort.children.map(option => option.value), ["", "low", "high"]);
  assert.equal(effort.value, "");
  assert.equal(fast.disabled, false);
  effort.value = "low";
  effort.listeners.get("change")();
  fast.checked = true;
  fast.listeners.get("change")();
  assert.equal(preferences.get("reasoningEffort"), "low");
  assert.equal(preferences.get("serviceTier"), "priority");
  assert.equal(view.selectedEffort, "low");
  assert.equal(view.selectedServiceTier, "priority");
  view.threadID = "sample-existing-chat";
  effort.value = "high";
  effort.listeners.get("change")();
  fast.checked = false;
  fast.listeners.get("change")();
  assert.equal(view.selectedEffort, "low");
  assert.equal(view.selectedServiceTier, "priority");
  assert.equal(preferences.get("serviceTier"), "default");
  view.threadID = "";
  select.value = "sample-basic";
  select.listeners.get("change")();
  assert.deepEqual(effort.children.map(option => option.value), ["", "low"]);
  assert.equal(effort.value, "");
  assert.equal(view.selectedEffort, "low");
  assert.equal(view.selectedServiceTier, "default");
  assert.equal(fast.checked, false);
  assert.equal(fast.disabled, true);
  manager.modelSettings().save("priority", "serviceTier");
  manager.modelSettings().save("ultra", "reasoningEffort");
  assert.equal(preferences.get("serviceTier"), "default");
  assert.equal(preferences.get("reasoningEffort"), "high");
  effort.value = "";
  effort.listeners.get("change")();
  assert.equal(preferences.get("reasoningEffort"), "");
  assert.equal(view.selectedEffort, "low");
  settings.update([]);
  assert.equal(effort.disabled, true);
  assert.equal(fast.disabled, true);
});

test("collapsed work history renders its body once on first expansion", () => {
  const view = mountedView();
  const details = view.appendProcessGroup([{ role: "activity", text: "Example", item: { type: "sample" } }]);
  assert.equal(details.children.length, 1);
  details.open = true;
  details.listeners.get("toggle")();
  assert.equal(details.children.length, 2);
  const body = details.children[1];
  assert.equal(body.children.length, 1);
  details.open = false;
  details.listeners.get("toggle")();
  details.open = true;
  details.listeners.get("toggle")();
  assert.equal(details.children.length, 2);
  assert.equal(details.children[1], body);
});

test("native links keep only supported private conversation paths and never accept prompts", () => {
  const { conversation, desktopURL } = global.VersoModules.NativeChat;
  const id = "019b4ba5-30e9-7641-b39a-44448978932a";
  const url = "https://chatgpt.com/c/" + id;
  const desktop = "codex://threads/" + id;
  assert.equal(conversation(url + "?foo=1#anything"), url);
  assert.equal(conversation("https://chatgpt.com/g/g-p-example/c/" + id + "/"), "https://chatgpt.com/g/g-p-example/c/" + id);
  assert.equal(conversation(desktop), desktop);
  for (const bad of [null, "javascript:prompt(1)", "https://chatgpt.com/share/" + id,
      "https://chatgpt.com@host.example/c/" + id, "https://chatgpt.com.evil.example/c/" + id,
      "http://chatgpt.com/c/" + id, url + "/more", "codex://threads/new?prompt=hello",
      desktop + "?prompt=unexpected", "codex://settings", url.replace("/c/", "/auth/")]) {
    assert.equal(conversation(bad), "");
  }
  assert.equal(desktopURL(id, ""), desktop);
  assert.equal(desktopURL("new?prompt=hello"), "codex://threads/new");
  assert.equal(desktopURL(id, "/private/other-storage"), "codex://threads/new");
});

test("native pane preserves drafts, pins only by request, detaches on item change and hands off a local ID", t => {
  const old = { Services: global.Services, Ci: global.Ci, ChromeUtils: global.ChromeUtils, Zotero: global.Zotero };
  t.after(() => Object.assign(global, old));
  const urls = [];
  global.Zotero = { launchURL: url => urls.push(url) };
  global.Services = { io: { newURI: url => url }, scriptSecurityManager: { createNullPrincipal: () => "null-principal" } };
  global.Ci = { nsIWebProgress: { NOTIFY_LOCATION: 16 } };
  global.ChromeUtils = { generateQI: () => () => {} };
  const view = mountedView();
  const { input, root } = view.elements;
  const find = (parent, className) => parent.children.find(n => n.className === className);
  const trigger = find(root, "vso-topbar").children.find(b => b.classList.contains("vso-native-trigger"));
  const pane = find(root, "vso-web-pane");
  const menu = find(root, "vso-popover vso-native-menu");
  const [resume, web, desktop] = find(menu, "vso-native-actions").children;
  const [back, , pin, , external] = find(pane, "vso-web-bar").children;
  const prefs = {};
  view.manager.getPreference = k => prefs[k];
  view.manager.setPreference = (k,v) => { prefs[k] = v; };
  view.context = { libraryID: 1, itemKey: "paper" };
  view.threadID = "019b4ba5-30e9-7641-b39a-44448978932a";
  let listener, browser;
  view.doc.createXULElement = tag => {
    assert.equal(tag, "browser");
    browser = view.doc.createElement(tag);
    browser.webProgress = {
      addProgressListener: l => { listener = l; },
      removeProgressListener: l => { assert.equal(listener, l); listener = null; },
    };
    browser.loadURI = (url, options) => {
      assert.equal(url, "https://chatgpt.com/");
      assert.equal(options.triggeringPrincipal, "null-principal");
    };
    return browser;
  };
  input.value = "keep this draft";
  trigger.click();
  desktop.click();
  assert.deepEqual(urls, ["codex://threads/" + view.threadID]);
  trigger.click();
  web.click();
  assert.equal(browser.getAttribute("remote"), "true");
  assert.equal(browser.getAttribute("type"), "content");
  const url = "https://chatgpt.com/c/" + view.threadID;
  const uri = { spec: url + "?unwanted=true", scheme: "https", port: -1, host: "chatgpt.com" };
  browser.currentURI = uri;
  listener.onLocationChange({ isTopLevel: true }, null, uri);
  assert.equal(prefs.nativeChats, undefined);
  pin.click();
  assert.deepEqual(JSON.parse(prefs.nativeChats), { "1:paper": url });
  external.click();
  assert.equal(urls.at(-1), url);
  back.click();
  assert.equal(input.value, "keep this draft");
  assert.equal(pane.hidden, true);
  trigger.click();
  assert.equal(resume.hidden, false);
  view.nativeChat.reset();
  assert.equal(listener, null);
  assert.equal(pane.children.includes(browser), false);
  view.context = { libraryID: 2, itemKey: "paper" };
  trigger.click();
  assert.equal(resume.hidden, true);
  assert.equal(input.value, "keep this draft");
});

test("new paper chats show one line of guidance without suggested prompts", () => {
  const view = mountedView();
  view.renderEmpty("", "");
  const [empty] = view.elements.transcript.children;
  assert.deepEqual(empty.children.map(node => node.localName), ["p"]);
  assert.match(empty.children[0].textContent, /Select a passage/);
  assert.equal(view.elements.input.value, "");
  view.branch = { selection: { text: "Paper passage" } };
  view.renderEmpty("", "");
  const [passage] = view.elements.transcript.children;
  assert.equal(passage.children.length, 1);
  assert.equal(passage.children[0].children[0].textContent, "Paper passage");
});
