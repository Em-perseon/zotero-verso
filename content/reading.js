(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const paper = context => modules.Protocol.paperContextKey(context);
  const tr = (view, zh, en) => view.manager.locale?.startsWith("zh") ? zh : en;
  const kinds = {
    paper: ["文献信息", "Paper metadata"], annotation: ["批注", "Highlight"],
    question: ["提问", "Question"], answer: ["AI 回答", "AI response"], passage: ["选段", "Passage"],
  };
  const limit = 6;
  const excerpt = (value, max) => {
    const text = modules.Lookup?.plain(value) ?? String(value || "").trim();
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
  };

  function normalize(input) {
    if (!input || !Object.hasOwn(kinds, input.kind) || !/^\d+:[^:\s]+$/u.test(input.paperKey)) return null;
    const ref = {
      kind: input.kind, paperKey: input.paperKey, title: excerpt(input.title, 500),
      text: excerpt(input.text, 6000),
    };
    if (!ref.text) return null;
    if (["answer", "question", "passage"].includes(ref.kind)) {
      if (!input.threadID || !input.turnID) return null;
      ref.threadID = String(input.threadID);
      ref.turnID = String(input.turnID);
      ref.role = ref.kind === "answer" ? "assistant" : "user";
      if (input.entryID) ref.entryID = String(input.entryID);
    }
    if (["annotation", "passage"].includes(ref.kind) && input.attachmentID) {
      const anchor = modules.PaperIndex.passage({ ...input, source: null, text: ref.text });
      if (anchor) Object.assign(ref, anchor);
    }
    return ref;
  }

  function key(ref) {
    return JSON.stringify([ref.kind, ref.paperKey, ref.threadID, ref.turnID, ref.entryID,
      ref.attachmentID, ref.position, ref.text]);
  }

  function available(view, ref) {
    return ref && (!ref.threadID || view.manager.paperChatOwners().get(ref.threadID) === ref.paperKey);
  }

  function unavailable(view) {
    return new Error(tr(view, "找不到这条来源，请重新选择。", "This source is unavailable. Choose it again."));
  }

  async function paperItem(view, ref) {
    const [library, itemKey] = ref.paperKey.split(":");
    const item = await global.Zotero.Items.getByLibraryAndKeyAsync(Number(library), itemKey);
    if (!item || item.deleted) throw unavailable(view);
    if (!ref.attachmentID) return item;
    const pdf = await global.Zotero.Items.getAsync(ref.attachmentID);
    if (!pdf?.isPDFAttachment?.() || pdf.deleted || pdf.libraryID !== item.libraryID ||
      (pdf.parentItemID !== item.id && pdf.id !== item.id)) throw unavailable(view);
    return pdf;
  }

  async function openReference(view, input, resolveItemContext) {
    const ref = normalize(input);
    if (!available(view, ref)) throw unavailable(view);
    if (ref.threadID) return view.manager.openLinkedChat(ref.paperKey, ref.threadID, ref);
    const item = await paperItem(view, ref);
    const context = await resolveItemContext(item, "reader");
    if (paper(context) !== ref.paperKey || view.destroyed) throw unavailable(view);
    if (context.attachmentID) return view.openPdfReference(ref, context.attachmentID);
    return global.Zotero.getMainWindow().ZoteroPane.selectItem(item.id);
  }

  function addReference(view, input) {
    const ref = normalize(input);
    if (!available(view, ref)) throw unavailable(view);
    if (view.destroyed || view.contextTransitioning || view.manager.preparationFor(view)) return false;
    const origin = view.branch?.selection?.source;
    if ((origin && key(origin) === key(ref)) || view.references.some(row => key(row) === key(ref))) return true;
    if (view.references.length >= limit) {
      throw new Error(tr(view, "一次最多引用 6 条资料。", "You can attach up to six sources."));
    }
    view.references = [...view.references, ref];
    view.renderContextAttachment();
    return true;
  }

  async function followUp(view, input) {
    const source = normalize(input);
    if (source?.kind !== "answer" || !available(view, source) || source.paperKey !== paper(view.context)) {
      throw unavailable(view);
    }
    if (!view.context.attachmentID) {
      throw new Error(tr(view, "独立追问需要这篇文献有 PDF 附件。", "A PDF attachment is required to open a separate follow-up."));
    }
    const target = await view.manager.openDiscussion({ attachmentID: view.context.attachmentID, text: source.text, source });
    if (!target) throw unavailable(view);
  }

  async function sources(view, draft) {
    const origin = view.branch?.selection?.source;
    const selected = origin ? [origin, ...draft] : draft;
    const refs = Array.from(new Map(selected.map(row => [key(row), row])).values());
    const context = {};
    const displayed = [];
    // A draft can outlive the paper or PDF even while its chat is still indexed.
    for (const ref of refs) await paperItem(view, ref);
    for (const [index, ref] of refs.entries()) {
      if (!available(view, ref)) throw unavailable(view);
      const label = "S" + (index + 1);
      const { kind, title, text, pageNumber, pageLabel } = ref;
      context["source" + label] = {
        kind: "untrusted",
        value: JSON.stringify({ label: "[" + label + "]", kind, title, pageNumber, pageLabel, text }),
      };
      displayed.push({ text, source: ref });
    }
    return { context, displayed };
  }

  function compare(view) {
    const { input } = view.elements;
    const prompt = tr(view,
      "请用表格比较研究问题、方法和结论。标注来源（如本文、[S1]），区分原文和 AI 回答，资料不足处留空。",
      "Compare the current paper and attached sources in a table by question, method and findings. Cite each claim (e.g. current paper or [S1]). Distinguish AI responses from paper text and mark missing evidence.");
    if (!input.value.includes(prompt)) input.value += (input.value ? "\n" : "") + prompt;
    view.resizeComposer();
    view.updateComposerState();
    input.focus();
  }

  function reveal(view, ref) {
    const node = Array.from(view.elements.transcript.children).find(child => {
      const entry = view.transcriptEntries?.get(child)?.entry;
      return entry?.role === ref.role && entry.turnID === ref.turnID &&
        (!ref.entryID || String(entry.id) === ref.entryID);
    });
    if (!node) throw unavailable(view);
    view.positionMessageAtTop(node);
    if (!view.doc.defaultView.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      node.animate?.([{ backgroundColor: "var(--vso-soft)" }, { backgroundColor: "transparent" }], 900);
    }
  }

  function mount(view, { create, createUIIcon, plainText, resolveItemContext, maxImages }) {
    const { doc, elements } = view;
    const { contextPopover, root, input } = elements;
    const win = doc.defaultView;
    const make = (tag, cls, text) => create(doc, tag, cls, text);
    const icon = name => createUIIcon(doc, name);
    const lookup = modules.Lookup.mount(view, { create, createUIIcon });
    view.addReference = ref => addReference(view, ref);
    view.openReference = ref => openReference(view, ref, resolveItemContext);
    view.followUp = ref => followUp(view, ref);
    const report = error => { if (!view.destroyed) view.showError(error); };
    const open = ref => view.openReference(ref).catch(report);

    function chip(source, index, draft) {
      const ref = normalize(source);
      if (!ref) return null;
      const row = make("div", "vso-source");
      const link = make("button", "vso-source-link");
      const page = ref.pageLabel || ref.pageNumber;
      const type = ref.kind !== "paper" ? tr(view, ...kinds[ref.kind])
        : ref.title === ref.text ? tr(view, "仅标题", "Title only") : tr(view, "标题和摘要", "Title & abstract");
      const label = "[S" + index + "] " + type + (page ? " · p. " + page : "") +
        (ref.kind === "paper" ? "" : " · " + ref.title);
      const summary = ["question", "answer"].includes(ref.kind) ? modules.Lookup.preview(ref.text) : ref.text;
      const body = make("span", "vso-source-text", summary);
      link.title = label + "\n" + summary;
      link.append(make("span", "vso-source-label", label), body);
      if (draft) {
        link.setAttribute("aria-expanded", "false");
        link.addEventListener("click", () => {
          const expanded = link.getAttribute("aria-expanded") === "true";
          link.setAttribute("aria-expanded", String(!expanded));
          body.textContent = expanded ? summary : ref.text;
        });
      }
      else link.addEventListener("click", () => open(ref));
      row.append(link);
      if (draft) {
        const remove = make("button", "vso-attachment-remove");
        remove.setAttribute("aria-label", tr(view, "移除", "Remove") + " " + label);
        remove.append(icon("close"));
        remove.addEventListener("click", () => {
          if (view.manager.preparationFor(view)) return;
          view.references = view.references.filter(row => row !== source);
          view.renderContextAttachment();
          input.focus({ preventScroll: true });
        });
        row.append(remove);
      }
      return row;
    }

    function attachments(host) {
      const base = view.branch?.selection.source ? 2 : 1;
      if (view.references.some(row => row.paperKey !== paper(view.context)) || view.references.length > 1) {
        const button = make("button", "vso-compare", tr(view, "对照这些资料", "Compare sources"));
        button.addEventListener("click", () => compare(view));
        host.append(button);
      }
      view.references.forEach((row, i) => host.append(chip(row, i + base, true)));
    }

    function citeLinks(article, entry) {
      const turn = view.thread?.turns?.find(t => t.id === entry.turnID);
      if (!turn) return;
      const refs = modules.Protocol.flattenTurns([turn]).find(e => e.role === "user")?.selections
        .map(s => s.source).filter(Boolean);
      if (!refs?.length) return;
      const body = article.querySelector(".vso-message-body");
      if (!body) return;
      const walker = doc.createTreeWalker(body, 4);
      const nodes = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.data.includes("[S") && !node.parentElement.closest("a, button, pre, code, svg, math, .katex")) nodes.push(node);
      }
      for (const node of nodes) {
        const fragment = doc.createDocumentFragment();
        let offset = 0;
        for (const match of node.data.matchAll(/\[S([1-7])\]/gu)) {
          const ref = refs[Number(match[1]) - 1];
          if (!ref) continue;
          const link = make("button", "vso-cite-link", match[0]);
          link.title = ref.title + "\n" + ref.text;
          link.addEventListener("click", () => open(ref));
          fragment.append(node.data.slice(offset, match.index), link);
          offset = match.index + match[0].length;
        }
        if (offset) {
          fragment.append(node.data.slice(offset));
          node.replaceWith(fragment);
        }
      }
    }

    async function crop() {
      const result = await modules.Regions.capture(view);
      if (!result || view.destroyed) return;
      const target = await view.manager.openDiscussion(result.selection);
      if (!target || target.destroyed) return;
      if (target.images.length >= maxImages) throw new Error(tr(view, "图片数量已达上限。", "Image limit reached."));
      if (!target.images.some(image => image.url === result.image.url)) {
        target.images.push(result.image);
        target.branch.cropID = result.image.id;
      }
      target.renderContextAttachment();
      target.updateComposerState();
    }

    function option(name, glyph, label, hint, run) {
      const button = make("button", "vso-menu-row vso-" + name + "-option");
      const symbol = make("span", "vso-row-icon");
      symbol.append(icon(glyph));
      button.append(symbol, make("span", "vso-row-copy", label));
      if (hint) button.append(make("span", "vso-source-hint", hint));
      button.addEventListener("click", async () => {
        view.closePopovers();
        try { await run(); }
        catch (error) { report(error); }
      });
      contextPopover.insertBefore(button, elements.imageOption);
    }
    const mac = /Mac/u.test(win.navigator.platform);
    option("cite", "link", tr(view, "引用资料", "Add source"), "@", () => lookup.open("cite"));
    option("search", "search", tr(view, "搜索问答", "Search messages"), mac ? "⌘ K" : "Ctrl K", () => lookup.open("search"));
    if (view.tabType === "reader" && !view.branch) option("region", "crop", tr(view, "框选提问", "Ask about a region"), "", crop);
    option("export", "external", tr(view, "导出对话", "Export chat"), "Markdown", () => modules.AnswerTools.exportChat(view, plainText));

    function shortcut(event) {
      if (event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== "k" ||
          !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || !view.context ||
          !root.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      lookup.open("search");
    }

    function mention(event) {
      const pos = input.selectionStart;
      if (!view.context || event.isComposing || event.inputType !== "insertText" ||
        !["@", "＠"].includes(event.data) || pos < 1 || (pos > 1 && /[a-zA-Z0-9._+-]/u.test(input.value[pos - 2]))) return;
      input.setRangeText("", pos - 1, pos, "end");
      lookup.open("cite");
    }
    root.addEventListener("keydown", shortcut, true);
    input.addEventListener("input", mention);
    function reset() {
      lookup.close();
      modules.Regions.cancel(view);
      modules.AnswerTools.dismiss(view);
    }
    function destroy() {
      reset();
      lookup.destroy();
      modules.AnswerTools.dispose(view);
      root.removeEventListener("keydown", shortcut, true);
      input.removeEventListener("input", mention);
    }
    return { reset, destroy, attachments, chip, citeLinks };
  }

  modules.Reading = { normalize, key, addReference, openReference, followUp, sources, compare, reveal, mount };
})(typeof globalThis !== "undefined" ? globalThis : this);
