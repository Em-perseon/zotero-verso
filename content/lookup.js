(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const PAGE = 32;
  let sequence = 0;

  function plain(value) {
    let text = String(value || "");
    if (modules.Visualize?.split) {
      text = modules.Visualize.split(text).map(part => part.kind === "text" ? part.text : part.title || "").join(" ");
    }
    if (modules.Sidebar?.cleanFileCitations) text = modules.Sidebar.cleanFileCitations(text, null, { copy: true });
    return text.replace(/\uE200[^\uE201]*\uE201/gu, "")
      .replace(/:codex-file-citation\{[^\n}]*\}/gu, "")
      .replace(/\]\((?:file:\/\/|\/|[A-Za-z]:\\)[^)]*\)/gu, "]")
      .replace(/(?:file:\/\/|\/(?:Users|home|var|private|tmp|Volumes)\/|[A-Za-z]:\\Users\\)[^\s"'<>]*/giu, "…")
      .trim();
  }

  function excerpt(text, offset, length) {
    if (text.length <= length) return text;
    const start = Math.min(text.length - length + 2, Math.max(0, offset - Math.floor(length / 3)));
    const end = start + length - 2;
    return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
  }

  // Keep PDF coordinates on the passage itself. Neither the answer nor its question is a PDF quote.
  function passage(source) {
    const text = plain(source?.text);
    if (!text) return null;
    return modules.PaperIndex.passage({ ...source, text }) || { text };
  }

  function messages(thread, paperKey, title, index) {
    const entries = modules.Protocol.flattenTurns(thread.turns);
    const rows = [];
    let first = true;
    for (const { id, turnID, role, phase, text, selections } of entries) {
      if (!turnID || (role !== "user" && role !== "assistant")) continue;
      if (role === "assistant" && modules.Protocol.normalizeMessagePhase(phase) !== "final") continue;
      const ref = { paperKey, title, threadID: thread.id, turnID, role };
      if (id) ref.entryID = id;
      const body = plain(text);
      if (role === "user") {
        const saved = index?.references?.filter(row => row.turnID === turnID).map(row => row.selection) || [];
        const quotes = modules.Protocol.mergeContextSelections(first && index?.selection, [...saved, ...selections]);
        for (const quote of quotes) {
          if (quote.source || quote.region) continue;
          const anchor = passage(quote);
          if (anchor) rows.push({ ...ref, kind: "passage", ...anchor });
        }
        first = false;
        if (body) rows.push({ ...ref, kind: "question", text: body });
      }
      else if (body) rows.push({ ...ref, kind: "answer", text: body });
    }
    return rows.reverse();
  }

  async function byKey(key) {
    const [libraryID, itemKey] = key.split(":");
    return global.Zotero.Items.getByLibraryAndKeyAsync(Number(libraryID), itemKey);
  }

  async function catalog(context, owners, query, live, append, failed) {
    const { Items, Search } = global.Zotero;
    const current = modules.Protocol.paperContextKey(context);
    const seen = new Set();
    const needle = query.toLowerCase();
    async function include(item) {
      // Depending on Zotero's result level, a matching highlight may yield the annotation,
      // its PDF attachment, or the parent bibliographic item.
      while (item?.parentItemID && !item.deleted && live()) item = await Items.getAsync(item.parentItemID);
      if (!live() || !item || item.deleted || item.libraryID !== context.libraryID || seen.has(item.id)) return;
      if (!item.isRegularItem?.() && !item.isPDFAttachment?.()) return;
      seen.add(item.id);
      const paperKey = modules.Protocol.paperContextKey({ libraryID: item.libraryID, itemKey: item.key });
      const title = plain(item.getField("title"));
      if (!title || !paperKey) return;
      const matches = title.toLowerCase().includes(needle);
      if (matches) {
        const abstract = item.isRegularItem?.() ? plain(item.getField("abstractNote")) : "";
        append({ kind: "paper", paperKey, title, text: [title, abstract].filter(Boolean).join("\n\n") });
      }
      if (!query && paperKey !== current) return;
      const ids = item.isPDFAttachment?.() ? [item.id] : item.getAttachments();
      for (const id of ids) {
        if (!live()) return;
        const pdf = await Items.getAsync(id);
        if (!pdf?.isPDFAttachment?.() || pdf.deleted) continue;
        for (const note of pdf.getAnnotations()) {
          if (note.deleted || !["highlight", "underline"].includes(note.annotationType)) continue;
          if (!matches && !note.annotationText?.toLowerCase().includes(needle)) continue;
          let position;
          try { position = JSON.parse(note.annotationPosition); } catch { /* Text-only highlight. */ }
          const anchor = passage({ attachmentID: id, text: note.annotationText, pageLabel: note.annotationPageLabel, position });
          if (anchor) append({ kind: "annotation", paperKey, title, ...anchor });
        }
      }
    }
    if (!query) {
      for (const key of new Set([current, ...owners.values()])) {
        if (!live()) return;
        if (!key || !key.startsWith(context.libraryID + ":")) continue;
        try { await include(await byKey(key)); } catch { failed(); }
      }
      return;
    }
    for (const field of ["title", "annotationText"]) {
      if (!live()) return;
      const search = new Search();
      search.libraryID = context.libraryID;
      search.addCondition(field, "contains", query);
      for (const id of await search.search()) {
        if (!live()) return;
        try { await include(await Items.getAsync(id)); } catch { failed(); }
      }
    }
  }

  function mount(view, { create, createUIIcon }) {
    const { doc, manager, elements } = view;
    const win = doc.defaultView;
    const zh = manager.locale?.startsWith("zh");
    const labels = zh
      ? { question: "提问", answer: "回答", passage: "选段", paper: "标题和摘要", annotation: "批注" }
      : { question: "Question", answer: "Answer", passage: "Passage", paper: "Title & abstract", annotation: "Highlight" };
    const panel = create(doc, "div", "vso-popover vso-lookup");
    panel.hidden = true;
    const bar = create(doc, "div", "vso-lookup-bar");
    const box = create(doc, "div", "vso-search-box");
    const input = create(doc, "input", "vso-thread-search vso-lookup-query");
    const cancel = create(doc, "button", "vso-icon-button");
    cancel.setAttribute("aria-label", zh ? "关闭" : "Close");
    cancel.append(createUIIcon(doc, "close"));
    box.append(createUIIcon(doc, "search"), input);
    bar.append(box, cancel);
    const scopes = create(doc, "div", "vso-lookup-scopes");
    const list = create(doc, "div", "vso-lookup-list");
    const status = create(doc, "div", "vso-lookup-status");
    const more = create(doc, "button", "vso-lookup-more", zh ? "显示更多" : "Show more");
    list.id = "vso-lookup-" + ++sequence;
    list.setAttribute("role", "listbox");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-controls", list.id);
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("autocomplete", "off");
    status.setAttribute("role", "status");
    panel.append(bar, scopes, list, more, status);
    elements.root.append(panel);

    let session, scan, timer, paint, offset = 0, limit = PAGE;
    // Two read lanes shared across query edits, scope changes and fast reopenings.
    const lanes = [Promise.resolve(), Promise.resolve()];
    function live(run) {
      if (!run || !session || run !== scan) return false;
      if (view.destroyed || manager.reconfiguring || view.contextEpoch !== session.epoch ||
          view.client !== session.client || view.context !== session.context ||
          win.Zotero_Tabs?.selectedID !== session.tab || manager.getPreference("codexHome") !== session.home) {
        close();
        return false;
      }
      return true;
    }

    function select(i, scroll = false) {
      const node = list.children[i];
      if (!node) return;
      list.children[offset]?.setAttribute("aria-selected", "false");
      offset = i;
      node.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", node.id);
      if (scroll) node.scrollIntoView({ block: "nearest" });
    }

    async function choose(ref, run) {
      if (!live(run)) return;
      if (ref.threadID && manager.paperChatOwners().get(ref.threadID) !== ref.paperKey) {
        refresh();
        return;
      }
      const cite = session.cite;
      close();
      try {
        if (cite) {
          view.addReference(ref);
          elements.input.focus();
        }
        else await view.openReference(ref);
      }
      catch (error) { if (!view.destroyed) view.showError(error); }
    }

    function render(run) {
      if (!live(run) || timer) return;
      const term = input.value.trim().toLowerCase();
      const owners = manager.paperChatOwners();
      const nodes = [];
      let hasMore = false;
      const current = modules.Protocol.paperContextKey(session.context);
      for (const ref of run.rows) {
        if (ref.threadID && owners.get(ref.threadID) !== ref.paperKey) continue;
        if (session.scope === "current" && ref.paperKey !== current) continue;
        const match = term ? ref.text.toLowerCase().indexOf(term) : 0;
        if (match < 0 && !ref.title.toLowerCase().includes(term)) continue;
        if (nodes.length === limit) { hasMore = true; break; }
        const node = create(doc, "button", "vso-lookup-hit");
        node.id = list.id + "-" + nodes.length;
        node.tabIndex = -1;
        node.setAttribute("role", "option");
        Object.assign(node.dataset, { kind: ref.kind, paper: ref.paperKey, thread: ref.threadID || "", turn: ref.turnID || "" });
        const page = ref.pageLabel || ref.pageNumber;
        const type = ref.kind === "paper" && ref.text === ref.title ? (zh ? "仅标题" : "Title only") : labels[ref.kind];
        const meta = [type, page && (zh ? "第 " + page + " 页" : "p. " + page), ref.kind !== "paper" && ref.title];
        node.append(create(doc, "span", "vso-lookup-meta", meta.filter(Boolean).join(" · ")),
          create(doc, "span", "vso-lookup-body", excerpt(ref.text, match, 104).replace(/\s+/gu, " ")));
        const i = nodes.length;
        node.addEventListener("mousemove", () => select(i));
        node.addEventListener("click", () => void choose({ ...ref, text: excerpt(ref.text, match, 6000) }, run));
        nodes.push(node);
      }
      list.replaceChildren(...nodes);
      input.removeAttribute("aria-activedescendant");
      select(Math.min(offset, nodes.length - 1));
      more.hidden = !hasMore;
      const loading = zh ? "正在查找…" : "Searching…";
      const partial = zh ? "部分内容暂时无法读取" : "Some sources could not be read";
      const empty = zh ? "没有找到相关内容" : "No matches";
      status.textContent = run.busy ? loading : run.failed ? partial : nodes.length ? "" : empty;
      status.hidden = !status.textContent;
    }

    async function load(run) {
      const { context, client, scope } = session;
      const owners = manager.paperChatOwners();
      const valid = () => live(run);
      const failed = () => { run.failed = true; };
      function append(...refs) {
        if (!valid()) return;
        run.rows.push(...refs);
        if (!paint) paint = win.setTimeout(() => {
          paint = null;
          render(run);
        }, 80);
      }
      try {
        if (scope === "library") {
          await catalog(context, owners, input.value.trim(), valid, append, failed);
        }
        else {
          const current = modules.Protocol.paperContextKey(context);
          const remaining = Array.from(owners).filter(([, key]) => scope !== "current" || key === current)
            .sort((a, b) => Number(b[1] === current) - Number(a[1] === current)).values();
          async function read() {
            while (valid()) {
              const next = remaining.next();
              if (next.done) return;
              const [id, key] = next.value;
              try {
                const item = key === current ? null : await byKey(key);
                if (key !== current && (!item || item.deleted)) continue;
                if (!valid() || manager.paperChatOwners().get(id) !== key) continue;
                const title = plain(item ? item.getField("title") : context.title);
                const thread = await client.readThread(id);
                if (!valid() || manager.paperChatOwners().get(id) !== key) continue;
                if (thread?.id !== id) { failed(); continue; }
                append(...messages(thread, key, title, manager.paperIndex?.get(id)));
              }
              catch { failed(); }
            }
          }
          await Promise.all(lanes.map((lane, i) => lanes[i] = lane.then(read, read)));
        }
      }
      catch { failed(); }
      finally {
        if (valid()) {
          win.clearTimeout(paint);
          paint = null;
          run.busy = false;
          render(run);
        }
      }
    }

    function refresh() {
      win.clearTimeout(timer);
      timer = null;
      win.clearTimeout(paint);
      paint = null;
      const run = scan = { rows: [], failed: false, busy: true };
      offset = 0;
      limit = PAGE;
      list.scrollTop = 0;
      render(run);
      if (live(run)) void load(run);
    }

    function scope(name) {
      session.scope = name;
      for (const child of scopes.children) child.setAttribute("aria-pressed", String(child.dataset.scope === name));
      input.placeholder = name === "library" ? (zh ? "搜索文献标题或批注" : "Search titles or highlights")
        : (zh ? "搜索提问、回答或选段" : "Search questions, answers or passages");
      input.setAttribute("aria-label", input.placeholder);
      input.focus();
      refresh();
    }

    function outside(event) {
      if (!panel.contains(event.target)) close();
    }
    function close() {
      if (!session) return;
      session = scan = null;
      win.clearTimeout(timer);
      timer = null;
      win.clearTimeout(paint);
      paint = null;
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("focusin", outside, true);
      win.removeEventListener("blur", close);
      panel.hidden = true;
      view.branch?.layout?.();
      input.value = "";
      list.replaceChildren();
    }
    function open(mode = "search", initial = "") {
      close();
      view.closePopovers();
      const cite = mode === "cite";
      session = { cite, context: view.context, client: view.client, epoch: view.contextEpoch,
        tab: win.Zotero_Tabs?.selectedID, home: manager.getPreference("codexHome") };
      panel.dataset.mode = mode;
      panel.hidden = false;
      view.branch?.layout?.();
      input.value = initial;
      scopes.replaceChildren();
      for (const [key, text] of cite
        ? [["library", zh ? "文献和批注" : "Papers & highlights"], ["all", zh ? "历史问答" : "Conversations"]]
        : [["current", zh ? "本文" : "This paper"], ["all", zh ? "全部文献" : "All papers"]]) {
        const button = create(doc, "button", "vso-lookup-scope", text);
        button.dataset.scope = key;
        button.addEventListener("click", () => scope(key));
        scopes.append(button);
      }
      doc.addEventListener("pointerdown", outside, true);
      doc.addEventListener("focusin", outside, true);
      win.addEventListener("blur", close);
      scope(cite ? "library" : manager.getPreference("paperOnlyChats") ? "current" : "all");
    }
    function dismiss() {
      close();
      elements.input.focus();
    }
    input.addEventListener("input", () => {
      win.clearTimeout(timer);
      const run = scan;
      offset = 0;
      limit = PAGE;
      list.scrollTop = 0;
      if (session?.scope === "library") scan = null;
      list.replaceChildren();
      input.removeAttribute("aria-activedescendant");
      status.hidden = more.hidden = true;
      timer = win.setTimeout(() => {
        timer = null;
        if (!session) return;
        if (session.scope === "library") refresh();
        else render(run);
      }, 150);
    });
    // The Zotero item pane can steal focus on mousedown, hiding the hit before click.
    panel.addEventListener("mousedown", event => {
      if (event.button === 0 && event.target.closest("button")) event.preventDefault();
    });
    panel.addEventListener("keydown", event => {
      if (event.isComposing || !session) return;
      const { key } = event;
      if (key === "Escape") dismiss();
      else if (event.target !== input || !list.children.length) return;
      else if (key === "Enter") list.children[offset]?.click();
      else if (key === "ArrowUp" || key === "ArrowDown") {
        select(Math.max(0, Math.min(list.children.length - 1, offset + (key === "ArrowDown" ? 1 : -1))), true);
      }
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    more.addEventListener("click", () => {
      limit += PAGE;
      input.focus();
      render(scan);
    });
    cancel.addEventListener("click", dismiss);
    return { open, close, destroy() { close(); panel.remove(); } };
  }

  modules.Lookup = { mount, plain };
})(typeof globalThis !== "undefined" ? globalThis : this);
