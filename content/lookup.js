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

  function matchPreview(text, term, length = 180, clipped = false) {
    const hit = term ? text.toLowerCase().indexOf(term) : -1;
    // Lead with the hit even when a page number and the active action share a narrow row.
    const cut = hit > 5 ? hit - 2 : 0;
    return (cut || clipped ? "…" : "") + excerpt(text.slice(cut), 0, length);
  }

  // Format only a short, visible preview. Search and citations use the original text.
  function preview(value, term = "") {
    const source = String(value || "");
    const match = term ? source.toLowerCase().indexOf(term) : -1;
    // Parse a bounded window around a hit, then trim the formatted text to the visible line.
    const start = Math.max(0, match - 240);
    const snippet = source.slice(start, start + 768);
    const md = modules.Markdown;
    const inline = tokens => tokens.map(t => t.children ? inline(t.children) : t.text || " ").join("");
    const prose = text => inline(md.parseInlines(text));
    function blockText(block) {
      if (block.children) return block.children.map(blockText).join(" ");
      if (block.type === "list") return block.items.map(item => prose(item.text)).join(" · ");
      if (block.type === "table") return [...block.header, ...block.rows.flat()].map(prose).join(" · ");
      if (block.type === "code") return block.text;
      if (block.type === "math") return md.latexToText(block.text);
      return prose(block.text);
    }
    const blocks = md.parseBlocks(snippet);
    const lines = blocks.map(blockText).map(line => line.replace(/\s+/gu, " ").trim());
    // Prefer a sentence over front matter such as a heading and a repeated paper title.
    const first = match >= 0 ? lines.findIndex(line => line.toLowerCase().includes(term))
      : lines.findIndex((line, i) => line && blocks[i].type !== "heading"
        && !/^(?:论文标题|中文译名|paper title)\s*[：:]/iu.test(line));
    const text = lines.slice(Math.max(0, first)).filter(Boolean).join(" ") || snippet;
    return matchPreview(text, term, 180, start && first <= 0);
  }

  // Keep PDF coordinates on the passage itself. Neither the answer nor its question is a PDF quote.
  function passage(source) {
    const text = plain(source?.text);
    if (!text) return null;
    return modules.PaperIndex.passage({ ...source, text }) || { text };
  }

  function messages(thread, paperKey, title, index) {
    const entries = modules.Protocol.flattenTurns(thread.turns);
    const turns = new Map();
    let first = true;
    for (const { id, turnID, role, phase, text, selections } of entries) {
      if (!turnID || (role !== "user" && role !== "assistant")) continue;
      if (role === "assistant" && modules.Protocol.normalizeMessagePhase(phase) !== "final") continue;
      if (!turns.has(turnID)) turns.set(turnID, []);
      const rows = turns.get(turnID);
      const ref = { paperKey, title, threadID: thread.id, turnID, role };
      if (id) ref.entryID = id;
      const body = plain(text);
      if (role === "user") {
        if (body) rows.push({ ...ref, kind: "question", text: body });
        const saved = index?.references?.filter(row => row.turnID === turnID).map(row => row.selection) || [];
        const quotes = modules.Protocol.mergeContextSelections(first && index?.selection, [...saved, ...selections]);
        for (const quote of quotes) {
          if (quote.source || quote.region) continue;
          const anchor = passage(quote);
          if (anchor) rows.push({ ...ref, kind: "passage", ...anchor });
        }
        first = false;
      }
      else if (body) rows.push({ ...ref, kind: "answer", text: body });
    }
    return Array.from(turns.values()).reverse().filter(rows => rows.length);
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
    const short = zh ? { question: "问", answer: "答", passage: "摘" } : { question: "Q", answer: "A", passage: "“”" };
    const panel = create(doc, "div", "vso-popover vso-lookup");
    panel.hidden = true;
    const bar = create(doc, "div", "vso-lookup-bar");
    const box = create(doc, "div", "vso-search-box");
    const input = create(doc, "input", "vso-thread-search vso-lookup-query");
    const cancel = create(doc, "button", "vso-icon-button");
    cancel.setAttribute("aria-label", zh ? "关闭" : "Close");
    cancel.append(createUIIcon(doc, "close"));
    box.append(createUIIcon(doc, "search"), input);
    const scopes = create(doc, "div", "vso-lookup-scopes");
    bar.append(box, scopes, cancel);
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
    panel.append(bar, list, more, status);
    elements.root.append(panel);

    let options = [], selected;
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

    function select(i, scroll = false, automatic = false) {
      if (!options[i]) return;
      const { node, ref } = options[i];
      options[offset]?.node.setAttribute("aria-selected", "false");
      offset = i;
      if (!automatic) selected = ref;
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

    function highlight(node, text, term) {
      const pos = term ? text.toLowerCase().indexOf(term) : -1;
      if (pos < 0) node.textContent = text;
      else node.replaceChildren(create(doc, "span", "", text.slice(0, pos)),
        create(doc, "mark", "", text.slice(pos, pos + term.length)), create(doc, "span", "", text.slice(pos + term.length)));
    }

    function paperGroup(ref, current, term, run) {
      const group = create(doc, "div", "vso-lookup-group");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", ref.title);
      const heading = create(doc, session.cite ? "button" : "div", "vso-lookup-heading");
      heading.title = ref.title;
      const title = create(doc, "span", "vso-lookup-title");
      const matched = term && ref.title.toLowerCase().includes(term);
      const shortTitle = session.cite && ref.title.split(/[:：]/u, 1)[0].trim();
      highlight(title, matched ? matchPreview(ref.title, term) : shortTitle || ref.title, term);
      heading.append(createUIIcon(doc, "paper"), title);
      if (ref.paperKey === current) {
        heading.append(create(doc, "span", "vso-lookup-current", zh ? "本文" : "Current"));
      }
      if (session.cite) {
        heading.append(createUIIcon(doc, "chevron"));
        heading.setAttribute("aria-label", ref.title);
        heading.setAttribute("aria-expanded", String(!run.collapsed.has(ref.paperKey)));
        heading.addEventListener("click", () => {
          if (!live(run)) return;
          if (run.collapsed.has(ref.paperKey)) run.collapsed.delete(ref.paperKey);
          else run.collapsed.add(ref.paperKey);
          input.focus({ preventScroll: true });
          render(run);
        });
      }
      else heading.setAttribute("aria-hidden", "true");
      group.append(heading);
      return group;
    }

    function hit(ref, term, match, run, i) {
      const node = create(doc, "button", "vso-lookup-hit");
      node.id = list.id + "-" + i;
      node.tabIndex = -1;
      node.setAttribute("role", "option");
      Object.assign(node.dataset, { kind: ref.kind, paper: ref.paperKey, thread: ref.threadID || "", turn: ref.turnID || "" });
      const page = ref.pageLabel || ref.pageNumber;
      const loc = page ? (zh ? "第 " + page + " 页" : "p. " + page) : "";
      const type = ref.kind === "paper" && ref.text === ref.title ? (zh ? "仅标题" : "Title only") : labels[ref.kind];
      const body = ref.kind === "paper" ? ref.title : ref.kind === "passage" || ref.kind === "annotation"
        ? matchPreview(ref.text, term, 160).replace(/\s+/gu, " ") : preview(ref.text, term);
      const paired = session.cite && ref.threadID;
      const action = (zh ? "引用" : "Cite ") + (zh ? type : type.toLowerCase());
      node.setAttribute("aria-label", [paired ? action : type, loc, ref.kind === "annotation" && ref.title, body].filter(Boolean).join(" · "));
      node.title = ref.kind === "paper" ? ref.text : body;
      const summary = create(doc, "span", "vso-lookup-body");
      highlight(summary, body, term);
      if (paired) {
        if (ref.kind === "passage") node.append(create(doc, "span", "vso-lookup-page", loc || type));
        const hint = create(doc, "span", "vso-lookup-hint", action);
        hint.append(createUIIcon(doc, "return"));
        node.append(summary, hint);
      }
      else {
        const meta = ref.kind === "paper" ? ref.text.slice(ref.title.length).trim().replace(/\s+/gu, " ") || type
          : short[ref.kind] || [type, loc, ref.title].filter(Boolean).join(" · ");
        node.append(create(doc, "span", "vso-lookup-meta", meta), summary);
        if (ref.threadID && loc) node.append(create(doc, "span", "vso-lookup-page", loc));
        node.append(createUIIcon(doc, session.cite ? "plus" : "forward"));
      }
      node.addEventListener("mousemove", () => { if (i !== offset) select(i); });
      node.addEventListener("click", () => void choose({ ...ref, text: excerpt(ref.text, match, 6000) }, run));
      return node;
    }

    function render(run) {
      if (!live(run) || timer) return;
      const term = input.value.trim().toLowerCase();
      const owners = manager.paperChatOwners();
      const current = modules.Protocol.paperContextKey(session.context);
      let count = 0, initial = 0;
      const nodes = [];
      options = [];
      papers: for (const results of run.papers.values()) {
        let group, previous;
        for (const rows of results) {
          const first = rows[0];
          if (first.threadID && owners.get(first.threadID) !== first.paperKey) continue;
          if (session.scope === "current" && first.paperKey !== current) continue;
          const matches = rows.map(ref => term ? ref.text.toLowerCase().indexOf(term) : 0);
          const matched = matches.findIndex(pos => pos >= 0);
          if (matched < 0 && !first.title.toLowerCase().includes(term)) continue;
          if (++count > limit) break papers;
          if (first.threadID && !group) {
            group = paperGroup(first, current, term, run);
            nodes.push(group);
            if (run.collapsed.has(first.paperKey)) break;
          }
          const pair = group && session.cite ? create(doc, "div", "vso-lookup-pair") : null;
          if (pair) group.append(pair);
          // Keep the question for context, but Enter should cite the line that matched.
          if (!options.length && matched > 0) initial = matched;
          for (const [i, ref] of rows.entries()) {
            const node = hit(ref, term, matches[i], run, options.length);
            if (!pair && previous && (previous.threadID !== ref.threadID || previous.turnID !== ref.turnID)) {
              node.dataset.newTurn = "true";
            }
            if (group) (pair || group).append(node);
            else nodes.push(node);
            options.push({ node, ref });
            previous = ref;
          }
        }
      }
      list.replaceChildren(...nodes);
      input.removeAttribute("aria-activedescendant");
      // A later batch can add rows above a previously selected paper.
      const retained = options.findIndex(option => option.ref === selected);
      select(retained < 0 ? initial : retained, false, true);
      more.hidden = count <= limit;
      const loading = zh ? "正在查找…" : "Searching…";
      const partial = zh ? "部分内容暂时无法读取" : "Some sources could not be read";
      const empty = zh ? "没有找到相关内容" : "No matches";
      status.textContent = run.busy ? loading : run.failed ? partial : nodes.length ? "" : empty;
      status.hidden = !status.textContent;
    }

    async function load(run) {
      const { context, client, scope, cite } = session;
      const owners = manager.paperChatOwners();
      const valid = () => live(run);
      const failed = () => { run.failed = true; };
      function append(rows) {
        if (!valid()) return;
        const { paperKey } = rows[0];
        if (!run.papers.has(paperKey)) run.papers.set(paperKey, []);
        run.papers.get(paperKey).push(rows);
        if (!paint) paint = win.setTimeout(() => {
          paint = null;
          render(run);
        }, 80);
      }
      try {
        if (scope === "library") {
          await catalog(context, owners, input.value.trim(), valid, ref => append([ref]), failed);
        }
        else {
          const current = modules.Protocol.paperContextKey(context);
          // Reserve the first group for this paper even when another chat loads sooner.
          run.papers.set(current, []);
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
                for (const turn of messages(thread, key, title, manager.paperIndex?.get(id))) {
                  // Page and filter complete turns in the citation picker. Search jumps to individual messages.
                  if (cite) append(turn.sort((a, b) => Number(a.kind === "passage") - Number(b.kind === "passage")));
                  else for (const ref of turn) append([ref]);
                }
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
      const run = scan = { papers: new Map(), collapsed: new Set(), failed: false, busy: true };
      selected = null;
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
      options = [];
      selected = null;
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
        ? [["library", zh ? "文献" : "Papers"], ["all", zh ? "历史问答" : "Conversations"]]
        : [["current", zh ? "本文" : "This paper"], ["all", zh ? "全部文献" : "All papers"]]) {
        const button = create(doc, "button", "vso-lookup-scope", text);
        if (key === "library") button.title = zh ? "文献和批注" : "Papers & highlights";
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
      run?.collapsed.clear();
      offset = 0;
      limit = PAGE;
      list.scrollTop = 0;
      if (session?.scope === "library") scan = null;
      options = [];
      selected = null;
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
      else if (event.target !== input || !options.length) return;
      else if (key === "Enter") options[offset]?.node.click();
      else if (key === "ArrowUp" || key === "ArrowDown") {
        select(Math.max(0, Math.min(options.length - 1, offset + (key === "ArrowDown" ? 1 : -1))), true);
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

  modules.Lookup = { mount, plain, preview };
})(typeof globalThis !== "undefined" ? globalThis : this);
