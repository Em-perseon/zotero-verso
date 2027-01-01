const test = require("node:test");
const assert = require("node:assert/strict");
require("../content/anchors.js");

function box(left, top, width, height) {
  return Object.assign(new EventTarget(), {
    clientWidth: width, clientHeight: height, clientTop: 0, clientLeft: 0,
    getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height }),
  });
}

test("PDF pins account for nested frame offsets, zoom, partial pages, tab visibility and teardown", async () => {
  let frame, observe, draws = 0, zoom = 1;
  const win = Object.assign(new EventTarget(), {
    innerWidth: 1100, innerHeight: 800, Zotero_Tabs: { selectedID: "one" },
    requestAnimationFrame(fn) { assert.ok(!frame); frame = fn; return 1; },
    cancelAnimationFrame() { frame = null; },
    ResizeObserver: class {
      constructor(fn) { observe = fn; }
      observe() {}
      disconnect() { observe = null; }
    },
  });
  const doc = { defaultView: win };
  const pages = [0, 1].map(i => ({
    div: box(22, 40 + i * 802, 610, 800),
    viewport: { convertToViewportPoint: (x, y) => [x * zoom, (800 - y) * zoom] },
  }));
  const viewer = { container: box(4, 8, 660, 400), getPageView: i => pages[i], pagesCount: 2 };
  const inner = Object.assign(new EventTarget(), { PDFViewerApplication: { pdfViewer: viewer } });
  const reader = {
    tabID: "one", _iframe: Object.assign(box(25, 40, 720, 500), { ownerDocument: doc }),
    _internalReader: { _primaryView: { _iframeWindow: inner, _iframe: box(15, 30, 680, 480) } },
  };
  const selected = { position: { pageIndex: 0, rects: [[40, 754, 150, 765], [43, 736, 122, 750]] } };
  const anchor = global.VersoModules.Anchors.watch(reader, doc, () => draws++);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(anchor.bounds(), { left: 44, right: 704, top: 78, bottom: 478 });
  assert.deepEqual(anchor.locate(selected), { left: 102, top: 145, right: 212, bottom: 174, marginX: 75,
    lines: [{ left: 102, top: 145, right: 212, bottom: 156 }, { left: 105, top: 160, right: 184, bottom: 174 }],
  });
  const rightColumn = { position: { pageIndex: 0, rects: [[350, 761, 571, 770]] } };
  assert.equal(anchor.locate(rightColumn).marginX, 659);
  pages[0].div = box(22, -561, 610, 800);
  pages[1].div = box(22, 241, 610, 800);
  assert.deepEqual(anchor.locate({ position: { pageIndex: 0, rects: [[40, 20, 510, 32]],
    nextPageRects: [[40, 754, 150, 765]] } }).lines, [
    {left: 102, top: 277, right: 572, bottom: 289}, {left: 102, top: 346, right: 212, bottom: 357},
  ]);
  pages[0].div = box(22, 40, 610, 800);
  pages[1].div = box(22, 842, 610, 800);
  zoom = 2;
  observe();
  viewer.container.dispatchEvent(new Event("scroll"));
  const draw = frame;
  frame = null;
  draw();
  assert.equal(draws, 1);
  assert.equal(anchor.locate(selected).bottom, 238);
  pages[0].div = box(22, -870, 610, 800);
  assert.equal(anchor.locate(selected), null);
  pages[1].div = box(22, -65, 610, 800);
  selected.position.nextPageRects = [[40, 754, 150, 765]];
  assert.deepEqual(anchor.locate(selected), { left: 142, top: 78, right: 362, bottom: 97, marginX: 75,
    lines: [{ left: 142, top: 78, right: 362, bottom: 97 }],
  });
  win.Zotero_Tabs.selectedID = "two";
  assert.equal(anchor.bounds(), null);
  win.Zotero_Tabs.selectedID = "one";
  observe();
  anchor.dispose();
  assert.equal(observe, null);
  win.dispatchEvent(new Event("resize"));
  assert.equal(frame, null);
  assert.equal(anchor.locate(selected), null);
});
