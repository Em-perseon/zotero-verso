import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.ok(process.argv[2], "Pass the --run directory of a successful visual --entry reader run.");
const run = path.resolve(process.argv[2]);
const [a, b] = JSON.parse(fs.readFileSync(path.join(run, "fixtures.json")));
const prefix = "#zotero-context-pane-inner item-details.deck-selected ";
const branch = ".vso-branch-host:not([hidden]) ";
const cmd = (...args) => JSON.parse(execFileSync(process.execPath, ["scripts/native/control.mjs", ...args, "--run", run], { encoding: "utf8" }));
const click = selector => cmd("click", prefix + selector);
const snap = label => cmd("snapshot", label);
const script = path.join(run, "check-reading.js");
function read(expr) {
  fs.writeFileSync(script, `const get = s => document.querySelector(${JSON.stringify(prefix)} + s);
    const branch = s => document.querySelector(${JSON.stringify(branch)} + s);
    return (${expr});`);
  return cmd("read", script);
}
async function expect(expr) {
  for (let i = 0; i < 18; i++) {
    if (read(expr)) return;
    await delay(125);
  }
  snap("reading-failure");
  assert.fail(expr);
}

assert.ok(a.attachmentID && b.attachmentID);
const current = "Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)?.itemID";
const hasReply = 'get(".vso-assistant")?.textContent.includes("Verification reply")';
const more = ".vso-answer-more";
await expect(current + " === " + b.attachmentID + " && " + hasReply);
console.log("ready");

click(".vso-add-button");
click(".vso-cite-option");
await expect('get(\'.vso-lookup-hit[data-kind="paper"]\')');
snap("sources");
click('.vso-lookup-hit[data-kind="paper"][data-paper="' + a.libraryID + ":" + a.key + '"]');
await expect('get(".vso-compare")');
click(".vso-source-link");
await expect('get(".vso-source-link")?.getAttribute("aria-expanded") === "true"');
assert.equal(read(current), b.attachmentID);
click(".vso-source-link");
click(".vso-compare");
await expect('get(".vso-input").value.includes("[S1]") && get(".vso-source-link").textContent.includes("Interaction")');
snap("compare");
click(".vso-source .vso-attachment-remove");
cmd("fill", prefix + ".vso-input", "");
console.log("compare draft");

click(more);
click(".vso-answer-actions button:first-child");
await expect('branch(".vso-branch-title")?.textContent.includes("追问") && branch(".vso-branch-quote")?.textContent.includes("Verification")');
snap("follow-up");
cmd("click", branch + ".vso-branch-title");
await expect('!branch(".vso-branch-title") && ' + hasReply);
console.log("answer follow-up and back");

async function openNote() {
  click(more);
  click(".vso-answer-actions button:last-child");
  await expect('get(".vso-note-dialog")?.open');
  assert.equal(read('!!get(".vso-note-dialog").querySelector("select, input[type=checkbox]")'), false);
}
const saveNote = async () => {
  click(".vso-note-save");
  await expect('!get(".vso-note-dialog")?.open');
};
await openNote();
const notesB = `Zotero.Items.get(${b.id}).getNotes().map(id => Zotero.Items.get(id))`;
assert.equal(read(notesB + ".length"), 0);
click(".vso-note-cancel");
assert.equal(read(notesB + ".length"), 0);
await openNote();
cmd("fill", prefix + ".vso-note-thoughts", "check my idea <b>quoted</b>");
snap("save-note");
click(".vso-note-save");
await expect(`Zotero.Items.get(${b.id}).getNotes().some(id => {
  const text = Zotero.Items.get(id).getNote();
  return text.includes("Verification reply") && text.includes("check my idea") &&
    text.includes("&lt;b&gt;") && text.includes("zotero://open-pdf/") && text.includes("The interaction");
})`);
await expect('!get(".vso-note-dialog")?.open');
const first = read(notesB + "[0].key");
assert.equal(read(notesB + ".length"), 1);
console.log("child note on B");

// Simulate a native rich-text edit after opening the dialog. Save must read the latest content.
await openNote();
const edited = '<div data-citation-items="%5B%5D" data-schema-version="10"><h1>Changed title</h1>';
read(`(() => {
  const n = ${notesB}[0];
  n.setNote('${edited}' + n.getNote().replace(/<h1>.*?<\\/h1>/, "") + '<p><strong>My edit</strong></p></div>');
  n.saveTx().then(() => { window.versoEditDone = true; });
  return true;
})()`);
await expect("window.versoEditDone");
cmd("fill", prefix + ".vso-note-answer", "Another explanation");
snap("append-note");
await saveNote();
assert.equal(read(notesB + ".length"), 1);
const merged = read(notesB + "[0].getNote()");
assert.ok(merged.startsWith(edited));
assert.match(merged, /<h2>01.*Verification reply.*<strong>My edit<\/strong>.*<hr><h2>02.*Another explanation.*<\/div>$/);
await openNote();
click(".vso-note-cancel");
assert.equal(read(notesB + "[0].getNote()"), merged);
assert.equal(read(notesB + "[0].key"), first);
console.log("no blank notes, appended in place, preserved rich edits and custom title");

