import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 中英文目录标题均作为真实内容标记，翻译后仍检查主进程与前端的打包边界。
const CATALOGUE_HEADING = /^# (?:Target:|目标[：:])[^\r\n]+/gm;
const TEXT_EXTENSIONS = new Set([".html", ".js", ".mjs"]);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cataloguesDirectory = path.join(
  rootDir,
  "electron",
  "architectures",
  "catalogues",
);

async function catalogueMarkers() {
  const entries = (await readdir(cataloguesDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith("-catalogue.ts"))
    .sort((left, right) => left.name.localeCompare(right.name));
  const markers = [];

  for (const entry of entries) {
    const source = await readFile(
      path.join(cataloguesDirectory, entry.name),
      "utf8",
    );
    const headings = source.match(CATALOGUE_HEADING) ?? [];
    if (headings.length === 0) {
      throw new Error(
        `${entry.name} 必须包含至少一个“# Target:”或“# 目标：”能力目录标题。`,
      );
    }
    markers.push(...headings.map((heading) => [entry.name, heading]));
  }

  if (markers.length === 0) {
    throw new Error("No architecture catalogue markers were found.");
  }
  return markers;
}

async function containsMarker(directory, marker) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (await containsMarker(entryPath, marker)) return true;
      continue;
    }
    if (
      TEXT_EXTENSIONS.has(path.extname(entry.name)) &&
      (await readFile(entryPath, "utf8")).includes(marker)
    ) {
      return true;
    }
  }
  return false;
}

for (const [name, marker] of await catalogueMarkers()) {
  if (await containsMarker(path.join(rootDir, "dist"), marker)) {
    throw new Error(`${name} catalogue content leaked into the renderer bundle.`);
  }
  if (!(await containsMarker(path.join(rootDir, "dist-electron"), marker))) {
    throw new Error(`${name} catalogue content is missing from the Electron bundle.`);
  }
}

console.log("Catalogue bundle boundary verified.");
