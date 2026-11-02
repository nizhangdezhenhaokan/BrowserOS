/** 中国大陆个人信息检测与公共脱敏契约；纯本地规则供文本和截图共用。 */

/** The kind of sensitive detail a match represents. */
export type SensitiveCategory =
  // Secrets / credentials (secretlint, main process).
  | "private-key"
  | "api-key"
  | "jwt"
  | "password"
  // Structured PII (this module).
  | "email"
  | "credit-card"
  | "id-card"
  | "phone";

/** How strongly a finding should be treated as a real leak. */
export type SensitiveSeverity = "high" | "medium" | "low";

/** Where in a recording a finding was captured (its provenance). */
export type SensitiveSource =
  | "window-title"
  | "url"
  | "command"
  | "terminal-output"
  | "clipboard"
  | "note"
  | "frame"
  // A captured field with no dedicated provenance (e.g. a terminal cwd, a window
  // path/host). Scanned for completeness so detection covers the whole payload.
  | "other";

/** One raw detector hit inside a single string. Carries the matched value in
 *  memory only; never persist or display it directly — mask it first. */
export interface SensitiveMatch {
  category: SensitiveCategory;
  /** Human label for the UI, e.g. "GitHub token" or "Email address". */
  label: string;
  severity: SensitiveSeverity;
  /** The matched substring (in-memory only). */
  value: string;
  /** Half-open [start, end) offsets of {@link value} within the scanned string. */
  start: number;
  end: number;
  /** Priority when two matches overlap the same span (specific/validated > generic).
   *  Secrets rank highest, then structured PII. */
  rank: number;
}

const SEVERITY_RANK: Record<SensitiveSeverity, number> = { high: 3, medium: 2, low: 1 };

/** A regex-backed detector spec for structured PII. */
interface DetectorSpec {
  category: SensitiveCategory;
  label: string;
  severity: SensitiveSeverity;
  /** Higher wins when two detectors overlap the same span (specific > generic). */
  rank: number;
  pattern: RegExp;
  /** Capture-group index holding the sensitive value; defaults to the whole match. */
  valueGroup?: number;
  /** Extra validation (e.g. Luhn); return false to reject a candidate. */
  accept?: (value: string, match: RegExpExecArray) => boolean;
}

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CODES = "10X98765432";
const MAINLAND_PROVINCES = new Set([
  "11", "12", "13", "14", "15", "21", "22", "23", "31", "32", "33", "34", "35", "36", "37",
  "41", "42", "43", "44", "45", "46", "50", "51", "52", "53", "54", "61", "62", "63", "64", "65",
]);

/** 校验大陆十八位居民身份证的地区前缀、出生日期、顺序码和校验位，降低普通编号误报。 */
export function chineseIdValid(value: string): boolean {
  const id = value.replace(/[ \t-]/g, "").toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id) || !MAINLAND_PROVINCES.has(id.slice(0, 2))) return false;
  // 不硬编码县级行政区清单，避免行政区调整使历史身份证漏检。
  if (id.slice(2, 6) === "0000" || id.slice(14, 17) === "000") return false;
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (year < 1800 || birth.getUTCFullYear() !== year || birth.getUTCMonth() !== month - 1 ||
      birth.getUTCDate() !== day || birth.getTime() > Date.now()) return false;
  const sum = ID_WEIGHTS.reduce((total, weight, index) => total + Number(id[index]) * weight, 0);
  return id[17] === ID_CHECK_CODES[sum % 11];
}