click(".vso-add-button");
click(".vso-region-option");
await expect('document.querySelector(".vso-region-cover")');
cmd("drag2d", ".vso-region-cover", "130", "82");
await expect('branch(".vso-image-preview")?.naturalWidth > 0 && branch(".vso-branch-title")?.textContent.includes("截图")');
snap("region");
cmd("click", branch + ".vso-branch-close");
console.log("region crop");

click(".vso-add-button");
click(".vso-search-option");
click('.vso-lookup-scope[data-scope="all"]');
cmd("fill", prefix + ".vso-lookup-query", "斜率差");
await expect('get(\'.vso-lookup-hit[data-kind="answer"]\')');
snap("search");
click('.vso-lookup-hit[data-kind="answer"]');
await expect(current + " === " + a.attachmentID + ' && get(".vso-assistant")?.textContent.includes("斜率差")');
snap("search-result");
console.log("B to A search");

const quote = ".vso-assistant .vso-markdown-paragraph strong";
read(`get("${quote}").scrollIntoView({ block: "center" }) || true`);
cmd("drag2d", prefix + quote, "26", "0");
const excerpt = read("window.getSelection().toString().trim()");
assert.ok(excerpt && excerpt.length < read('get(".vso-assistant").textContent.length'));
click(".vso-answer-actions button:first-child");
await expect('branch(".vso-branch-excerpt")?.textContent === ' + JSON.stringify(excerpt));
snap("selection-follow-up");
cmd("click", branch + ".vso-branch-close");
console.log("follow up on a selection after switching tabs");

assert.equal(read(`(() => {
  const input = get(".vso-input");
  input.focus();
  input.value = "比较@";
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "@" }));
  return input.value;
})()`), "比较");
await expect('!get(".vso-lookup").hidden && get(".vso-lookup").dataset.mode === "cite"');
click('.vso-lookup-scope[data-scope="all"]');
cmd("fill", prefix + ".vso-lookup-query", "Verification reply");
await expect('get(\'.vso-lookup-pair [data-kind="answer"][aria-selected="true"] mark\')?.textContent === "Verification reply"');
assert.ok(read('get(\'.vso-lookup-pair [data-kind="question"] .vso-lookup-body\')?.textContent.includes("第二篇文献的研究方法")'));
snap("paired-citation");
cmd("key", prefix + ".vso-lookup-query", "Enter");
await expect('get(".vso-composer .vso-source-text")?.textContent.includes("Verification reply") && get(".vso-input").value === "比较"');
assert.equal(read('get(".vso-composer .vso-source-text").textContent.includes("第二篇文献的研究方法")'), false);
assert.equal(read(current), a.attachmentID);
click(".vso-composer .vso-source .vso-attachment-remove");
read('get(".vso-input").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, metaKey: true, key: "k" }))');
await expect('!get(".vso-lookup").hidden && get(".vso-lookup").dataset.mode === "search"');
cmd("key", prefix + ".vso-lookup-query", "Escape");
assert.equal(read('get(".vso-input").value'), "比较");
console.log("mention, historical citation, shortcut and preserved draft");

await openNote();
assert.equal(read(`Zotero.Items.get(${a.id}).getNotes().length`), 0);
await saveNote();
assert.equal(read(`Zotero.Items.get(${a.id}).getNotes().length`), 1);
assert.equal(read(notesB + ".length"), 1);
console.log("A and B keep separate reading notes");

cmd("restart");
read(`(Zotero.Reader.open(${b.attachmentID}), true)`);
await expect(current + " === " + b.attachmentID + " && " + hasReply);
// The chat can be restored before the PDF toolbar. Other restored tabs may
// also have a browser.reader, so use the toolbar of the selected reader.
const collapsed = 'document.querySelector("#zotero-context-pane").collapsed';
const toggle = 'Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)?._iframeWindow?.document.querySelector(".context-pane-toggle")';
await expect(`!${collapsed} || ${toggle}?.getBoundingClientRect().width > 0`);
if (read(collapsed)) {
  read(`(${toggle}.click(), true)`);
  await expect("!" + collapsed);
}
await expect('get(".vso-answer-more")?.getBoundingClientRect().width > 0');
await openNote();
cmd("fill", prefix + ".vso-note-answer", "After restart");
await saveNote();
assert.equal(read(notesB + ".length"), 1);
assert.equal(read(notesB + "[0].key"), first);
assert.match(read(notesB + "[0].getNote()"), /<strong>My edit<\/strong>.*Another explanation.*<h2>03.*After restart/s);
console.log("restart reused the same note and appended entry 03");
