import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = path => readFileSync(resolve(root, "." + path), "utf8");
const script = source => "<script>" + source.replace(/<\/script/gi, "<\\/script") + "</script>";
const assets = {
  messages: read("/locale/zh-CN/zotero-verso.ftl"),
  visual: read("/dev/sample-visual.html"),
};
const html = read("/dev/preview.html")
  .replace("</head>", () => `<!--\n${read("/LICENSE").trimEnd()}\n-->\n</head>`)
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, path) => "<style>" + read(path) + "</style>")
  .replace(/<script src="([^"]+)"><\/script>/g, (_, path) => {
    const data = path === "/dev/preview.js" ? "window.VersoDemo = " + JSON.stringify(assets) + ";\n" : "";
    return script(data + read(path));
  });

mkdirSync(resolve(root, "dist"), { recursive: true });
const output = resolve(root, "dist/Verso-preview.html");
writeFileSync(output, html);
console.log(output);