/** 识别中国大陆常用个人信息；数字边界兼容中文相邻文本，避免英文单词边界造成漏检。 */
const STRUCTURED_PII: DetectorSpec[] = [
  {
    category: "id-card",
    label: "居民身份证号",
    severity: "high",
    rank: 60,
    pattern: /(?<![A-Za-z0-9])\d(?:[ \t-]?\d){16}[ \t-]?[\dXx](?![A-Za-z0-9])/g,
    accept: chineseIdValid,
  },
  {
    category: "credit-card",
    label: "银行卡号",
    severity: "high",
    rank: 55,
    // 覆盖常见十六至十九位银行卡，保留空格和连字符分组，不依赖易变化的发卡行号段。
    pattern: /(?<!\d)[1-9](?:[ \t-]?\d){15,18}(?!\d)/g,
    accept: (value) => {
      const digits = value.replace(/[ \t-]/g, "");
      return digits.length >= 16 && digits.length <= 19 && luhnValid(digits);
    },
  },
  {
    category: "phone",
    label: "中国大陆手机号",
    severity: "medium",
    rank: 45,
    pattern: /(?<![\d+])(?:(?:\+86|0086)[ \t-]?)?1[ \t-]?[3-9](?:[ \t-]?\d){9}(?!\d)/g,
  },
  {
    category: "phone",
    label: "中国大陆固定电话",
    severity: "medium",
    rank: 45,
    // 国内号码必须带区号；国际形式允许省略区号的前导零，不猜测孤立的七八位数字。
    pattern: /(?<![\d+])(?:(?:\+86|0086)[ \t-]?(?:\(?0?[12]\d\)?|\(?0?[3-9]\d{2}\)?)|(?:\(?0[12]\d\)?|\(?0[3-9]\d{2}\)?))[ \t-]?[2-9]\d{6,7}(?:[ \t]*(?:转|分机|ext\.?|#|-)[ \t]*\d{2,6})?(?!\d)/gi,
  },
  {
    category: "email",
    label: "邮箱地址",
    severity: "medium",
    rank: 40,
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

/** Luhn checksum validation for a digit string (payment-card sanity check). */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function detectorMatches(text: string, specs: DetectorSpec[]): SensitiveMatch[] {
  const out: SensitiveMatch[] = [];
  for (const spec of specs) {
    // Fresh lastIndex per scan; `pattern` is a module-level /g regex.
    spec.pattern.lastIndex = 0;
    for (let m = spec.pattern.exec(text); m; m = spec.pattern.exec(text)) {
      const value = spec.valueGroup != null ? m[spec.valueGroup] : m[0];
      if (!value) continue;
      if (spec.accept && !spec.accept(value, m)) continue;
      const offset = spec.valueGroup != null ? m[0].indexOf(value) : 0;
      const start = m.index + (offset < 0 ? 0 : offset);
      out.push({
        category: spec.category,
        label: spec.label,
        severity: spec.severity,
        value,
        start,
        end: start + value.length,
        rank: spec.rank,
      });
      // Guard against zero-length matches spinning forever.
      if (m.index === spec.pattern.lastIndex) spec.pattern.lastIndex++;
    }
  }
  return out;
}

/** Drop matches fully or partially overlapping a higher-priority match, keeping
 *  the strongest (severity, then rank, then length) for each region. Works across
 *  every detection layer (secrets, structured PII, frame heuristics). */
export function resolveOverlaps(matches: SensitiveMatch[]): SensitiveMatch[] {
  const ordered = [...matches].sort((a, b) => {
    const sev = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sev !== 0) return sev;
    const rank = b.rank - a.rank;
    if (rank !== 0) return rank;
    const len = b.end - b.start - (a.end - a.start);
    if (len !== 0) return len;
    return a.start - b.start;
  });
  const kept: SensitiveMatch[] = [];
  for (const m of ordered) {
    if (kept.some((k) => m.start < k.end && k.start < m.end)) continue;
    kept.push(m);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/**
 * 按位置返回中国大陆个人信息检测结果；凭据由主进程检测后统一解决重叠。
 */
export function scanStructuredPii(text: string): SensitiveMatch[] {
  if (!text) return [];
  return resolveOverlaps(detectorMatches(text, STRUCTURED_PII));
}

/**
 * Mask a sensitive value for display or storage: reveals at most a few leading /
 * trailing characters and hides the rest behind a fixed-width mask (so the true
 * length isn't leaked). Short values are masked entirely.
 */
export function maskValue(value: string): string {
  const MASK = "••••";
  if (!value) return "";
  if (value.length <= 6) return MASK;
  const head = value.slice(0, 2);
  const tail = value.slice(-2);
  return `${head}${MASK}${tail}`;
}

/** Replace every match's span in `text` with a mask, leaving the rest intact. */
export function redactText(text: string, matches: SensitiveMatch[]): string {
  if (matches.length === 0) return text;
  const ordered = [...matches].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const m of ordered) {
    if (m.start < cursor) continue; // skip any residual overlap
    out += text.slice(cursor, m.start) + maskValue(m.value);
    cursor = m.end;
  }
  return out + text.slice(cursor);
}

/**
 * A short, already-redacted context window around a match — enough for the user
 * to recognize where the detail came from without exposing the value itself.
 *
 * `all` should contain every match detected in `text`; each one that overlaps the
 * window is masked, so an adjacent sensitive value never leaks raw through this
 * snippet. It defaults to just the focus match to preserve callers that only have
 * the one.
 */
export function redactedSnippet(
  text: string,
  match: SensitiveMatch,
  all: SensitiveMatch[] = [match],
  pad = 32,
): string {
  const from = Math.max(0, match.start - pad);
  const to = Math.min(text.length, match.end + pad);
  const slice = text.slice(from, to);
  const local = all
    .filter((m) => m.end > from && m.start < to)
    .map((m) => ({
      ...m,
      start: Math.max(0, m.start - from),
      end: Math.min(slice.length, m.end - from),
    }));
  const redacted = redactText(slice, local).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${redacted}${to < text.length ? "…" : ""}`;
}

/* --- Session-level report shapes (shared with the IPC layer) --------------- */

/** One deduplicated sensitive detail found across a recording. Safe to persist
 *  and display — it carries only masked / redacted text, never the raw value. */
export interface SensitiveFinding {
  category: SensitiveCategory;
  label: string;
  severity: SensitiveSeverity;
  /** Where it was captured (window title, url, clipboard, command, note). */
  source: SensitiveSource;
  /** Masked form of the detected value (e.g. `gh••••cd`). */
  redactedValue: string;
  /** Short redacted context, e.g. `…api_key=gh••••cd npm install…`. */
  snippet: string;
  /** ms since the recording started, for context; null when unknown. */
  atMs: number | null;
  /** How many times this exact value+source pair was seen. */
  occurrences: number;
}

/** The result of scanning one recording for sensitive details before Analyze. */
export interface SensitiveReport {
  sessionId: string;
  scannedAt: number;
  totalFindings: number;
  highSeverityCount: number;
  counts: Partial<Record<SensitiveCategory, number>>;
  findings: SensitiveFinding[];
  /** What was blurred in screen images during the analyze run. Filled in after
   *  frames are processed; absent when nothing on-screen was covered. Images are
   *  summarized as counts only — the on-screen text itself is never retained. */
  images?: { framesBlurred: number; regionsBlurred: number };
}

/** Human label for a finding's provenance. */
export function sourceLabel(source: SensitiveSource): string {
  switch (source) {
    case "window-title":
      return "窗口标题";
    case "url":
      return "网址";
    case "command":
      return "终端命令";
    case "terminal-output":
      return "终端输出";
    case "clipboard":
      return "剪贴板";
    case "note":
      return "备注";
    case "frame":
      return "屏幕文字";
    case "other":
      return "其他采集文本";
  }
}
