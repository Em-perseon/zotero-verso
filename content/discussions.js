(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
  const box = (node, left, top, width, height) => {
    Object.assign(node.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
  };

  function attach(manager, win, { SidebarView, resolveItemContext, create, createUIIcon, setL10n }) {
    const doc = win.document;
    const zh = manager.locale.startsWith("zh");
    const slots = new Map(), pins = new Map();
    let reader, geometry, active, context, disposed = false, generation = 0;
    const selected = () => global.Zotero.Reader.getByTabID?.(win.Zotero_Tabs?.selectedID);
    const itemFor = source => source._item || global.Zotero.Items.get(source.itemID);
    const report = error => manager.log("Could not open passage discussion", error);
    const sidePanel = () => Array.from(manager.views.values()).find(view =>
      !view.branch && view.doc === doc && view.tabType === "reader" &&
      view.context?.attachmentID === context?.attachmentID &&
      view.body.closest('[data-vso-panel="chat"]') && view.elements.root.getBoundingClientRect().width > 0)?.elements.root;
    const resize = new win.ResizeObserver(() => layout());

    function layout() {
      const bounds = geometry?.bounds();
      const occupied = [];
      for (const [button, { selection, mark }] of pins) {
        const pos = bounds && geometry.locate(selection);
        button.hidden = mark.hidden = !pos;
        if (!pos) continue;
        const lines = pos.lines;
        // Keep each line independent, including short last lines and page breaks.
        while (mark.children.length > lines.length) mark.lastElementChild.remove();
        lines.forEach(({ left, top, right, bottom }, i) => {
          if (!mark.children[i]) mark.append(create(doc, "span", "vso-passage-line"));
          box(mark.children[i], left, top, right - left, bottom - top);
        });
        const first = lines[0];
        const center = clamp((first.top + first.bottom) / 2 - 11, bounds.top, bounds.bottom - 22);
        const free = y => y >= bounds.top && y <= bounds.bottom - 22 &&
          !occupied.some(other => Math.abs(pos.marginX - other.x) < 22 && Math.abs(y - other.y) < 22);
        let y = center;
        for (let step = 1; !free(y) && step <= occupied.length + 1; step++) {
          y = free(center + step * 23) ? center + step * 23 : center - step * 23;
        }
        if (!free(y)) { button.hidden = true; continue; }
        occupied.push({ x: pos.marginX, y });
        box(button, pos.marginX - 11, y, 22, 22);
      }
      if (!active) return;
      const { host, branch, view } = active;
      const panel = host.dataset.mode === "side" && sidePanel();
      const rect = panel && panel.getBoundingClientRect();
      if (rect?.width && rect.height) {
        box(host, rect.left, rect.top, rect.width, rect.height);
        return;
      }
      if (host.dataset.mode === "side") {
        // Collapsing the sidebar should leave the page clear. Drafts keep their margin pin.
        close();
        return;
      }
      const frame = bounds || reader._iframe.getBoundingClientRect();
      const pos = geometry.locate(branch.selection);
      const started = view.threadID || branch.threadID || view.elements.root.querySelector(".vso-lookup:not([hidden])");
      const width = Math.max(0, Math.min(started ? 410 : 356, frame.right - frame.left - 24));
      const quote = host.querySelector(".vso-branch-quote");
      const composer = view.elements.composer;
      const compact = 71 + (composer?.offsetHeight || 44) + (quote?.offsetHeight || 38);
      let height = Math.max(0, Math.min(started ? 448 : compact, frame.bottom - frame.top - 24));
      let x = (frame.left + frame.right - width) / 2, y = frame.top + 24;
      if (active.offset) {
        x = active.offset.x;
        y = active.offset.y;
      }
      else if (pos) {
        const above = pos.top - frame.top - 26, below = frame.bottom - pos.bottom - 26;
        x = (pos.left + pos.right - width) / 2;
        // Prefer keeping the quoted line visible to using the maximum transcript height.
        const before = below < height && above > below;
        height = Math.min(height, Math.max(started ? 224 : compact, above, below));
        y = before ? pos.top - height - 14 : pos.bottom + 14;
      }
      box(host, clamp(x, frame.left + 12, frame.right - width - 12),
        clamp(y, frame.top + 12, frame.bottom - height - 12), width, height);
    }

    function updatePins() {
      for (const [button, { mark }] of pins) {
        button.remove();
        mark.remove();
      }
      pins.clear();
      if (disposed || !context) return;
      const entries = new Map();
      for (const row of manager.paperIndex.rows(context)) {
        if (row.selection?.attachmentID === context.attachmentID) {
          const id = modules.PaperIndex.key(row.selection);
          if (!entries.has(id)) entries.set(id, row);
        }
        for (const ref of row.references || []) {
          if (ref.selection.attachmentID !== context.attachmentID) continue;
          entries.set("main:" + row.threadID + ":" + modules.PaperIndex.key(ref.selection),
            { ...ref, threadID: row.threadID });
        }
      }
      for (const slot of slots.values()) {
        const { branch, view } = slot;
        if (branch.selection.attachmentID === context.attachmentID &&
            (active === slot || view.elements.input.value || view.images.length || view.references?.length)) {
          entries.set(modules.PaperIndex.key(branch.selection), branch);
        }
      }
      for (const { selection, threadID, turnID } of entries.values()) {
        if (!selection.position) continue;
        const pin = create(doc, "button", "vso-branch-pin");
        const mark = create(doc, "div", "vso-passage-mark");
        mark.setAttribute("aria-hidden", "true");
        pin.type = "button";
        pin.hidden = mark.hidden = true;
        if (!threadID) pin.dataset.draft = "true";
        if (!turnID && selection === active?.branch.selection) pin.setAttribute("aria-current", "true");
        const label = selection.region ? (zh ? "截图" : "Region") : turnID ? (zh ? "主对话" : "Main chat") :
          threadID ? (zh ? "选段讨论" : "Passage discussion") : (zh ? "未发送" : "Draft");
        pin.title = label + " · " + selection.text.slice(0, 120);
        pin.setAttribute("aria-label", pin.title);
        pin.append(createUIIcon(doc, "chat"));
        pin.addEventListener("click", () => {
          if (turnID) {
            close();
            void manager.openTurnNotification({ context, threadID, turnID, fromMargin: true }).catch(report);
          }
          else if (selection === active?.branch.selection) close();
          else void open(reader, selection, threadID).catch(report);
        });
        doc.documentElement.append(pin, mark);
        pins.set(pin, { selection, mark });
      }
      layout();
    }

    function close() {
      if (!active) return;
      active.view.closePopovers();
      active.view.reading?.reset();
      active.view.closeImagePreview?.();
      active.host.hidden = true;
      active = null;
      resize.disconnect();
      updatePins();
    }

    function discard(slot) {
      if (active === slot) close();
      slots.delete(slot.branch.id);
      if (!slot.view.destroyed) manager.destroyView(slot.host);
      slot.host.remove();
    }

    function follow(source) {
      if (reader === source) return;
      close();
      geometry?.dispose();
      context = null;
      reader = source;
      geometry = source && modules.Anchors.watch(source, doc, layout);
      updatePins();
    }

    async function sync() {
      if (disposed || manager.reconfiguring || manager.shuttingDown) return;
      const source = selected();
      if (source === reader && context) { layout(); return; }
      follow(source);
      if (!source) return;
      const next = await resolveItemContext(itemFor(source), "reader");
      if (reader !== source || disposed) return;
      context = next;
      manager.ensureStyles(doc);
      updatePins();
    }

    function changeMode(slot, side) {
      if (slot !== active) return;
      const { host, dock, dismiss, view } = slot;
      host.dataset.mode = side ? "side" : "float";
      dock.title = side ? (zh ? "移回原文旁" : "Float beside passage") : (zh ? "移到右栏" : "Move to sidebar");
      dock.setAttribute("aria-label", dock.title);
      dock.replaceChildren(createUIIcon(doc, side ? "float" : "panel"));
      dismiss.title = side ? (zh ? "返回主对话" : "Return to main chat") : (zh ? "关闭" : "Close");
      dismiss.setAttribute("aria-label", dismiss.title);
      dismiss.replaceChildren(createUIIcon(doc, side ? "back" : "close"));
      resize.disconnect();
      const panel = side && sidePanel();
      if (panel) resize.observe(panel);
      if (!side && view.elements.composer) resize.observe(view.elements.composer);
      layout();
      view.resizeComposer();
      if (!view.elements.input.disabled) view.elements.input.focus({ preventScroll: true });
    }

    function mount(source, selection, id, threadID) {
      const host = create(doc, "div", "vso-branch-host");
      host.hidden = true;
      doc.documentElement.append(host);
      const branch = {
        id, threadID, selection,
        bind(paper, nextID) {
          branch.threadID = nextID;
          manager.paperIndex.record(paper, nextID, selection);
          if (!disposed) updatePins();
        },
        locate: () => selection.source
          ? view.openReference(selection.source).catch(error => view.showError(error))
          : view.openPdfReference({ ...selection, quote: selection.text }, selection.attachmentID),
      };
      const view = new SidebarView(manager, { doc, body: host, item: itemFor(source), tabType: "reader", branch });
      manager.views.set(host, view);
      const { topbar, input } = view.elements;
      setL10n(input, selection.region ? "zotero-verso-region-input"
        : selection.source ? "zotero-verso-follow-up-input" : "zotero-verso-branch-input");
      const title = create(doc, "button", "vso-branch-title");
      const page = selection.pageLabel || selection.pageNumber;
      const type = selection.region ? (zh ? "截图" : "Region") : (zh ? "选段" : "Passage");
      title.textContent = selection.source ? (zh ? "追问回答" : "Follow-up")
        : page ? (zh ? "第 " + page + " 页 · " : "Page " + page + " · ") + type : type;
      title.title = selection.text;
      title.addEventListener("click", branch.locate);
      const dock = create(doc, "button", "vso-icon-button vso-branch-dock");
      const dismiss = create(doc, "button", "vso-icon-button vso-branch-close");
      const slot = { host, view, branch, dock, dismiss, tabID: source.tabID };
      topbar.replaceChildren(title, dock, dismiss);
      branch.layout = layout;
      branch.cancelCrop = () => {
        if (active !== slot || !selection.region || branch.threadID || manager.preparationFor(view)) return;
        const hasDraft = input.value.trim() || view.references.length || view.images.length > 1;
        if (hasDraft && !win.confirm(zh ? "放弃这张截图和未发送的问题？" : "Discard this crop and its unsent question?")) return;
        discard(slot);
        updatePins();
      };
      let drag;
      topbar.addEventListener("pointerdown", event => {
        if (event.button || host.dataset.mode !== "float" || event.target.closest("button")) return;
        event.preventDefault();
        const rect = host.getBoundingClientRect();
        drag = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        topbar.setPointerCapture(event.pointerId);
      });
      topbar.addEventListener("pointermove", event => {
        if (!drag || active !== slot) return;
        slot.offset = { x: event.clientX - drag.x, y: event.clientY - drag.y };
        layout();
      });
      topbar.addEventListener("lostpointercapture", () => { drag = null; });
      dismiss.addEventListener("click", close);
      dock.addEventListener("click", () => toggleDock().catch(report));
      async function toggleDock() {
        if (host.dataset.mode === "side") changeMode(slot, false);
        else await dockInReader(slot);
      }
      host.addEventListener("keydown", event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      });
      return slot;
    }

    async function dockInReader(slot) {
      if (!sidePanel()) {
        await manager.revealReaderPane(reader);
        // Zotero mounts the previously collapsed reader pane on a later paint.
        for (let i = 0; i < 60 && active === slot && !sidePanel(); i++) {
          await new Promise(resolve => win.requestAnimationFrame(resolve));
        }
      }
      if (active !== slot) return;
      const side = Boolean(sidePanel());
      slot.host.hidden = false;
      changeMode(slot, side);
    }

    async function open(source, selection, threadID = "") {
      const ticket = ++generation;
      const paper = await resolveItemContext(itemFor(source), "reader");
      if (disposed || ticket !== generation || manager.reconfiguring || manager.shuttingDown ||
          source.tabID !== win.Zotero_Tabs.selectedID || paper.attachmentID !== selection.attachmentID) return;
      const key = modules.PaperIndex.key(selection);
      if (!key) return;
      const rows = manager.paperIndex.rows(paper);
      const saved = rows.find(row => (!threadID || row.threadID === threadID) &&
        row.selection && modules.PaperIndex.key(row.selection) === key);
      if (threadID && !saved) return;
      follow(source);
      close();
      context = paper;
      manager.ensureStyles(doc);
      const id = "passage:" + key;
      let slot = slots.get(id);
      if (slot && slot.branch.threadID !== (saved?.threadID || "")) {
        discard(slot);
        slot = null;
      }
      if (!slot) slot = mount(source, selection, id, saved?.threadID || "");
      slots.delete(id);
      slots.set(id, slot);
      active = slot;
      slot.offset = null;
      updatePins();
      await dockInReader(slot);
      if (active !== slot) return;
      if (threadID && !selection.source && !geometry.locate(selection)) void slot.branch.locate();
      // Keep unsent drafts and running turns, release older idle transcript DOMs.
      for (const other of slots.values()) {
        if (slots.size <= 6) break;
        const v = other.view;
        if (other !== slot && !v.running && !manager.preparationFor(v) && !v.elements.input.value && !v.images.length && !v.references?.length) discard(other);
      }
      await slot.view.initialize();
      if (active === slot) {
        slot.view.resizeComposer();
        layout();
        slot.view.elements.input.focus({ preventScroll: true });
        return slot.view;
      }
    }

    function clear() {
      generation++;
      for (const slot of slots.values()) discard(slot);
      follow(null);
    }
    function navigate(event) {
      const pane = event.target.closest?.("item-pane-sidenav [data-pane]");
      if (pane && pane.dataset.pane !== manager.paneID) close();
    }
    doc.addEventListener("click", navigate, true);
    const observer = global.Zotero.Notifier.registerObserver({
      notify(action, _type, ids) {
        if (action === "close") {
          for (const slot of slots.values()) if (ids.includes(slot.tabID)) discard(slot);
        }
        if (["select", "load", "close"].includes(action)) {
          if (reader?.tabID !== win.Zotero_Tabs.selectedID) follow(null);
          win.requestAnimationFrame(() => sync().catch(report));
        }
      },
    }, ["tab"], "verso-discussions");
    sync().catch(report);
    return {
      open, close, sync, clear, updatePins,
      remove(threadID) {
        for (const slot of slots.values()) if (slot.branch.threadID === threadID) discard(slot);
        updatePins();
      },
      dispose() {
        disposed = true;
        clear();
        resize.disconnect();
        global.Zotero.Notifier.unregisterObserver(observer);
        doc.removeEventListener("click", navigate, true);
      },
    };
  }

  modules.Discussions = { attach };
})(typeof globalThis !== "undefined" ? globalThis : this);
