(function (global) {
  "use strict";

  const modules = global.VersoModules = global.VersoModules || {};
  const Protocol = modules.Protocol;
  const HOME = "https://chatgpt.com/";
  const DESKTOP = "codex://threads/";
  const THREAD = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;

  // Keep only a private conversation address. Never retain a prompt, login
  // callback, share token, or parameters from an arbitrary link.
  function conversation(value) {
    if (typeof value !== "string") return "";
    const url = value.trim();
    if (url.startsWith(DESKTOP)) return THREAD.test(url.slice(DESKTOP.length)) ? url : "";
    const match = /^https:\/\/chatgpt\.com\/((?:g\/g-[\w-]+\/)?c\/)([\da-f-]+)\/?(?:[?#].*)?$/u.exec(url);
    return match && THREAD.test(match[2]) ? HOME + match[1] + match[2] : "";
  }

  function desktopURL(id, separateHome) {
    return !separateHome && typeof id === "string" && THREAD.test(id) ? DESKTOP + id : DESKTOP + "new";
  }

  function mount(view, { topbar, workspace, createUIIcon }) {
    const { doc, manager } = view;
    const { root, newThreadButton } = view.elements;
    const localize = modules.Localization.setAttributes;
    const make = (tag, className, parent) => {
      const el = doc.createElement(tag);
      el.className = className;
      if (tag === "button") el.type = "button";
      parent.append(el);
      return el;
    };
    function control(parent, icon, id, onClick) {
      const button = make("button", "vso-icon-button", parent);
      button.append(createUIIcon(doc, icon));
      localize(button, id);
      button.addEventListener("click", onClick);
      return button;
    }
    const paperKey = () => Protocol.paperContextKey(view.context);
    const stored = () => conversation(Protocol.normalizePaperThreadBindings(manager.getPreference("nativeChats"))[paperKey()]);
    const save = url => {
      const key = paperKey();
      if (!key || (url && !conversation(url))) return;
      manager.setPreference("nativeChats", Protocol.updatePaperThreadBindings(manager.getPreference("nativeChats"), key, url));
    };
    let browser, progressListener, activePaper = "", requestedChat = "";
    const trigger = control(topbar, "globe", "zotero-verso-native-open", toggleMenu);
    topbar.insertBefore(trigger, newThreadButton);
    trigger.classList.add("vso-native-trigger");
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-expanded", "false");
    const menu = make("section", "vso-popover vso-native-menu", root);
    menu.hidden = true;
    menu.setAttribute("role", "dialog");
    localize(menu, "zotero-verso-native-open");
    const actions = make("div", "vso-native-actions", menu);
    function row(icon, label, onClick) {
      const button = make("button", "vso-menu-row", actions);
      button.append(createUIIcon(doc, icon));
      const text = make("span", "", button);
      localize(text, label);
      button.addEventListener("click", onClick);
      return { button, text };
    }

    const resume = row("link", "zotero-verso-native-linked", () => {
      const url = stored();
      if (url.startsWith(DESKTOP)) openExternal(url);
      else if (url) showWeb(url);
    });
    const web = row("globe", "zotero-verso-native-web", () => showWeb());
    const desktop = row("external", "zotero-verso-native-desktop", () => openExternal(currentDesktop()));
    const bind = row("link", "zotero-verso-native-bind", () => {
      actions.hidden = true;
      editor.hidden = false;
      entry.value = "";
      entry.focus();
    });
    const forget = row("close", "zotero-verso-native-unlink", () => {
      save("");
      closeMenu();
      trigger.focus();
    });

    const editor = make("div", "vso-native-editor", menu);
    const entry = make("input", "vso-thread-search", make("div", "vso-search-box", editor));
    entry.type = "text";
    entry.spellcheck = false;
    entry.autocomplete = "off";
    localize(entry, "zotero-verso-native-address");
    localize(make("p", "", editor), "zotero-verso-native-hint");
    const saveButton = make("button", "vso-native-save", editor);
    localize(saveButton, "zotero-verso-native-save");
    const error = make("p", "vso-native-error", menu);
    error.setAttribute("role", "alert");
    function commit() {
      const url = conversation(entry.value);
      if (!url || !paperKey()) {
        localize(error, "zotero-verso-native-invalid");
        error.hidden = false;
        entry.focus();
        return;
      }
      save(url);
      renderMenu();
      resume.button.focus();
    }
    entry.addEventListener("keydown", e => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      commit();
    });
    saveButton.addEventListener("click", commit);
    menu.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (editor.hidden) { closeMenu(); trigger.focus(); }
        else { renderMenu(); bind.button.focus(); }
      }
      if (!editor.hidden || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
      const rows = Array.from(actions.children).filter(b => !b.hidden && !b.disabled);
      const index = rows.indexOf(doc.activeElement);
      e.preventDefault();
      rows[(index + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length].focus();
    });

    function currentDesktop() {
      return desktopURL(view.threadID, manager.getPreference("codexHome"));
    }
    function renderMenu() {
      actions.hidden = false;
      error.hidden = editor.hidden = true;
      const link = stored();
      resume.button.hidden = forget.button.hidden = !link;
      localize(resume.text, link.startsWith(DESKTOP) ? "zotero-verso-native-linked-desktop" : "zotero-verso-native-linked");
      localize(desktop.text, currentDesktop() === DESKTOP + "new"
        ? "zotero-verso-native-new-desktop" : "zotero-verso-native-desktop");
      bind.button.disabled = !paperKey();
      localize(bind.text, link ? "zotero-verso-native-replace" : "zotero-verso-native-bind");
    }
    function toggleMenu() {
      const open = menu.hidden;
      view.closePopovers();
      if (!open) return;
      renderMenu();
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      (resume.button.hidden ? web : resume).button.focus();
    }
    function closeMenu() {
      menu.hidden = true;
      entry.value = "";
      trigger.setAttribute("aria-expanded", "false");
    }
    function openExternal(url) {
      try {
        global.Zotero.launchURL(url);
        closeMenu();
      }
      catch (_) {
        const message = pane.hidden ? error : notice;
        localize(message, "zotero-verso-native-launch-failed");
        message.hidden = false;
      }
    }

    // The official page owns its content, account and composer. The host
    // observes only top-level navigation and never accesses the page DOM.
    const pane = make("section", "vso-web-pane", root);
    pane.hidden = true;
    const bar = make("header", "vso-web-bar", pane);
    const back = control(bar, "back", "zotero-verso-native-back", () => {
      hideWeb();
      trigger.focus();
    });
    const origin = make("span", "vso-web-origin", bar);
    const pin = control(bar, "link", "zotero-verso-native-pin", () => {
      const url = activeChat();
      if (!url || !activePaper || paperKey() !== activePaper) return;
      save(stored() === url ? "" : url);
      updateBar();
    });
    control(bar, "refresh", "zotero-verso-native-reload", () => {
      if (browser) browser.reload();
      else showWeb(webFallback());
    });
    control(bar, "external", "zotero-verso-native-browser", () => openExternal(webFallback()));
    const notice = make("p", "vso-web-notice", pane);
    notice.setAttribute("role", "status");
    const activeChat = () => conversation(browser?.currentURI?.spec);
    const webFallback = () => activeChat() || requestedChat || HOME;
    function updateBar() {
      const url = activeChat();
      const pinned = Boolean(url && stored() === url);
      pin.disabled = !url || !activePaper || activePaper !== paperKey();
      pin.setAttribute("aria-pressed", String(pinned));
      localize(pin, pinned ? "zotero-verso-native-unpin" : "zotero-verso-native-pin");
    }
    function removeBrowser() {
      if (progressListener) {
        try { browser.webProgress.removeProgressListener(progressListener); } catch (_) {}
        progressListener = null;
      }
      browser?.remove();
      browser = null;
    }
    function unavailable() {
      removeBrowser();
      origin.textContent = "ChatGPT";
      updateBar();
      localize(notice, "zotero-verso-native-unavailable");
      notice.hidden = false;
    }
    function showWeb(target) {
      closeMenu();
      topbar.hidden = workspace.hidden = true;
      root.dataset.web = "true";
      pane.hidden = false;
      back.focus();
      if (browser && (!target || target === activeChat())) { updateBar(); return; }
      removeBrowser();
      requestedChat = target && target.startsWith(HOME) ? conversation(target) : "";
      activePaper = paperKey();
      notice.hidden = true;
      origin.textContent = "chatgpt.com";
      updateBar();
      try {
        const frame = browser = doc.createXULElement("browser");
        frame.setAttribute("type", "content");
        frame.setAttribute("remote", "true");
        frame.setAttribute("maychangeremoteness", "true");
        frame.setAttribute("disableglobalhistory", "true");
        frame.setAttribute("class", "vso-web-browser");
        pane.append(frame);
        progressListener = {
          QueryInterface: global.ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
          onLocationChange(progress, _request, uri) {
            if (frame !== browser || !progress.isTopLevel || uri.spec === "about:blank") return;
            if (uri.scheme !== "https" || !["chatgpt.com", "auth.openai.com", "auth0.openai.com"].includes(uri.host)
                || uri.port !== -1 || uri.userPass) {
              frame.stop();
              unavailable();
              return;
            }
            origin.textContent = uri.host;
            updateBar();
          },
        };
        frame.webProgress.addProgressListener(progressListener, global.Ci.nsIWebProgress.NOTIFY_LOCATION);
        frame.loadURI(global.Services.io.newURI(requestedChat || HOME), {
          triggeringPrincipal: global.Services.scriptSecurityManager.createNullPrincipal({}),
        });
      }
      catch (_) { unavailable(); }
    }
    function hideWeb() {
      pane.hidden = true;
      delete root.dataset.web;
      topbar.hidden = workspace.hidden = false;
    }
    return {
      get visible() { return !pane.hidden; },
      closeMenu,
      contextReady() {
        if (browser && !activePaper) activePaper = paperKey();
        if (browser) updateBar();
        if (!menu.hidden && editor.hidden) renderMenu();
      },
      contains: target => menu.contains(target) || trigger.contains(target),
      reset() {
        closeMenu();
        hideWeb();
        removeBrowser();
        activePaper = "";
        requestedChat = "";
      },
    };
  }
  modules.NativeChat = { mount, conversation, desktopURL };
})(globalThis);
