/** 集中定义内置中英文 OCR 的版本、路径和完整性校验；运行时只读取本地资源。 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 语言代码始终分开保存，组合参数仅在初始化识别引擎时生成。 */
export const OCR_LANGUAGES = ["eng", "chi_sim"] as const;

/** 每种语言使用独立的未压缩文件，避免识别引擎再次请求压缩资源。 */
export function tessdataFileName(code: string): string {
  return `${code}.traineddata`;
}

/** 内置文件的固定上游版本；升级资源时必须同时更新文件、校验值和来源说明。 */
export const TESSDATA_COMMIT = "65727574dfcd264acbb0c3e07860e4e9e9b22185";

/** 运行前校验内置资源，防止被修改或复制不完整的文件进入 OCR 引擎。 */
export const TESSDATA_SHA256: Readonly<Record<string, string>> = {
  eng: "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
  chi_sim: "a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730",
};

/** 源码位于 sensitive/，构建模块位于 dist-electron/；两者均定位到随项目分发的 assets。 */
export function bundledTessdataDir(moduleUrl = import.meta.url): string {
  const override = process.env.SKILL_RECORDER_OCR_DATA_DIR;
  if (override) return path.resolve(override);
  const directory = path.dirname(fileURLToPath(moduleUrl));
  const assetRoot = path.basename(directory) === "sensitive" ? path.dirname(directory) : directory;
  return path.join(assetRoot, "assets", "tessdata");
}

/** 加载前逐一校验两份语言数据；缺失或损坏直接报错，不查找用户旧缓存或回退到网络。 */
export function verifyLocalTessdata(directory = bundledTessdataDir()): void {
  for (const code of OCR_LANGUAGES) {
    const file = path.join(directory, tessdataFileName(code));
    let data: Buffer;
    try {
      data = readFileSync(file);
    } catch (cause) {
      throw new Error(`无法读取内置 OCR 模型：${file}。请随项目分发完整的中英文语言文件。`, { cause });
    }
    try {
      verifyTessdata(code, data);
    } catch (cause) {
      throw new Error(`内置 OCR 模型完整性校验失败：${file}。请恢复项目中的原始文件。`, { cause });
    }
  }
}

/** 对内容执行 SHA-256 校验，供运行和构建时共用。 */
export function assertSha256(label: string, data: Buffer, expectedHex: string): void {
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual !== expectedHex)
    throw new Error(
      `${label} failed its integrity check ` +
        `(expected ${expectedHex.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`,
    );
}

/** 拒绝未知语言和不匹配的文件内容，只允许固定版本的内置资源。 */
export function verifyTessdata(code: string, data: Buffer): void {
  const expected = TESSDATA_SHA256[code];
  if (!expected)
    throw new Error(`No pinned checksum for OCR language "${code}"; refusing to use it.`);
  assertSha256(`OCR language data for "${code}"`, data, expected);
}
