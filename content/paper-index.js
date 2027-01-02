(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const paper = context => typeof context === "string" ? context.trim() : modules.Protocol.paperContextKey(context);

  function rectangles(value) {
    if (!Array.isArray(value)) return [];
    return Array.from(value, rect => Array.isArray(rect) ? Array.from(rect) : [])
      .filter(rect => rect.length === 4 && rect.every(Number.isFinite));
  }

  function passage(value) {
    const text = typeof value?.text === "string" ? value.text.trim() : "";
    const attachmentID = Number(value?.attachmentID);
    if (!text || !Number.isSafeInteger(attachmentID) || attachmentID <= 0) return null;
    const pageIndex = value.position?.pageIndex;
    const rects = rectangles(value.position?.rects);
    const row = {
      attachmentID, text, pageLabel: String(value.pageLabel || ""),
      pageNumber: Number.isSafeInteger(value.pageNumber) && value.pageNumber > 0 ? value.pageNumber : null,
    };
    if (value.source) {
      const source = modules.Reading?.normalize(value.source);
      return source?.kind === "answer" ? { ...row, text: source.text, source } : null;
    }
    if (value.region) row.region = true;
    if (Number.isSafeInteger(pageIndex) && pageIndex >= 0 && rects.length) {
      row.pageNumber = pageIndex + 1;
      row.position = { pageIndex, rects };
      const next = rectangles(value.position.nextPageRects);
      if (next.length) row.position.nextPageRects = next;
    }
    return row;
  }

  function key(selection) {
    const s = passage(selection);
    if (s?.source) return JSON.stringify([s.attachmentID, modules.Reading.key(s.source)]);
    return s ? JSON.stringify([s.attachmentID, s.pageNumber || s.pageLabel, s.position, s.text]) : "";
  }

  // Main conversations can contain several separate questions about the same PDF.
  function quotes(values) {
    const result = [];
    for (const row of Array.isArray(values) ? values : []) {
      if (row?.selection?.source) continue;
      const selection = passage(row?.selection);
      if (typeof row?.turnID === "string" && row.turnID && selection?.position) {
        result.push({ turnID: row.turnID, selection });
      }
    }
    return result;
  }

  function create(manager) {
    let homes = new Map(), path, directory, loading, dirty = false;
    let writes = Promise.resolve();
    function current() {
      const home = String(manager.getPreference("codexHome") || "").trim();
      if (!homes.has(home)) homes.set(home, new Map());
      return homes.get(home);
    }

    async function read() {
      try {
        directory = global.PathUtils.join(global.Zotero.DataDirectory.dir, "verso");
        const file = global.PathUtils.join(directory, "paper-chats.json");
        if (await global.IOUtils.exists(file)) {
          const data = await global.IOUtils.readJSON(file);
          if (data?.version !== 1 || !Array.isArray(data.rows)) throw new Error("Unknown paper index format");
          const loaded = new Map();
          for (const { home, paperKey, threadID, selection, references } of data.rows) {
            const anchor = passage(selection);
            if (typeof home !== "string" || typeof threadID !== "string" || !threadID ||
              typeof paperKey !== "string" || !paperKey || (selection !== null && !anchor)) {
              throw new Error("Invalid paper index entry");
            }
            if (!loaded.has(home)) loaded.set(home, new Map());
            if (loaded.get(home).has(threadID)) throw new Error("Duplicate paper index entry");
            loaded.get(home).set(threadID, { paperKey, threadID, selection: anchor, references: quotes(references) });
          }
          homes = loaded;
        }
        path = file;
      }
      catch (error) {
        manager.log("Could not read paper conversations. Keeping updates in memory.", error);
      }
    }

    function save() {
      if (!path) return;
      dirty = true;
      writes = writes.then(async () => {
        if (!dirty) return;
        await global.IOUtils.makeDirectory(directory, { createAncestors: true, permissions: 0o700 });
        const rows = [];
        for (const [home, index] of homes) {
          for (const row of index.values()) rows.push({ home, ...row });
        }
        dirty = false;
        await global.IOUtils.writeJSON(path, { version: 1, rows }, { tmpPath: path + ".tmp", flush: true });
      }).catch(error => {
        dirty = true;
        manager.log("Could not save paper conversations", error);
      });
    }

    return {
      load: () => loading ||= read(),
      flush() {
        if (dirty) save();
        return writes;
      },
      record(context, threadID, selection = null) {
        const paperKey = paper(context);
        if (!paperKey || typeof threadID !== "string" || !threadID) return;
        const index = current();
        const previous = index.get(threadID);
        if (previous && previous.paperKey !== paperKey) return;
        const anchor = previous?.selection || passage(selection);
        if (selection && !anchor) return;
        index.delete(threadID);
        index.set(threadID, { paperKey, threadID, selection: anchor, references: previous?.references || [] });
        save();
      },
      recordQuotes(context, threadID, messages) {
        const row = current().get(threadID);
        if (!row || row.selection || row.paperKey !== paper(context)) return false;
        const incoming = quotes(messages.flatMap(({ turnID, selections }) =>
          (selections || []).map(selection => ({ turnID, selection }))));
        if (!incoming.length) return false;
        const known = new Set(row.references.map(ref => ref.turnID));
        const added = incoming.filter(ref => !known.has(ref.turnID));
        if (!added.length) return false;
        row.references.push(...added);
        save();
        return true;
      },
      forgetTurn(threadID, turnID) {
        const row = current().get(threadID);
        if (!row?.references.some(ref => ref.turnID === turnID)) return false;
        row.references = row.references.filter(ref => ref.turnID !== turnID);
        save();
        return true;
      },
      entries: () => current().values(),
      rows(context) {
        const paperKey = paper(context);
        return Array.from(current().values()).filter(row => row.paperKey === paperKey).reverse();
      },
      get: threadID => current().get(threadID),
      remove(threadID) {
        if (current().delete(threadID)) save();
      },
    };
  }

  modules.PaperIndex = { create, key, passage };
})(typeof globalThis !== "undefined" ? globalThis : this);
