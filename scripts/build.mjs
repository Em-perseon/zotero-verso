#!/usr/bin/env node

import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

const projectRoot = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(projectRoot, "manifest.json"), "utf8"));
const outputDirectory = resolve(projectRoot, "dist");
const output = resolve(outputDirectory, `verso-${manifest.version}.xpi`);

const compiled = spawnSync(process.execPath, [resolve(projectRoot, "scripts/compile.mjs")], {
  cwd: projectRoot,
  stdio: "inherit",
});
if (compiled.status !== 0) process.exit(compiled.status || 1);

mkdirSync(outputDirectory, { recursive: true });
// Package only current TypeScript outputs and the hand-written runtime files.
const compiledScripts = readdirSync(resolve(projectRoot, "src"))
  .filter(name => name.endsWith(".ts") && !name.endsWith(".d.ts"))
  .map(name => "content/" + name.slice(0, -3) + ".js");

const inputs = [
  "_locales", "manifest.json", "bootstrap.js", "prefs.js", ...compiledScripts,
  "content/visualize.js", "content/visualize.css", "content/native-chat.js",
  "content/anchors.js", "content/paper-index.js", "content/discussions.js",
  "content/reading.js", "content/lookup.js", "content/regions.js", "content/answer-tools.js",
  "content/reading.css", "content/lookup.css", "content/regions.css", "content/answer-tools.css",
  "content/sidebar.js", "content/markdown.js", "content/preferences.js",
  "content/preferences.xhtml", "content/icon.svg", "content/style.css", "content/vendor",
  "locale", "LICENSE", "NOTICE.md",
];

function files(path) {
  const location = resolve(projectRoot, path);
  const stat = lstatSync(location);
  if (stat.isFile()) return [path];
  if (!stat.isDirectory()) throw new Error("Unexpected package entry " + path);
  return readdirSync(location).filter(name => !name.startsWith(".")).flatMap(name => files(path + "/" + name));
}

// Stage only release files. Normalize timestamps and modes without touching the checkout.
const stage = mkdtempSync(resolve(tmpdir(), "verso-build-"));
try {
  const paths = inputs.flatMap(files).sort();
  const epoch = new Date("2000-01-01T00:00:00Z");
  for (const path of paths) {
    const target = resolve(stage, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(resolve(projectRoot, path), target);
    chmodSync(target, 0o644);
    utimesSync(target, epoch, epoch);
  }
  const zip = spawnSync("zip", ["-Xq", "-", ...paths], {
    cwd: stage, env: { ...process.env, TZ: "UTC", ZIPOPT: "" }, maxBuffer: 64 * 1024 * 1024,
  });
  if (zip.status !== 0) throw zip.error || new Error(zip.stderr.toString());
  writeFileSync(output, zip.stdout);
  console.log(output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
