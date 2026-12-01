import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import electron from "vite-plugin-electron";
import { verifyLocalTessdata } from "./electron/sensitive/tessdata-source";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/** Ship the CommonJS preloads + hidden capture page verbatim (they run in the
 *  renderer's isolated world and must not go through the ESM main pipeline). */
function copyStaticAssets(): void {
  verifyLocalTessdata(path.join(rootDir, "electron", "assets", "tessdata"));
  const out = path.join(rootDir, "dist-electron");
  mkdirSync(out, { recursive: true });
  mkdirSync(path.join(out, "video"), { recursive: true });
  const icons = path.join(out, "assets", "icons");
  mkdirSync(icons, { recursive: true });
  const iconSrc = path.join(rootDir, "electron", "assets", "icons");
  for (const file of readdirSync(iconSrc)) {
    copyFileSync(path.join(iconSrc, file), path.join(icons, file));
  }
  // 模型和许可证随运行目录分发，使用绝对构建路径，避免首次运行依赖联网或用户缓存。
  const tessdata = path.join(out, "assets", "tessdata");
  mkdirSync(tessdata, { recursive: true });
  // 运行目录只携带模型和许可证，说明文档统一保留在 docs 中。
  for (const file of ["eng.traineddata", "chi_sim.traineddata", "LICENSE.txt"]) {
    copyFileSync(path.join(rootDir, "electron", "assets", "tessdata", file), path.join(tessdata, file));
  }
  copyFileSync(path.join(rootDir, "electron", "preload.cjs"), path.join(out, "preload.cjs"));
  copyFileSync(path.join(rootDir, "electron", "recorder", "replay.py"), path.join(out, "replay.py"));
  copyFileSync(
    path.join(rootDir, "electron", "video", "capture.html"),
    path.join(out, "video", "capture.html"),
  );
  copyFileSync(
    path.join(rootDir, "electron", "video", "capture-preload.cjs"),
    path.join(out, "video", "capture-preload.cjs"),
  );
}

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: "electron/main.ts",
        onstart(args) {
          copyStaticAssets();
          // A parent Electron host (e.g. the launcher) can leak ELECTRON_RUN_AS_NODE,
          // which would start our process as a bare Node runtime instead of a GUI app.
          const env = { ...process.env };
          delete env.ELECTRON_RUN_AS_NODE;
          void args.startup([".", "--no-sandbox"], { env });
        },
        vite: {
          build: {
            outDir: "dist-electron",
            // 清理旧产物，防止已移除的隐藏页面或模块继续残留在运行目录。
            emptyOutDir: true,
            rolldownOptions: {
              // Native / binary deps must be required from node_modules at runtime,
              // never inlined into the main bundle. archiver is pure-JS but pulls a
              // large CJS dependency graph, so it's required at runtime too.
              external: [
                "electron",
                "archiver",
                "get-windows",
                "koffi",
                "node-pty",
                "sharp",
                "tesseract.js",
              ],
            },
          },
          plugins: [
            {
              name: "copy-preload",
              closeBundle() {
                copyStaticAssets();
              },
            },
          ],
        },
      },
    ]),
  ],
});
