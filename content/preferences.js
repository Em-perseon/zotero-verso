(function (global) {
  "use strict";
  const modules = global.VersoModules = global.VersoModules || {};
  function mountModels(root, api) {
    const doc = root.ownerDocument;
    doc.defaultView?.MozXULElement?.insertFTLIfNeeded?.("zotero-verso.ftl");
    const prefix = root.id || "verso-model-settings";
    function node(tag, className, id, text, parent = root) {
      const element = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      element.className = className;
      if (text) element.textContent = text;
      if (id) modules.Localization.setAttributes(element, id);
      parent.appendChild(element);
      return element;
    }
    const label = node("label", "vso-setting-label", "zotero-verso-default-model", "Default model");
    const select = node("select", "vso-default-model-select");
    select.id = `${prefix}-select`;
    label.htmlFor = select.id;
    const help = node("small", "vso-model-settings-help", "zotero-verso-default-model-help",
      "Used for new chats in this plugin only. Unavailable models fall back to the Codex default.");
    help.id = `${prefix}-help`;
    select.setAttribute("aria-describedby", help.id);
    const effortLabel = node("label", "vso-setting-label", "zotero-verso-default-reasoning", "Default reasoning effort");
    const effort = node("select", "vso-default-reasoning-select");
    effort.id = `${prefix}-reasoning`;
    effortLabel.htmlFor = effort.id;
    const fastLabel = node("label", "vso-default-fast-label");
    const fast = node("input", "vso-default-fast-checkbox", "", "", fastLabel);
    fast.type = "checkbox";
    node("span", "", "zotero-verso-default-fast", "Enable Fast by default", fastLabel);
    const fastHelp = node("small", "vso-model-settings-help", "zotero-verso-default-fast-help",
      "Available only for models that support Fast.");
    fastHelp.id = `${prefix}-fast-help`;
    fast.setAttribute("aria-describedby", fastHelp.id);
    const actions = node("div", "vso-settings-actions");
    const refresh = node("button", "vso-secondary-button vso-refresh-models", "zotero-verso-refresh-models", "Refresh model list", actions);
    refresh.type = "button";
    const status = node("output", "vso-model-settings-status");
    status.setAttribute("role", "status");
    let loading = false;
    let catalog = [];
    function message(id, fallback, args = null) {
      status.textContent = fallback;
      modules.Localization.setAttributes(status, id, args);
    }
    function updateOptions() {
      const model = modules.Protocol.resolveModelSelection(catalog, select.value, "").modelInfo;
      const efforts = model?.supportedReasoningEfforts || [];
      effort.replaceChildren();
      node("option", "", "zotero-verso-model-default", "Codex default", effort).value = "";
      for (const value of efforts) {
        node("option", "", `zotero-verso-effort-${value}`, value === "xhigh" ? "Extra high"
          : value.charAt(0).toUpperCase() + value.slice(1), effort).value = value;
      }
      const saved = api.read("reasoningEffort");
      effort.value = efforts.includes(saved) ? saved : "";
      effort.disabled = loading || !efforts.length;
      const supportsFast = model?.serviceTiers?.some(tier => tier.id === "priority");
      fast.checked = Boolean(supportsFast && api.read("serviceTier") === "priority");
      fast.disabled = loading || !supportsFast;
    }
    function update(models) {
      catalog = models;
      select.replaceChildren();
      node("option", "", "zotero-verso-model-default", "Codex default", select).value = "";
      for (const model of models) node("option", "", "", model.displayName || model.model, select).value = model.model;
      const saved = api.read();
      select.value = models.some(model => model.model === saved) ? saved : "";
      updateOptions();
    }
    select.addEventListener("change", () => {
      api.save(select.value);
      updateOptions();
      message("zotero-verso-model-saved", "Default model saved for this plugin.");
    });
    effort.addEventListener("change", () => {
      api.save(effort.value, "reasoningEffort");
      message("zotero-verso-model-settings-saved", "Default model settings saved for this plugin.");
    });
    fast.addEventListener("change", () => {
      api.save(fast.checked ? "priority" : "default", "serviceTier");
      message("zotero-verso-model-settings-saved", "Default model settings saved for this plugin.");
    });
    refresh.addEventListener("click", async () => {
      if (loading) return;
      loading = true;
      refresh.disabled = select.disabled = true;
      updateOptions();
      message("zotero-verso-models-loading", "Refreshing models…");
      try {
        const models = await api.refresh();
        update(models);
        message("zotero-verso-models-refreshed", `Model list refreshed (${models.length}).`, { count: models.length });
      } catch (error) {
        message("zotero-verso-models-refresh-failed", `Could not refresh models: ${error.message}`, { message: error.message });
      } finally {
        loading = false;
        refresh.disabled = select.disabled = false;
        updateOptions();
      }
    });
    update(api.catalog());
    return { update };
  }

  function mount(root, api) {
    const doc = root.ownerDocument;
    const body = root.querySelector("#verso-runtime-fields");
    if (!body || body.childElementCount) return;
    const zh = modules.Localization.effectiveLocale().startsWith("zh");
    const t = (en, cn) => zh ? cn : en;
    function element(tag, text, parent = body) {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      if (text) node.textContent = text;
      parent.appendChild(node);
      return node;
    }
    const fields = {};
    function section(title, description, collapsible = false) {
      const node = element(collapsible ? "details" : "section");
      node.className = "pref-card";
      element(collapsible ? "summary" : "h3", title, node);
      if (description) element("p", description, node);
      return node;
    }
    function field(parent, key, label, hint, options) {
      const row = element("div", "", parent);
      row.className = "pref-field";
      const id = `verso-setting-${key}`;
      element("label", label, row).htmlFor = id;
      const control = element("div", "", row);
      control.className = options ? "pref-control pref-select" : "pref-control";
      const node = element(options ? "select" : "input", "", control);
      node.id = id;
      if (!options) node.type = "text";
      else for (const [value, label] of options) element("option", label, node).value = value;
      if (hint) { const help = element("small", hint, row); help.id = `${id}-hint`; node.setAttribute("aria-describedby", help.id); }
      fields[key] = node;
      return node;
    }
    const account = section(t("Codex account", "Codex 账号"),
      t("Uses your local Codex login. If needed, sign in with ChatGPT in your browser.",
        "默认使用本机 Codex 账号。还没登录时，可在浏览器中用 ChatGPT 登录。"));
    const signIn = element("button", t("Sign in with ChatGPT", "使用 ChatGPT 登录"), account);
    signIn.type = "button";
    signIn.id = "verso-sign-in";
    const accountStatus = element("output", "", account);
    accountStatus.setAttribute("role", "status");
    let signingIn = false;
    let loginNotice = "";
    signIn.addEventListener("click", async () => {
      if (signingIn || api.busy()) return;
      const current = api.read();
      if (["codexPath", "codexHome", "proxyMode", "proxyURL", "proxyBypass"].some(key =>
        fields[key].value !== String(current[key] || ""))) {
        loginNotice = t("Save your connection settings before signing in.", "请先保存更改过的连接设置，再登录。");
        update();
        return;
      }
      signingIn = true;
      loginNotice = t("Complete sign-in in your browser.", "请在浏览器中完成登录。");
      update();
      try {
        await api.signIn();
        loginNotice = "";
      } catch (_) {
        loginNotice = t("Could not sign in. Check the Codex executable and connection, then try again.",
          "登录未完成。请检查 Codex 程序路径和网络连接后重试。");
      } finally {
        signingIn = false;
        update();
      }
    });
    const interfaceSettings = section(t("Interface", "界面"));
    const language = field(interfaceSettings, "language", t("Language", "语言"), "", [
      ["auto", t("Follow Zotero", "跟随 Zotero")],
      ["en-US", "English"],
      ["zh-CN", "简体中文"],
    ]);
    language.value = api.language();
    for (const [key, labelID, label, description] of [
      ["rememberReaderSidebarScroll", "zotero-verso-remember-reader-sidebar-scroll", "Remember reader sidebar position",
        "Restore the right sidebar’s scroll position when you switch back or reopen an article."],
      ["showWorkProcess", "zotero-verso-show-work-process", "Show activity details",
        "Show tool use, file changes, and reasoning summaries when available."],
    ]) {
      const row = element("label", "", interfaceSettings);
      row.className = "pref-checkbox";
      const checkbox = element("input", "", row);
      checkbox.id = `verso-setting-${key}`;
      checkbox.type = "checkbox";
      checkbox.checked = api.readInterfaceToggle(key);
      const title = element("span", label, row);
      modules.Localization.setAttributes(title, labelID);
      const help = element("small", description, interfaceSettings);
      help.id = `${checkbox.id}-hint`;
      modules.Localization.setAttributes(help, `${labelID}-description`);
      checkbox.setAttribute("aria-describedby", help.id);
      checkbox.addEventListener("change", () => api.saveInterfaceToggle(key, checkbox.checked));
    }
    const models = section(t("Models", "模型"));
    models.id = "verso-setting-model";
    mountModels(models, api.models);
    const proxy = section(t("Connection", "连接"));
    field(proxy, "proxyMode", t("Proxy", "代理"), "", [
      ["inherit", t("Use Zotero environment", "使用 Zotero 环境")],
      ["direct", t("No proxy", "不使用代理")],
      ["manual", t("Manual proxy", "手动代理")],
    ]);
    const inheritedHint = element("p", t("Dock launches may need a manual proxy.", "从 Dock 启动时，可能需要手动配置代理。"), proxy);
    inheritedHint.className = "pref-hint";
    const manual = element("div", "", proxy);
    manual.id = "verso-manual-proxy";
    field(manual, "proxyURL", t("Proxy address", "代理地址"), "HTTP · HTTPS · SOCKS5 · SOCKS5H").placeholder = "http://127.0.0.1:7890";
    field(manual, "proxyBypass", t("Bypass proxy for", "不走代理的地址"), t("Separate hosts with commas. Keep localhost for sign-in callbacks.", "用逗号分隔；保留 localhost 以支持登录回调。"));
    const executable = section(t("Codex executable", "Codex 可执行文件"), t("Automatically detected unless you specify a path.", "默认自动查找，也可指定路径。"), true);
    field(executable, "codexPath", t("Executable path", "可执行文件路径"), t("Use the actual executable, not a proxy wrapper script.", "填写实际可执行文件路径，不使用代理包装脚本。" )).placeholder = t("Find automatically", "自动查找");
    const storage = section(t("Storage and working directory", "存储与工作目录"), t("Uses your shared Codex storage by default.", "默认使用现有的 Codex 共享存储。"), true);
    storage.id = "verso-storage-settings";
    field(storage, "codexHome", t("Codex storage", "Codex 存储目录"), t("A dedicated directory keeps its own chats, configuration, skills and login. Existing chats are not moved.", "独立目录单独保存对话、配置、技能和登录信息。已有对话不会迁移。" )).placeholder = t("Shared storage (default)", "共享存储（默认）");
    field(storage, "workingDirectory", t("Working directory for new chats", "新对话的工作目录"), t("Each paper gets a subfolder. Existing chats keep their current directory.", "每篇论文使用独立子目录；已有对话的目录不变。" )).placeholder = t("PDF directory (default)", "PDF 所在目录（默认）");
    const defaults = element("button", t("Use Zotero directories", "使用 Zotero 专用目录"), storage);
    defaults.type = "button";
    defaults.addEventListener("click", () => { for (const [key, value] of Object.entries(api.defaults())) fields[key].value = value; });
    const loginLabel = element("label", "", storage);
    loginLabel.className = "pref-checkbox";
    const login = element("input", "", loginLabel); login.type = "checkbox"; login.id = "verso-import-login";
    loginLabel.appendChild(doc.createTextNode(t("Import existing login once", "一次性导入已有登录")));
    element("small", t("Copies only auth.json. Never overwrites a login or copies chats, configuration or skills.", "仅复制 auth.json，不覆盖已有登录，也不复制对话、配置或技能。"), storage);
    const footer = element("div"); footer.className = "pref-footer";
    const save = element("button", t("Save and reconnect", "保存并重新连接"), footer); save.type = "button"; save.id = "verso-settings-save";
    element("small", t("Reconnects after saving. Wait for active replies to finish.", "保存后重新连接，请先等待回复结束。"), footer);
    const status = element("output"); status.id = "verso-settings-status"; status.setAttribute("role", "status");
    function update() {
      manual.hidden = fields.proxyMode.value !== "manual";
      inheritedHint.hidden = fields.proxyMode.value !== "inherit";
      fields.proxyURL.disabled = fields.proxyBypass.disabled = fields.proxyMode.value !== "manual";
      save.disabled = signingIn || Boolean(api.busy());
      signIn.disabled = save.disabled;
      signIn.hidden = Boolean(api.signedIn?.());
      const notice = signIn.hidden ? t("Signed in to Codex.", "已登录 Codex。") : loginNotice;
      if (accountStatus.textContent !== notice) accountStatus.textContent = notice;
      save.title = save.disabled
        ? t("Wait for all replies and requests to finish before saving.", "请等待所有回复和请求结束后再保存。") : "";
    }
    const unsubscribe = api.subscribe(update);
    const timer = doc.defaultView.setInterval(update, 500);
    const dispose = () => {
      unsubscribe();
      doc.defaultView.clearInterval(timer);
      doc.defaultView.removeEventListener("unload", dispose);
    };
    doc.defaultView.addEventListener("unload", dispose);
    language.addEventListener("change", () => {
      api.setLanguage(language.value);
      dispose();
      body.replaceChildren();
      mount(root, api);
    });
    for (const [key, value] of Object.entries(api.read())) fields[key].value = value;
    executable.open = Boolean(fields.codexPath.value);
    storage.open = Boolean(fields.codexHome.value || fields.workingDirectory.value);
    fields.proxyMode.addEventListener("change", update); update();
    save.addEventListener("click", async () => {
      const values = Object.fromEntries(Object.entries(fields).map(([key, node]) => [key, node.value]));
      save.disabled = true; status.textContent = t("Saving and connecting…", "正在保存并连接…");
      try {
        const result = await api.apply(values, { importLogin: login.checked });
        login.checked = false;
        loginNotice = "";
        status.textContent = result.authenticated
          ? t("Connected. Send a message in the sidebar to check the model connection.", "已连接。请在侧栏发一条消息，验证模型连接。")
          : t("Connected. Use the ChatGPT sign-in button above if needed.", "已连接。如需登录，请点击上方的“使用 ChatGPT 登录”。");
      } catch (error) {
        status.textContent = t("Could not apply/connect: ", "保存或连接失败：") + error.message;
      } finally { update(); }
    });
  }
  modules.Preferences = { mount, mountModels };
})(typeof globalThis !== "undefined" ? globalThis : this);
