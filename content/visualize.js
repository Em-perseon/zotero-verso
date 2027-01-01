(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const MAX_BYTES = 1024 * 1024;
  const MARKER = "\uE200visualize\uE202";
  const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

  function split(text) {
    if (!text.includes(MARKER)) return [{ kind: "text", text }];
    const parts = [];
    let fence = "", start = 0;
    const append = value => {
      const body = value.replace(/^([\r\n]+)|([\r\n]+)$/gu, "");
      if (body) parts.push({ kind: "text", text: body });
    };
    for (const match of text.matchAll(/^[^\r\n]+/gmu)) {
      const line = match[0];
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
      if (delimiter) {
        if (!fence) fence = delimiter[1];
        else if (fence[0] === delimiter[1][0] && fence.length <= delimiter[1].length && !delimiter[2].trim()) fence = "";
        continue;
      }
      if (fence) continue;
      const token = /^ {0,3}\uE200visualize\uE202([^\uE201]*)\uE201[ \t]*$/u.exec(line);
      if (!token) continue;
      let ref;
      try { ref = JSON.parse(token[1]); } catch (_) { ref = null; }
      append(text.slice(start, match.index));
      parts.push({
        kind: "visual",
        path: typeof ref?.path === "string" ? ref.path : "",
        title: typeof ref?.title === "string" ? ref.title.trim().slice(0, 160) : "",
        wide: ref?.mode === "wide",
      });
      start = match.index + line.length;
    }
    if (!start) return [{ kind: "text", text }];
    append(text.slice(start));
    return parts;
  }

  function checkedPath(root, path, threadID) {
    if (typeof root !== "string" || typeof path !== "string" || path.length > 4096 || typeof threadID !== "string"
        || !/^[a-zA-Z0-9_-]{1,128}$/u.test(threadID)) throw new Error("Invalid context");
    const windows = /^[a-zA-Z]:[\\/]/u.test(root);
    const base = (windows ? root.replaceAll("\\", "/") : root).replace(/\/+$/u, "");
    const file = windows ? path.replaceAll("\\", "/") : path;
    if ((!windows && !/^\/[^/]/u.test(base)) || !file.startsWith(base + "/")
        || /[\x00-\x1f\\]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(file)) throw new Error("Invalid path");
    const parts = file.slice(base.length + 1).split("/");
    const [folder, year, month, day, thread] = parts;
    if (folder !== "visualizations" || !/^\d{4}$/u.test(year) || !/^(0[1-9]|1[0-2])$/u.test(month)
        || !/^(0[1-9]|[12]\d|3[01])$/u.test(day) || thread !== threadID || parts.length < 6
        || parts.some(part => !part || /[:*?"<>|]|[. ]$/u.test(part))
        || !/^.+\.html$/iu.test(parts.at(-1))) throw new Error("Invalid visualization path");
    return parts;
  }

  async function load(path, { root, threadID, readFile }) {
    const parts = checkedPath(root, path, threadID);
    let html;
    if (readFile) {
      html = await readFile(path);
      if (typeof html !== "string" || new TextEncoder().encode(html).length > MAX_BYTES) throw new Error("Invalid HTML");
    } else {
      html = await localText(root, parts, MAX_BYTES);
    }
    if (!html.trim() || html.includes("\0")) throw new Error("Empty or invalid HTML");
    return html;
  }

  function localPath(root, parts, directory = false) {
    let target = root;
    for (let i = -1; i < parts.length; i++) {
      if (i >= 0) target = global.PathUtils.join(target, parts[i]);
      const file = global.Cc["@mozilla.org/file/local;1"].createInstance(global.Ci.nsIFile);
      file.initWithPath(target);
      const folder = directory || i < parts.length - 1;
      if (file.isSymlink() || (folder ? !file.isDirectory() : !file.isFile())) throw new Error("Unsupported file");
    }
    return target;
  }

  async function localText(root, parts, limit) {
    const data = await global.IOUtils.read(localPath(root, parts), { maxBytes: limit + 1 });
    if (data.length > limit) throw new Error("File too large");
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  }

  // Use the installed skill's own chart styles only inside the content sandbox.
  // A reply can never supply a stylesheet location.
  async function installedStyles(root) {
    const cache = localPath(root, ["plugins", "cache", "openai-curated-remote", "visualize"], true);
    const versions = (await global.IOUtils.getChildren(cache))
      .map(path => path.split(/[\\/]/u).pop())
      .filter(name => /^\d+\.\d+\.\d+$/u.test(name))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    if (!versions.length) return "";
    const css = await localText(cache, [versions[0], "skills", "visualize", "assets", "visualize.css"], 256 * 1024);
    return /<\/style|\0/iu.test(css) ? "" : css;
  }

  let stylesheet;
  function chartStyles(root) {
    if (!global.IOUtils?.getChildren) return "";
    if (stylesheet?.root !== root) {
      stylesheet = { root, value: installedStyles(root).catch(() => "") };
    }
    return stylesheet.value;
  }

  // The trusted outer frame's frame-src policy also applies when the chart navigates itself.
  function frameSource(html, styles) {
    const head = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">`;
    const fallback = `
      :root {
        color-scheme:light dark; font:14px/1.5 system-ui; --font-size-base:14px; --radius:10px;
        --background:light-dark(#fff,#202020); --foreground:var(--viz-series-1); --muted:light-dark(#f4f4f4,#2c2c2c);
        --muted-foreground:light-dark(#666,#bbb); --border:light-dark(#ddd,#444);
        --primary:CanvasText; --primary-foreground:Canvas; --secondary:var(--muted); --secondary-foreground:CanvasText;
        --card:var(--background); --card-foreground:var(--foreground); --popover:Canvas; --popover-foreground:CanvasText;
        --accent:var(--muted); --accent-foreground:CanvasText; --ring:var(--viz-series-1); --input:var(--border);
        --viz-series-1:light-dark(#202020,#eee); --viz-series-2:light-dark(#777,#999);
        --viz-series-3:light-dark(#484848,#ccc); --viz-series-4:light-dark(#999,#777);
        --viz-series-5:light-dark(#606060,#aaa); --viz-series-6:#888;
        --color-text-primary:CanvasText; --color-text-secondary:var(--muted-foreground);
        --color-background-primary:Canvas; --color-border-secondary:var(--border);
      }
      body{margin:0;color:var(--foreground);background:var(--background)}
      *{box-sizing:border-box}h1,h2,h3,p{margin:0}h1{font-size:1.3em}h2{font-size:1.2em}h3{font-size:1.1em}
      .text-small{font-size:12px}.text-muted,.text-muted-foreground{color:var(--muted-foreground)}
      .tabular-nums{font-variant-numeric:tabular-nums}canvas,svg,img{max-width:100%}
      .card{border:1px solid var(--border);border-radius:var(--radius);padding:14px}
      input,button,select{font:inherit;max-width:100%;accent-color:var(--viz-series-1)}
      .btn{cursor:pointer;border:1px solid var(--border);border-radius:8px;background:transparent;color:inherit;padding:5px 10px}
      .btn:hover{background:var(--muted)}.btn-primary,.btn[aria-pressed=true],.btn.is-selected{background:var(--primary);color:var(--primary-foreground)}
    `;
    const chart = `${head}<style>${styles || fallback}
      :root{scrollbar-width:none}
      @media (min-height:6000px) { :root { scrollbar-width:thin; } }
      body{display:flow-root;overflow-wrap:anywhere}
      input[type="range"]{margin-inline:0;max-width:100%}
    </style><script>
      (() => {
        addEventListener('securitypolicyviolation', e => {
          if (['script-src-elem','script-src','style-src-elem','img-src','font-src'].includes(e.effectiveDirective)) parent.postMessage('blocked', '*');
        });
        let state = null;
        window.openai = {get widgetState(){return state}, setWidgetState: async next => {state = next}};
        addEventListener('DOMContentLoaded', () => {
          new ResizeObserver(() => parent.postMessage(document.body.getBoundingClientRect().height, '*')).observe(document.body);
        }, {once:true});
        addEventListener('keydown', e => { if (e.key === 'Escape') parent.postMessage('close', '*'); });
        addEventListener('click', e => { if(e.target.closest?.('a')) e.preventDefault(); }, true);
      })();
    </script><body>${html}`;
    return `${head}<style>body{margin:0}iframe{border:0;display:block;width:100%;height:100vh}</style>
      <body><iframe title="Codex" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
      (() => {
        const child = document.querySelector('iframe');
        let port, height, blocked = false;
        addEventListener('message', e => {
          if (!port && e.data === 'verso-connect' && e.ports[0]) {
            port = e.ports[0];
            if (height !== undefined) port.postMessage(height);
            if (blocked) port.postMessage("blocked");
          } else if (e.source === child.contentWindow) {
            if (Number.isFinite(e.data)) height = e.data;
            if (e.data === 'blocked') blocked = true;
            if (e.data === 'close' || e.data === 'blocked' || Number.isFinite(e.data)) port?.postMessage(e.data);
          }
        });
        child.srcdoc = ${JSON.stringify(chart).replaceAll("<", "\\u003c")};
      })();
      </script>`;
  }

  function blockRequests(frame) {
    if (!global.Services?.obs) return () => {};
    const observer = {
      observe(subject) {
        try {
          const channel = subject.QueryInterface(global.Ci.nsIHttpChannel);
          const id = frame.browsingContext?.id;
          let context = channel.loadInfo.frameBrowsingContext || channel.loadInfo.browsingContext;
          while (id && context) {
            if (context.id === id) return channel.cancel(0x804b0002);
            context = context.parent;
          }
        } catch (_) { /* The subject may be unrelated to a browsing context. */ }
      },
    };
    global.Services.obs.addObserver(observer, "http-on-modify-request");
    return () => global.Services.obs.removeObserver(observer, "http-on-modify-request");
  }

  function mount(parent, ref, options) {
    const doc = parent.ownerDocument;
    const win = doc.defaultView;
    const section = doc.createElement("section");
    section.className = "vso-visual";
    section.dataset.wide = String(ref.wide);
    parent.append(section);
    let disposed = false;
    let cleanup = () => {};
    const fail = () => {
      if (disposed) return;
      cleanup();
      const message = doc.createElement("p");
      message.className = "vso-visual-error";
      message.textContent = options.unavailable || "Visualization unavailable.";
      section.replaceChildren(message);
    };
    load(ref.path, options).then(async html => {
      const styles = options.readFile ? "" : await chartStyles(options.root);
      if (disposed) return;
      const toolbar = doc.createElement("div");
      toolbar.className = "vso-visual-toolbar";
      const title = doc.createElement("span");
      title.textContent = ref.title;
      const toggle = doc.createElement("button");
      toggle.type = "button";
      toggle.className = "vso-visual-toggle";
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 18 18");
      svg.setAttribute("aria-hidden", "true");
      const arrows = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      svg.append(arrows);
      toggle.append(svg);
      const expand = active => {
        if (active && section.showPopover) {
          section.setAttribute("popover", "manual");
          try { section.showPopover(); } catch (_) { section.removeAttribute("popover"); }
        } else if (section.hasAttribute("popover")) {
          section.hidePopover();
          section.removeAttribute("popover");
        }
        section.classList.toggle("vso-visual-expanded", active);
        arrows.setAttribute("d", active
          ? "M10 3v5h5m-5 0 5.5-5.5M3 10h5v5m0-5-5.5 5.5"
          : "M10 2.5h5.5V8m0-5.5L10 8M8 15.5H2.5V10m0 5.5L8 10");
        toggle.title = active ? options.collapse || "Collapse" : options.expand || "Expand";
        toggle.setAttribute("aria-label", toggle.title);
        toggle.setAttribute("aria-expanded", String(active));
      };
      expand(false);
      toggle.addEventListener("click", () => expand(!section.classList.contains("vso-visual-expanded")));
      section.addEventListener("keydown", e => { if (e.key === "Escape") expand(false); });
      toolbar.append(title, toggle);

      const frame = doc.createElement("iframe");
      frame.className = "vso-visual-frame";
      frame.title = ref.title || "Codex";
      frame.setAttribute("type", "content");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("referrerpolicy", "no-referrer");
      const ports = new win.MessageChannel();
      const unblock = blockRequests(frame);
      const timer = win.setTimeout(fail, 10000);
      cleanup = () => {
        cleanup = () => {};
        win.clearTimeout(timer);
        ports.port1.close();
        ports.port2.close();
        frame.remove();
        unblock();
        expand(false);
      };
      ports.port1.onmessage = ({ data }) => {
        if (disposed) return;
        if (data === "close") expand(false);
        else if (data === "blocked" && !section.querySelector(".vso-visual-error")) {
          const warning = doc.createElement("p");
          warning.className = "vso-visual-error";
          warning.textContent = options.blocked || "Some external resources were blocked.";
          section.append(warning);
        }
        else if (Number.isFinite(data)) {
          win.clearTimeout(timer);
          frame.dataset.ready = "true";
          frame.style.height = Math.min(6000, Math.max(48, Math.ceil(data))) + "px";
        }
      };
      const connect = () => {
        if (disposed || frame.contentDocument?.URL === "about:blank") return;
        frame.removeEventListener("load", connect, true);
        frame.contentWindow?.postMessage("verso-connect", "*", [ports.port2]);
      };
      frame.addEventListener("load", connect, true);
      frame.srcdoc = frameSource(html, styles);
      section.append(toolbar, frame);
    }).catch(fail);
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        cleanup();
        section.remove();
      },
    };
  }

  modules.Visualize = { split, mount };
})(globalThis);
