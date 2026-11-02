/** 中英文凭据赋值规则由文本和截图共用，避免只保护截图而遗漏剪贴板或终端中的密码。 */
import type { SensitiveMatch } from "../../common/sensitive";

const CHINESE_LABELS = [
  "登录密码", "登陆密码", "支付密码", "访问密码", "数据库密码", "密码", "口令", "验证码", "动态口令",
  "访问令牌", "认证令牌", "令牌", "接口密钥", "访问密钥", "密钥", "私钥",
];
// 中文没有英文单词边界；允许 OCR 将中文标签拆成多个字，仍保留原文偏移。
const chineseLabels = CHINESE_LABELS.map((label) => [...label].join("[ \\t]*")).join("|");
const englishLabels = "(?:api[_\\s-]?key|access[_\\s-]?key|secret[_\\s-]?key|client[_\\s-]?secret|secret|token|password|passwd|pwd|bearer|private[_\\s-]?key|credentials?|auth[_\\s-]?token)\\b";
const valuePattern = /["'`”’]?\s*[:：=＝]\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|“([^”\r\n]+)”|‘([^’\r\n]+)’|([^\s"'`“”‘’，。；、<>]{4,}))/.source;
const ASSIGNMENT_RE = new RegExp(`(?:${englishLabels}|${chineseLabels})${valuePattern}`, "gi");

/** 只返回凭据值的位置，不遮蔽标签；保留原始偏移以供 OCR 坐标映射。 */
export function credentialAssignments(text: string): SensitiveMatch[] {
  const matches: SensitiveMatch[] = [];
  // 每次创建实例，避免并发扫描共享正则游标。
  const pattern = new RegExp(ASSIGNMENT_RE.source, ASSIGNMENT_RE.flags);
  for (const match of text.matchAll(pattern)) {
    const value = match.slice(1).find((part) => part !== undefined);
    if (!value || value.trim().length < 4) continue;
    const label = match[0].slice(0, match[0].search(/[:：=＝]/));
    const category = /密码|口令|验证码|password|passwd|pwd/i.test(label.replace(/\s/g, "")) ? "password" : "api-key";
    // 捕获值总在标签后；使用分隔符之后的位置，避免值恰好与标签相同时映射到标签上。
    const valueOffset = match[0].indexOf(value, label.length + 1);
    const start = match.index! + valueOffset;
    matches.push({
      category,
      label: category === "password" ? "密码或验证码" : "密钥或访问令牌",
      severity: "high",
      value,
      start,
      end: start + value.length,
      rank: 60,
    });
  }
  return matches;
}
