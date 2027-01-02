(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const bindings = new WeakMap();
  const paperKey = context => modules.Protocol.paperContextKey(context);
  const plain = value => modules.Lookup.plain(value);
  const tr = (view, zh, en) => view.manager.locale?.startsWith("zh") ? zh : en;
  const html = value => String(value || "").replace(/&/gu, "&amp;").replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;").replace(/\r?\n/gu, "<br>");
  const page = selection => Number.isSafeInteger(selection?.pageNumber) && selection.pageNumber > 0
    ? selection.pageNumber : null;

  function currentChat(view) {
    const epoch = view.contextEpoch;
    const key = paperKey(view.context);
    const id = view.threadID;
    return () => !view.destroyed && !view.manager.reconfiguring && view.contextEpoch === epoch
      && key === paperKey(view.context) && id === view.threadID;
  }

  // Only link a verified attachment of this paper. Printed labels need not match PDF pages.
  function pdfLink(context, selection) {
    const id = selection ? selection.attachmentID : context?.attachmentID;
    if (!Number.isSafeInteger(id) || id < 1 || selection?.source) return "";
    const zotero = global.Zotero;
    const item = zotero.Items.get(id);
    if (!item || item.deleted || item.libraryID !== context.libraryID || !item.isPDFAttachment?.()
      || (item.parentItemID !== context.itemID && item.id !== context.itemID)
      || !/^[A-Z0-9]+$/u.test(item.key)) return "";
    const personal = item.libraryID === zotero.Libraries.userLibraryID;
    const groupID = !personal && zotero.Libraries.get(item.libraryID)?.groupID;
    if (!personal && !(Number.isSafeInteger(groupID) && groupID > 0)) return "";
    const path = personal ? "library" : "groups/" + groupID;
    return "zotero://open-pdf/" + path + "/items/" + item.key + (page(selection) ? "?page=" + page(selection) : "");
  }

  function sourceInfo(view, selection, index) {
    if (selection.source) {
      const { title, kind } = selection.source;
      const type = kind === "answer" ? tr(view, "引用 AI 回答", "Quoted AI response") : tr(view, "引用", "Reference");
      const label = "[S" + index + "] " + type + (title ? " · " + title : "");
      return { label, text: plain(selection.text), url: "" };
    }
    const label = selection.region ? tr(view, "PDF 区域", "PDF region") : tr(view, "原文", "Passage");
    const number = selection.pageLabel || page(selection);
    return {
      label: label + (number ? " · " + tr(view, "第 " + number + " 页", "p. " + number) : ""),
      text: selection.region ? "" : selection.text,
      url: pdfLink(view.context, selection),
    };
  }

  function sources(view, user, withBranch = true) {
    const branch = withBranch && view.branch?.selection;
    const selections = modules.Protocol.mergeContextSelections(branch, user?.selections);
    let index = 0;
    return selections.map(item => sourceInfo(view, item, item.source ? ++index : null));
  }

  function answerData(view, entry, text) {
    const turn = view.thread?.turns?.find(row => row.id === entry.turnID);
    const user = modules.Protocol.flattenTurns([turn]).find(row => row.role === "user");
    // The answer belongs to a chat turn. Only verbatim paper selections get PDF coordinates.
    const ref = {
      kind: "answer", role: "assistant", text, question: plain(user?.text),
      paperKey: paperKey(view.context), title: view.context?.title || "",
      threadID: view.threadID, turnID: entry.turnID, entryID: entry.id,
    };
    return { ref, user };
  }

  function getParent(view) {
    const context = view.context;
    const owner = view.manager.paperChatOwners?.().get(view.threadID);
    const item = context?.itemID && global.Zotero.Items.get(context.itemID);
    if ((owner && owner !== paperKey(context)) || !item || item.deleted || !item.isRegularItem?.() || item.key !== context.itemKey
      || item.libraryID !== context.libraryID || !item.isEditable?.()) {
      throw new Error(tr(view, "请在有编辑权限的文献条目下保存笔记。", "Saving a note requires an editable parent item."));
    }
    return item;
  }

  function buildSection(view, data, answer, thoughts, number) {
    const link = (label, url) => url ? '<a href="' + html(url) + '">' + html(label) + "</a>" : html(label);
    const { ref, user } = data;
    const prefix = String(number).padStart(2, "0") + "\u3000";
    const blocks = ["<h2>" + prefix + html(ref.question || ref.title || "Verso") + "</h2>"];
    const rows = sources(view, user);
    for (const source of rows) {
      blocks.push("<p>" + link(source.label, source.url) + "</p>");
      if (source.text) blocks.push("<blockquote><p>" + html(source.text) + "</p></blockquote>");
    }
    blocks.push("<h3>" + tr(view, "AI 回答摘录", "AI response") + "</h3><p>" + html(answer) + "</p>");
    if (thoughts) blocks.push("<h3>" + tr(view, "我的想法", "My thoughts") + "</h3><p>" + html(thoughts) + "</p>");
    if (!rows.some(source => source.url)) {
      const url = pdfLink(view.context);
      if (url) blocks.push("<p>" + link(tr(view, "打开本文 PDF", "Open this paper’s PDF"), url) + "</p>");
    }
    return blocks.join("");
  }

  // A title match could be a personal note. Keep only the saved note key in preferences.
  function readingNote(view) {
    const parent = getParent(view);
    const pref = "readingNote." + parent.libraryID + "." + parent.key;
    const key = view.manager.getPreference(pref);
    const note = key && global.Zotero.Items.getByLibraryAndKey(parent.libraryID, key);
    if (!note || note.deleted || !note.isNote() || note.libraryID !== parent.libraryID
      || note.parentItemID !== parent.id) return { parent, pref, note: null };
    if (!note.isEditable()) {
      throw new Error(tr(view, "没有权限编辑这篇文献的阅读笔记。", "This paper’s reading note is read-only."));
    }
    return { parent, pref, note };
  }

  function appendSection(view, previous, section) {
    if (!previous) return section;
    // Preserve the original HTML byte for byte, including Zotero's citation/image metadata.
    // The editor reads only the inside of its schema container.
    const addition = "<hr>" + section;
    if (!/^\s*<div\b[^>]*\sdata-schema-version\s*=/iu.test(previous)) return previous + addition;
    const end = previous.search(/<\/div>\s*$/iu);
    if (end < 0) throw new Error(tr(view, "阅读笔记格式异常，原笔记未改动。", "Unexpected format. The reading note was left unchanged."));
    return previous.slice(0, end) + addition + previous.slice(end);
  }

  async function saveNote(view, data, answer, thoughts, current) {
    const { Zotero } = global;
    const { note: openNote } = readingNote(view);
    if (openNote) {
      // Let Zotero queue unsaved typing before our transaction reads the current HTML.
      for (const editor of Zotero.Notes._editorInstances || []) {
        if (editor._item?.id === openNote.id) editor.saveSync();
      }
      await Zotero.Items.loadDataTypes([openNote], ["note"]);
    }
    let binding, warning = "";
    await Zotero.DB.executeTransaction(async () => {
      if (!current()) return;
      // Another window may have completed the first save while we were waiting.
      const { parent, pref, note } = readingNote(view);
      const previous = note ? note.getNote() : "";
      let number = 1;
      for (const heading of previous.matchAll(/<h2\b[^>]*>\s*(?:<[^>]+>)*(\d{2,8})\u3000/giu)) {
        number = Math.max(number, Number(heading[1]) + 1);
      }
      const section = buildSection(view, data, answer, thoughts, number);
      if (note) {
        note.setNote(appendSection(view, previous, section));
        await note.save();
        return;
      }
      // Only a confirmed save reaches this point. Create the note with its first entry.
      const created = new Zotero.Item("note");
      created.libraryID = parent.libraryID;
      created.parentID = parent.id;
      const title = [tr(view, "阅读笔记", "Reading notes"), data.ref.title].filter(Boolean).join(" · ");
      created.setNote("<h1>" + html(title) + "</h1>" + section);
      await created.save();
      binding = { pref, key: created.key };
    }, {
      onCommit() {
        if (!binding) return;
        try { view.manager.setPreference(binding.pref, binding.key); }
        catch (error) {
          view.manager.log?.("Cannot remember the reading note", error);
          warning = tr(view, "笔记已保存，但未能关联到本文，下次保存可能新建笔记。",
            "Note saved, but linking failed. The next save may create another note.");
        }
      },
    });
    return warning;
  }

  function noteDialog(view, data, create, state, isCurrent) {
    const item = getParent(view);
    const make = (tag, name, text) => create(view.doc, tag, "vso-note-" + name, text);
    const dialog = view.doc.createElementNS("http://www.w3.org/1999/xhtml", "dialog");
    dialog.className = "vso-note-dialog";
    const title = tr(view, "保存到阅读笔记", "Save to reading notes");
    dialog.setAttribute("aria-label", title);
    const library = global.Zotero.Libraries.get(item.libraryID);
    const parent = make("div", "parent", [library?.name, data.ref.title].filter(Boolean).join(" · "));
    parent.title = parent.textContent;
    dialog.append(make("strong", "heading", title), parent);
    if (library?.groupID) {
      dialog.append(make("div", "shared", tr(view, "群组成员可以看到这条笔记。", "This note will be visible to the group.")));
    }
    const preview = make("div", "preview");
    if (data.ref.question) preview.append(make("div", "question", data.ref.question));
    for (const source of sources(view, data.user)) {
      preview.append(make("div", "source", [source.label, source.text].filter(Boolean).join(" · ")));
    }
    if (preview.childElementCount) dialog.append(preview);
    const field = (name, label, value, rows) => {
      const element = make("textarea", name);
      element.rows = rows;
      element.value = value;
      const wrapper = make("label", "field", label);
      wrapper.append(element);
      dialog.append(wrapper);
      return element;
    };
    const answer = field("answer", tr(view, "AI 回答摘录", "AI response"), data.ref.text, 5);
    const thoughts = field("thoughts", tr(view, "我的想法（可选）", "My thoughts (optional)"), "", 2);
    const status = make("div", "status");
    status.setAttribute("role", "status");
    const footer = make("div", "footer");
    const cancel = make("button", "cancel", tr(view, "取消", "Cancel"));
    const save = make("button", "save", tr(view, "保存", "Save"));
    footer.append(cancel, save);
    dialog.append(status, footer);
    view.elements.root.append(dialog);
    let pending = false;
    const close = () => {
      if (dialog.open) dialog.close();
      dialog.remove();
      if (state.close === close) state.close = null;
    };
    state.close = close;
    dialog.addEventListener("close", close, { once: true });
    dialog.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
    cancel.addEventListener("click", close);
    save.addEventListener("click", async () => {
      if (pending || !answer.value.trim()) return;
      if (!isCurrent() || !dialog.open) return close();
      pending = save.disabled = cancel.disabled = answer.readOnly = thoughts.readOnly = true;
      try {
        const warning = await saveNote(view, data, answer.value.trim(), thoughts.value.trim(),
          () => dialog.open && state.close === close && isCurrent());
        if (state.close !== close) return;
        if (!isCurrent()) return close();
        save.textContent = tr(view, "已保存", "Saved");
        status.textContent = warning;
        if (warning) {
          pending = cancel.disabled = false;
          cancel.textContent = tr(view, "关闭", "Close");
        }
        else global.setTimeout(close, 700);
      }
      catch (error) {
        pending = save.disabled = cancel.disabled = answer.readOnly = thoughts.readOnly = false;
        status.textContent = error.message || String(error);
      }
    });
    answer.addEventListener("input", () => { save.disabled = !answer.value.trim(); });
    global.Zotero.UIProperties?.registerRoot(dialog);
    dialog.showModal();
    thoughts.focus();
  }

  function excerpt(view, article) {
    const selection = view.doc.defaultView.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    const content = article.querySelector(".vso-message-content");
    if (!content?.contains(range.commonAncestorContainer)) return null;
    const text = selection.toString().trim();
    return text ? { text, range } : null;
  }

  function openActions(view, button, data, range, create, state) {
    state.close?.();
    const { doc, elements: { root, transcript } } = view;
    const isCurrent = currentChat(view);
    const panel = create(doc, "div", "vso-popover vso-answer-actions");
    const ask = create(doc, "button", "", tr(view, "追问", "Follow up"));
    const note = create(doc, "button", "", tr(view, "存为笔记", "Save as note"));
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", button.title);
    panel.append(ask, note);
    root.append(panel);
    const bounds = root.getBoundingClientRect();
    const anchor = (range || button).getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    const left = (anchor.left + anchor.right - box.width) / 2 - bounds.left;
    const top = anchor.top - bounds.top - box.height - 6;
    panel.style.left = Math.max(4, Math.min(left, bounds.width - box.width - 4)) + "px";
    panel.style.top = Math.max(4, Math.min(top >= 4 ? top : anchor.bottom - bounds.top + 6,
      bounds.height - box.height - 4)) + "px";
    button.setAttribute("aria-expanded", "true");
    const close = () => {
      panel.remove();
      button.setAttribute("aria-expanded", "false");
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("keydown", onKey, true);
      transcript.removeEventListener("scroll", close);
      if (state.close === close) state.close = state.trigger = null;
    };
    const outside = event => {
      if (!panel.contains(event.target) && !button.contains(event.target)) close();
    };
    const onKey = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.focus({ preventScroll: true });
    };
    state.close = close;
    state.trigger = button;
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("keydown", onKey, true);
    panel.addEventListener("mousedown", event => {
      if (event.button === 0) event.preventDefault();
    });
    panel.addEventListener("focusout", event => { if (event.relatedTarget) outside({ target: event.relatedTarget }); });
    transcript.addEventListener("scroll", close);
    ask.addEventListener("click", async () => {
      close();
      if (!isCurrent()) return;
      try { await view.followUp(data.ref); }
      catch (error) { if (isCurrent()) view.showError(error); }
    });
    note.addEventListener("click", () => {
      close();
      if (!isCurrent()) return;
      try { noteDialog(view, data, create, state, isCurrent); }
      catch (error) { state.close?.(); view.showError(error); }
    });
    if (!range) ask.focus({ preventScroll: true });
  }

  function decorate(view, article, actions, entry, { create, createUIIcon, plainText }) {
    if (!entry.text || entry.role !== "assistant" || entry.phase === "commentary") return;
    let state = bindings.get(view);
    if (!state) {
      state = { open: new WeakMap() };
      state.onSelect = event => {
        if (event.button !== 0 || !event.target.closest?.(".vso-message-content")) return;
        const article = event.target.closest(".vso-message");
        const selected = article && excerpt(view, article);
        if (selected) state.open.get(article)?.(selected);
      };
      view.elements.transcript.addEventListener("mouseup", state.onSelect);
      bindings.set(view, state);
    }
    const button = create(view.doc, "button", "vso-message-action vso-answer-more");
    button.type = "button";
    button.title = tr(view, "回答操作", "Answer actions");
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", "false");
    button.append(createUIIcon(view.doc, "pending"));
    const threadID = view.threadID;
    const key = paperKey(view.context);
    const open = selected => {
      if (!button.isConnected || view.destroyed || bindings.get(view) !== state
        || view.threadID !== threadID || paperKey(view.context) !== key) return;
      const text = plain(selected?.text || plainText(entry));
      if (!text) return;
      try { openActions(view, button, answerData(view, entry, text), selected?.range, create, state); }
      catch (error) { state.close?.(); view.showError(error); }
    };
    state.open.set(article, open);
    button.addEventListener("click", () => {
      if (state.trigger === button) state.close();
      else open(excerpt(view, article));
    });
    actions.append(button);
  }

  function dispose(view) {
    const state = bindings.get(view);
    if (!state) return;
    state.close?.();
    view.elements.transcript.removeEventListener("mouseup", state.onSelect);
    bindings.delete(view);
  }

  // Export the conversation only. Keep embedded HTML and Markdown images inert.
  const markdown = value => String(value || "").replace(/</gu, "&lt;").replace(/>/gu, "&gt;")
    .replace(/!\[/gu, "&#33;[");

  const exportTitle = view => plain(view.context?.title) || "Verso";

  function chatMarkdown(view, plainText) {
    const body = [];
    const entries = modules.Protocol.flattenTurns(view.thread?.turns);
    let first = true;
    for (const entry of entries) {
      if (entry.role === "user") {
        body.push("## " + tr(view, "提问", "Question"));
        for (const source of sources(view, entry, first)) {
          const link = source.url ? " · [PDF](" + source.url + ")" : "";
          body.push("**" + markdown(plain(source.label)) + "**" + link);
          if (source.text) body.push("> " + markdown(plain(source.text)).replace(/\r?\n/gu, "\n> "));
        }
        first = false;
        if (entry.text) body.push(markdown(plain(entry.text)));
        if (entry.images?.length) body.push(tr(view, "（图片已省略）", "(Images omitted)"));
      }
      if (entry.role === "assistant" && entry.phase !== "commentary") {
        body.push("## " + tr(view, "AI 回答", "AI response"), markdown(plain(plainText(entry))));
      }
      if (entry.role === "generatedImage") body.push(tr(view, "（生成的图片已省略）", "(Generated image omitted)"));
      if (entry.role === "interactiveUI") {
        body.push(tr(view, "（交互内容已省略）", "(Interactive content omitted)") + " " + markdown(plain(entry.document?.title)));
      }
    }
    if (!body.length) throw new Error(tr(view, "当前对话没有可导出的内容。", "No messages to export."));
    const header = ["# " + markdown(exportTitle(view))];
    const url = pdfLink(view.context);
    if (url) header.push("[PDF](" + url + ")");
    return [...header, ...body].join("\n\n") + "\n";
  }

  async function exportChat(view, plainText) {
    const isCurrent = currentChat(view);
    try {
      const text = chatMarkdown(view, plainText);
      const { FilePicker } = global.ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
      const picker = new FilePicker();
      picker.init(view.doc.defaultView, tr(view, "导出对话", "Export conversation"), picker.modeSave);
      const name = exportTitle(view).replace(/[<>:"/\\|?*\x00-\x1F]/gu, " ").trim();
      picker.defaultString = Array.from(name || "Verso").slice(0, 72).join("") + ".md";
      picker.defaultExtension = "md";
      picker.appendFilter("Markdown", "*.md");
      const result = await picker.show();
      if (!isCurrent() || (result !== picker.returnOK && result !== picker.returnReplace)) return false;
      if (!/\.md$/iu.test(picker.file)) throw new Error(tr(view, "请使用 .md 扩展名。", "Use a .md file extension."));
      await global.IOUtils.writeUTF8(picker.file, text, { mode: result === picker.returnReplace ? "overwrite" : "create" });
      return true;
    }
    catch (error) {
      if (isCurrent()) view.showError(error);
      return false;
    }
  }

  modules.AnswerTools = { decorate, exportChat, dismiss: view => bindings.get(view)?.close?.(), dispose };
})(typeof globalThis !== "undefined" ? globalThis : this);
