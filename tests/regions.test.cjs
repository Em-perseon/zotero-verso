const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../content/anchors.js");
require("../content/regions.js");
const { Regions } = global.VersoModules;

function fixture({ rotation = 0, slow = false, width = 700, height = 900, scale = 2 } = {}) {
  const frames = new Set();
  const win = Object.assign(new EventTarget(), {
    innerWidth: 1200, innerHeight: 950, Zotero_Tabs: { selectedID: 1 },
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); },
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  function frame() {
    for (const cb of Array.from(frames)) {
      frames.delete(cb);
      cb();
    }
  }
  let cover = null;
  const doc = {
    defaultView: win,
    createElementNS: () => Object.assign(new EventTarget(), {
      style: {}, setAttribute() {}, append(...nodes) { this.children = nodes; },
      focus() {}, remove() { if (cover === this) cover = null; },
    }),
    documentElement: { append(node) { cover = node; } },
  };
  function box(left, top, clientWidth, clientHeight) {
    return Object.assign(new EventTarget(), {
      ownerDocument: doc, clientLeft: 1, clientTop: 1, clientWidth, clientHeight,
      getBoundingClientRect: () => ({ left, top }),
    });
  }
  const div = Object.assign(box(20, -35, 700, 900), { dataset: { pageNumber: "4" } });
  const page = {
    div, viewport: {
      rotation, width, height, scale,
      convertToPdfPoint: (x, y) => rotation === 90 ? [y / scale, x / scale] : [x / scale, (height - y) / scale],
    },
  };
  const viewer = { container: box(3, 7, 760, 670), getPageView: i => i === 3 ? page : null };
  const calls = [];
  const render = Promise.withResolvers();
  let cancelled = false;
  const pdfDocument = {};
  page.pdfPage = {
    getViewport: args => args,
    render({ viewport, canvasContext, annotationMode }) {
      calls.push({ viewport, annotationMode, width: canvasContext.canvas.width, height: canvasContext.canvas.height });
      return {
        promise: slow ? render.promise : Promise.resolve(),
        cancel() { cancelled = true; render.reject(new Error("cancelled")); },
      };
    },
  };
  const canvas = {
    getContext: () => ({ canvas }),
    toDataURL: () => "data:image/png;base64,YWJjZA==",
  };
  const inner = Object.assign(new EventTarget(), {
    PDFViewerApplication: { pdfViewer: viewer, pdfDocument },
    document: {
      elementFromPoint: (x, y) => x > 20 && x < 721 && y > -35 && y < 866 ? { closest: () => div } : null,
      createElement: type => { assert.equal(type, "canvas"); return canvas; },
    },
  });
  const pdf = { _iframeWindow: inner, _iframe: box(10, 12, 790, 740), _pageLabels: ["i", "ii", "1", "2"] };
  const reader = { _iframe: box(20, 40, 840, 800), _internalReader: { _primaryView: pdf }, itemID: 42, tabID: 1 };
  global.Zotero = { Reader: { getByTabID: () => reader } };
  const view = { context: { attachmentID: 42 }, doc, manager: { locale: "zh-CN" } };
  const drag = (type, x, y) => cover.dispatchEvent(Object.assign(new Event(type), {
    pointerId: 3, button: 0, clientX: x, clientY: y,
  }));
  const start = () => drag("pointerdown", 253, 220);
  const finish = () => drag("pointerup", 133, 120);
  return {
    win, view, canvas, calls, frame, drag, start, finish, inner, page, viewer,
    get overlay() { return cover; }, get cancelled() { return cancelled; },
    released() { assert.equal(cover, null); assert.equal(frames.size, 0); },
  };
}

test("reverse drag on a rotated, partially scrolled page yields a PDF-space anchor and only the selected image", async () => {
  const f = fixture({ rotation: 90 });
  const pending = Regions.capture(f.view);
  assert.equal(f.overlay.style.left, "36px");
  assert.equal(f.overlay.style.top, "62px");
  f.start();
  f.drag("pointermove", 133, 120);
  assert.deepEqual(f.overlay.children[1].style, { left: "97px", top: "58px", width: "120px", height: "100px" });
  f.finish();
  const { image, selection } = await pending;
  assert.deepEqual(selection, {
    attachmentID: 42, pageNumber: 4, pageLabel: "2", region: true, text: "框选区域 · 第 2 页",
    position: { pageIndex: 3, rects: [[50, 40, 100, 100]] },
  });
  assert.deepEqual(f.calls, [{
    width: 240, height: 200, annotationMode: 0,
    viewport: { scale: 4, rotation: 90, offsetX: -160, offsetY: -200 },
  }]);
  assert.equal(image.size, 4);
  assert.equal(image.url, "data:image/png;base64,YWJjZA==");
  assert.equal(image.type, "image/png");
  assert.equal(f.canvas.width, 0);
  f.released();
});

test("drag is clipped to both page and visible PDF bounds and canvas is capped", async () => {
  const f = fixture({ scale: 0.25 });
  const pending = Regions.capture(f.view);
  f.start();
  f.drag("pointerup", 1100, 900);
  const { selection } = await pending;
  assert.deepEqual(selection.position.rects, [[800, 752, 2800, 2800]]);
  assert.equal(f.calls[0].height, 2048);
  assert.ok(f.calls[0].width <= 2048);
  f.released();
});

test("Escape, tab switching, destruction, tiny clicks and viewport changes leave no draft or renderer", async () => {
  for (const cancel of [
    f => f.win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" })),
    f => { f.win.Zotero_Tabs.selectedID++; f.frame(); },
    f => { f.view.destroyed = true; f.frame(); },
    f => f.drag("pointerup", 254, 222),
    f => { f.page.viewport = { ...f.page.viewport, scale: 4 }; f.finish(); },
    f => { f.page.div.getBoundingClientRect = () => ({ left: 20, top: -85 }); f.finish(); },
    f => { f.finish(); Regions.cancel(f.view); },
  ]) {
    const f = fixture();
    const pending = Regions.capture(f.view);
    f.start();
    cancel(f);
    assert.equal(await pending, null);
    assert.deepEqual(f.calls, []);
    f.released();
  }
});

test("invalid PDF and image export errors are reported without leaving an overlay or canvas", async () => {
  const f = fixture();
  f.view.context.attachmentID = 17;
  await assert.rejects(Regions.capture(f.view), /PDF/);
  f.released();
  f.view.context.attachmentID = 42;
  f.canvas.toDataURL = () => "data:,";
  const pending = Regions.capture(f.view);
  f.start();
  f.finish();
  await assert.rejects(pending, /PDF crop failed/);
  assert.equal(f.canvas.width, 0);
  f.released();
});

test("a replaced document during rendering cancels the task and releases the image", async () => {
  const f = fixture({ slow: true });
  const pending = Regions.capture(f.view);
  f.start();
  f.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  f.inner.PDFViewerApplication.pdfDocument = {};
  f.frame();
  assert.equal(await pending, null);
  assert.equal(f.cancelled, true);
  assert.equal(f.canvas.height, 0);
  f.released();
});

test("another capture cancels the prior one and explicitly cancelling the wrong view has no effect", async () => {
  const f = fixture();
  const a = Regions.capture(f.view), b = Regions.capture(f.view);
  assert.equal(await a, null);
  Regions.cancel({ ...f.view });
  assert.ok(f.overlay);
  Regions.cancel(f.view);
  assert.equal(await b, null);
  f.released();
});
