(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};

  function intersect(a, b) {
    const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
    const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
    return right > left && bottom > top ? { left, top, right, bottom } : null;
  }

  // Nested browser, PDF iframe and scroller all report local CSS pixels.
  function clientBox(element, origin) {
    const rect = element.getBoundingClientRect();
    const left = origin.left + rect.left + element.clientLeft;
    const top = origin.top + rect.top + element.clientTop;
    return { left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
  }

  function pageAnchor({ viewer, frame, clip }, index, rects, lines) {
    if (!rects?.length || index < 0 || index >= viewer.pagesCount) return null;
    const page = viewer.getPageView(index);
    if (!page?.div || !page.viewport) return null;
    const rect = page.div.getBoundingClientRect();
    const left = frame.left + rect.left + page.div.clientLeft;
    const top = frame.top + rect.top + page.div.clientTop;
    const right = left + page.div.clientWidth, bottom = top + page.div.clientHeight;
    const visible = intersect(clip, { left, right, top, bottom });
    if (!visible) return null;

    // Clip individual lines before union so an offscreen passage leaves no pin.
    let result = null;
    for (const line of rects) {
      if (line?.length !== 4 || !line.every(Number.isFinite)) continue;
      const [x1, y1] = page.viewport.convertToViewportPoint(line[0], line[1]);
      const [x2, y2] = page.viewport.convertToViewportPoint(line[2], line[3]);
      const box = intersect(visible, {
        left: left + Math.min(x1, x2), right: left + Math.max(x1, x2),
        top: top + Math.min(y1, y2), bottom: top + Math.max(y1, y2),
      });
      if (!box) continue;
      lines.push(box);
      if (!result) result = { ...box };
      else {
        result.left = Math.min(result.left, box.left);
        result.right = Math.max(result.right, box.right);
        result.top = Math.min(result.top, box.top);
        result.bottom = Math.max(result.bottom, box.bottom);
      }
    }
    if (!result) return null;
    // Use the page (not the clipped screen) to determine a quote's column.
    const useLeft = result.left - left <= right - result.right;
    result.marginX = useLeft ? visible.left + 13 : visible.right - 13;
    return result;
  }

  function watch(reader, doc, onLayout) {
    const win = doc.defaultView;
    let disposed = false, pending = null;
    const cleanup = [];
    function changed() {
      if (disposed || pending !== null) return;
      pending = win.requestAnimationFrame(() => {
        pending = null;
        if (!disposed) onLayout();
      });
    }
    function geometry() {
      if (disposed || (reader.tabID && win.Zotero_Tabs && win.Zotero_Tabs.selectedID !== reader.tabID)) return null;
      try {
        const view = reader._internalReader?._primaryView;
        const viewer = view?._iframeWindow?.PDFViewerApplication?.pdfViewer;
        if (!viewer?.container || !view._iframe || reader._iframe?.ownerDocument !== doc) return null;
        const screen = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
        const outer = clientBox(reader._iframe, screen);
        const frame = clientBox(view._iframe, outer);
        const container = clientBox(viewer.container, frame);
        let clip = intersect(screen, outer);
        if (clip) clip = intersect(clip, frame);
        if (clip) clip = intersect(clip, container);
        return clip && { viewer, frame, clip };
      }
      catch (_) { return null; } // Reader tab closed while its document was unloading.
    }

    async function subscribe() {
      await reader._initPromise;
      if (disposed) return;
      const view = reader._internalReader?._primaryView;
      await view?.initializedPromise;
      if (disposed || !view?._iframeWindow) return;
      const viewer = view._iframeWindow.PDFViewerApplication?.pdfViewer;
      if (!viewer?.container) return;
      for (const [target, name] of [[win, "resize"], [view._iframeWindow, "resize"], [viewer.container, "scroll"]]) {
        target.addEventListener(name, changed);
        cleanup.push(() => target.removeEventListener(name, changed));
      }
      const observer = new win.ResizeObserver(changed);
      cleanup.push(() => observer.disconnect());
      for (const node of [reader._iframe, view._iframe, viewer.container, viewer.viewer]) {
        if (node) observer.observe(node);
      }
      viewer.pagesPromise?.then(changed, changed);
      changed();
    }
    subscribe().catch(changed);
    return {
      bounds: () => geometry()?.clip || null,
      locate(selection) {
        const p = selection?.position;
        if (!Number.isInteger(p?.pageIndex)) return null;
        const g = geometry();
        if (!g) return null;
        const lines = [];
        const first = pageAnchor(g, p.pageIndex, p.rects, lines);
        const next = pageAnchor(g, p.pageIndex + 1, p.nextPageRects, lines);
        const anchor = first || next;
        return anchor && { ...anchor, lines };
      },
      dispose() {
        disposed = true;
        if (pending !== null) win.cancelAnimationFrame(pending);
        for (const stop of cleanup.splice(0)) {
          try { stop(); } catch (_) {} // A subframe may already have gone away.
        }
      },
    };
  }

  modules.Anchors = { watch };
})(typeof globalThis !== "undefined" ? globalThis : this);
