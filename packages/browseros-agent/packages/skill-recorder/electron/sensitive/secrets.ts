/** 本地中英文凭据检测：关键词规则先执行，再按需加载 Secretlint 补充通用凭据格式。 */

import type { SecretLintCoreConfig, SecretLintCoreResult } from "@secretlint/types";

import type { SensitiveMatch } from "../../common/sensitive";
import { createLogger } from "../logger";
import { buildSecretlintConfig, mapSecretlintMessage } from "./secretlint-config";
import { credentialAssignments } from "./credential-patterns";

const log = createLogger("Sensitive/secrets");

type LintSource = (args: {
  source: { content: string; filePath: string; ext?: string; contentType: "text" };
  options: { config: SecretLintCoreConfig; maskSecrets?: boolean };
}) => Promise<SecretLintCoreResult>;

interface Engine {
  lintSource: LintSource;
  config: SecretLintCoreConfig;
}

let enginePromise: Promise<Engine | null> | null = null;

/** Load the core engine + rule creators once and build the config. Memoized; on
 *  failure it resolves null and future calls retry from scratch. */
async function getEngine(): Promise<Engine | null> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [core, preset, pattern] = await Promise.all([
        import("@secretlint/core"),
        import("@secretlint/secretlint-rule-preset-recommend"),
        import("@secretlint/secretlint-rule-pattern"),
      ]);
      const config = buildSecretlintConfig(preset.creator, pattern.creator);
      return { lintSource: core.lintSource as LintSource, config };
    })().catch((err) => {
      log.warn("凭据检测引擎加载失败", { function: "getEngine", error: err });
      enginePromise = null;
      return null;
    });
  }
  return enginePromise;
}

/** 检测失败时保留独立关键词规则的结果；日志不输出原文，原始值仅留在内存匹配对象中。 */
export async function scanSecrets(text: string): Promise<SensitiveMatch[]> {
  if (!text || !text.trim()) return [];
  const assignments = credentialAssignments(text);
  const engine = await getEngine();
  if (!engine) return assignments;
  try {
    const result = await engine.lintSource({
      source: { content: text, filePath: "session.txt", ext: ".txt", contentType: "text" },
      options: { config: engine.config, maskSecrets: true },
    });
    const matches: SensitiveMatch[] = [...assignments];
    for (const message of result.messages) {
      const match = mapSecretlintMessage(message, text);
      if (match) matches.push(match);
    }
    return matches;
  } catch (err) {
    log.warn("凭据扫描失败，保留本地关键词检测结果", {
      function: "scanSecrets", textLength: text.length, error: err,
    });
    return assignments;
  }
}
