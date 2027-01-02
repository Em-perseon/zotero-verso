var VersoPlugin;

function log(message, error) {
  Zotero.debug(`Verso: ${message}`);
  if (error) Zotero.logError(error);
}

function install({ version }) {
  log(`Installed ${version}`);
}

async function startup({ id, version, rootURI }) {
  await Zotero.uiReadyPromise;

  for (const script of [
    "content/interactive-ui.js",
    "content/interactive-frame.js",
    "content/protocol.js",
    "content/runtime-settings.js",
    "content/codex-client.js",
    "content/localization.js",
    "content/diagram-frame.js",
    "content/preferences.js",
    "content/vendor/katex/katex.min.js",
    "content/markdown.js",
    "content/visualize.js",
    "content/native-chat.js",
    "content/anchors.js", "content/paper-index.js", "content/discussions.js",
    "content/reading.js", "content/lookup.js", "content/regions.js", "content/answer-tools.js",
    "content/sidebar.js",
    "content/main.js",
  ]) {
    Services.scriptloader.loadSubScript(rootURI + script);
  }

  await VersoPlugin.init({ id, version, rootURI });
  VersoPlugin.addToAllWindows();
}

function onMainWindowLoad({ window }) {
  VersoPlugin?.addToWindow(window);
}

function onMainWindowUnload({ window }) {
  VersoPlugin?.removeFromWindow(window);
}

async function shutdown() {
  try {
    await VersoPlugin?.shutdown();
  }
  catch (error) {
    log("Shutdown failed", error);
  }
  VersoPlugin = undefined;
}

function uninstall({ version }) {
  log(`Uninstalled ${version}`);
}
