(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const active = new WeakMap();
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  function pageAt(reader, pdf, clientX, clientY) {
    const outer = reader._iframe;
    const frame = pdf._iframe;
    const a = outer.getBoundingClientRect(), b = frame.getBoundingClientRect();
    const x = a.left + outer.clientLeft + b.left + frame.clientLeft;
    const y = a.top + outer.clientTop + b.top + frame.clientTop;
    const win = pdf._iframeWindow;
    const node = win.document.elementFromPoint(clientX - x, clientY - y);
    const div = node?.closest(".page[data-page-number]");
    if (!div) return null;
    const index = Number(div.dataset.pageNumber) - 1;
    const page = win.PDFViewerApplication.pdfViewer.getPageView(index);
    if (page?.div !== div || !page.viewport || !div.clientWidth || !div.clientHeight) return null;
    const rect = div.getBoundingClientRect();
    const left = x + rect.left + div.clientLeft, top = y + rect.top + div.clientTop;
    const right = left + div.clientWidth, bottom = top + div.clientHeight;
    if (clientX < left || clientY < top || clientX >= right || clientY >= bottom) return null;
    return { index, viewport: page.viewport, left, top, right, bottom };
  }

  async function crop(session, drag, box, zh) {
    const { index, viewport } = drag;
    const frame = session.pdf._iframeWindow;
    const page = frame.PDFViewerApplication.pdfViewer.getPageView(index)?.pdfPage;
    if (!page) throw new Error(zh ? "请等待 PDF 页面加载。" : "Wait for the PDF page to load.");
    const utils = global.Cu || global.Components?.utils;
    const options = value => utils?.cloneInto ? utils.cloneInto(value, frame) : value;
    if (!session.current()) return null;
    const sx = viewport.width / (drag.right - drag.left);
    const sy = viewport.height / (drag.bottom - drag.top);
    const x = (box.left - drag.left) * sx, y = (box.top - drag.top) * sy;
    const w = box.width * sx, h = box.height * sy;
    const [x1, y1] = viewport.convertToPdfPoint(x, y);
    const [x2, y2] = viewport.convertToPdfPoint(x + w, y + h);
    const rects = [[Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]];
    // Keep small type legible at low zoom while bounding the longest side.
    const ratio = Math.min(Math.max(2, 3 / viewport.scale), 2048 / Math.max(w, h));
    const canvas = session.pdf._iframeWindow.document.createElement("canvas");
    canvas.width = Math.min(2048, Math.ceil(w * ratio));
    canvas.height = Math.min(2048, Math.ceil(h * ratio));
    try {
      const canvasContext = canvas.getContext("2d", { alpha: false });
      canvasContext.skipBlender = true;
      // PDF.js reads options in the reader's compartment, with its own canvas and viewport.
      const renderOptions = options({ annotationMode: 0 });
      renderOptions.canvasContext = canvasContext;
      renderOptions.viewport = page.getViewport(options({
        scale: viewport.scale * ratio, rotation: viewport.rotation,
        offsetX: -x * ratio, offsetY: -y * ratio,
      }));
      session.render = page.render(renderOptions);
      await session.render.promise;
      if (!session.current()) return null;
      const url = canvas.toDataURL("image/png");
      if (!url.startsWith("data:image/png;base64,")) throw new Error("PDF crop failed");
      const pageNumber = index + 1;
      const pageLabel = String(session.pdf._pageLabels?.[index] || pageNumber);
      return {
        selection: {
          region: true, attachmentID: session.attachmentID, pageNumber, pageLabel,
          text: zh ? "框选区域 · 第 " + pageLabel + " 页" : "Selected area · p. " + pageLabel,
          position: { pageIndex: index, rects },
        },
        image: {
          id: global.crypto?.randomUUID?.() || "region-" + Date.now(),
          name: "region-p" + pageNumber + ".png", type: "image/png", detail: "auto", url,
          size: Math.floor((url.replace(/=+$/, "").length - url.indexOf(",") - 1) * 3 / 4),
        },
      };
    }
    finally {
      session.render = null;
      canvas.width = canvas.height = 0;
    }
  }

  function cancel(view) {
    const session = active.get(view.doc.defaultView);
    if (session?.view === view) session.stop();
  }

  async function capture(view) {
    const doc = view.doc, win = doc.defaultView;
    active.get(win)?.stop();
    const zh = view.manager.locale.startsWith("zh");
    const tab = win.Zotero_Tabs?.selectedID;
    const reader = global.Zotero.Reader.getByTabID(tab);
    const pdf = reader?._internalReader?._primaryView;
    const document = pdf?._iframeWindow?.PDFViewerApplication?.pdfDocument;
    const attachmentID = view.context?.attachmentID, epoch = view.contextEpoch;
    if (!document || !attachmentID || reader.itemID !== attachmentID) {
      throw new Error(zh ? "请先打开 PDF。" : "Open a PDF first.");
    }
    const create = () => doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    const cover = create(), outline = create(), hint = create();
    cover.className = "vso-region-cover";
    cover.tabIndex = 0;
    hint.className = "vso-region-hint";
    hint.textContent = zh ? "拖动框选图表或公式 · Esc 取消" : "Drag over a figure or equation · Esc to cancel";
    cover.setAttribute("aria-label", hint.textContent);
    outline.className = "vso-region-outline";
    outline.hidden = true;
    cover.append(hint, outline);
    const { promise, resolve, reject } = Promise.withResolvers();
    let frame, drag, bounds, busy = false;
    const session = { view, pdf, document, attachmentID, current, stop };
    function current() {
      return active.get(win) === session && !view.destroyed && !view.manager.reconfiguring &&
        view.contextEpoch === epoch && view.context?.attachmentID === attachmentID &&
        tab === win.Zotero_Tabs.selectedID && !reader._isTabClosed &&
        pdf._iframeWindow?.PDFViewerApplication?.pdfDocument === document;
    }
    function stop() {
      if (active.get(win) !== session) return;
      active.delete(win);
      resolve(null);
      session.render?.cancel();
    }
    function watch() {
      if (!current()) return stop();
      frame = win.requestAnimationFrame(watch);
    }
    function layout() {
      bounds = geometry.bounds();
      if (!bounds) return stop();
      Object.assign(cover.style, {
        left: bounds.left + "px", top: bounds.top + "px",
        width: bounds.right - bounds.left + "px", height: bounds.bottom - bounds.top + "px",
      });
    }
    function key(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    }
    function outside(event) {
      if (!cover.contains(event.target)) stop();
    }
    cover.addEventListener("pointerdown", event => {
      if (busy || drag || event.button !== 0) return;
      event.preventDefault();
      if (!current()) return stop();
      const page = pageAt(reader, pdf, event.clientX, event.clientY);
      if (!page) return;
      drag = { ...page, x: event.clientX, y: event.clientY, id: event.pointerId };
      if (event.isTrusted) cover.setPointerCapture(event.pointerId);
      hint.hidden = true;
    });
    function move(event) {
      if (!drag || drag.id !== event.pointerId || busy) return null;
      const x = clamp(event.clientX, Math.max(drag.left, bounds.left), Math.min(drag.right, bounds.right));
      const y = clamp(event.clientY, Math.max(drag.top, bounds.top), Math.min(drag.bottom, bounds.bottom));
      const left = Math.min(x, drag.x), top = Math.min(y, drag.y);
      const width = Math.abs(x - drag.x), height = Math.abs(y - drag.y);
      Object.assign(outline.style, {
        left: left - bounds.left + "px", top: top - bounds.top + "px",
        width: width + "px", height: height + "px",
      });
      outline.hidden = false;
      return { left, top, width, height };
    }
    cover.addEventListener("pointermove", move);
    cover.addEventListener("pointercancel", stop);
    cover.addEventListener("pointerup", event => {
      const box = move(event);
      if (!box) return;
      if (box.width < 5 || box.height < 5 || !current()) return stop();
      // Don't attach the wrong region if the page scrolled or changed zoom mid-drag.
      const page = pageAt(reader, pdf, drag.x, drag.y);
      if (!page || page.viewport !== drag.viewport || page.index !== drag.index ||
        page.left !== drag.left || page.top !== drag.top ||
        page.right !== drag.right || page.bottom !== drag.bottom) return stop();
      busy = true;
      cover.style.cursor = "progress";
      Promise.resolve().then(() => current() ? crop(session, drag, box, zh) : null).then(resolve, reject);
    });

    const geometry = modules.Anchors.watch(reader, doc, layout);
    active.set(win, session);
    try {
      doc.documentElement.append(cover);
      layout();
      win.addEventListener("keydown", key, true);
      win.addEventListener("pointerdown", outside, true);
      win.addEventListener("blur", stop);
      win.addEventListener("pagehide", stop);
      cover.focus({ preventScroll: true });
      watch();
      const result = await promise;
      return current() ? result : null;
    }
    finally {
      geometry.dispose();
      win.cancelAnimationFrame(frame);
      win.removeEventListener("keydown", key, true);
      win.removeEventListener("pointerdown", outside, true);
      win.removeEventListener("blur", stop);
      win.removeEventListener("pagehide", stop);
      if (active.get(win) === session) active.delete(win);
      cover.remove();
    }
  }

  modules.Regions = { capture, cancel };
})(typeof globalThis !== "undefined" ? globalThis : this);
