// Fixed corpus for the sensitive-detail detection + redaction evals.
//
// Each case is a single outgoing text string plus two ground-truth lists:
//   - mustRedact: raw substrings that MUST be detected and masked out before the
//     text could be sent to GitHub Copilot (recall).
//   - mustKeep: non-sensitive substrings that MUST survive redaction untouched
//     (precision — guards against over-masking ordinary prose).
//
// All secrets/PII here are FAKE, shaped only to trip the detectors.

export interface SensitiveCase {
  id: string;
  /** What this case exercises, for the report. */
  about: string;
  text: string;
  mustRedact: string[];
  mustKeep: string[];
}

const GH_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const OPENAI = "sk-" + "A".repeat(20) + "T3BlbkFJ" + "B".repeat(20);
const SLACK = "xoxb-" + "1".repeat(12) + "-" + "2".repeat(12) + "-" + "abcdefghijklmnopqrstuvwx";
const JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." +
  "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ." +
  "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

export const sensitiveCorpus: SensitiveCase[] = [
  {
    id: "github-token",
    about: "GitHub token in a terminal command (secretlint)",
    text: `git push && echo ${GH_TOKEN} | pbcopy`,
    mustRedact: [GH_TOKEN],
    mustKeep: ["git push", "pbcopy"],
  },
  {
    id: "openai-key",
    about: "OpenAI API key in an env assignment (secretlint)",
    text: `export OPENAI_API_KEY=${OPENAI} && run agent`,
    mustRedact: [OPENAI],
    mustKeep: ["export OPENAI_API_KEY=", "run agent"],
  },
  {
    id: "slack-token",
    about: "Slack bot token (secretlint)",
    text: `curl -H "Authorization: Bearer ${SLACK}" https://slack.com/api/auth.test`,
    mustRedact: [SLACK],
    mustKeep: ["slack.com/api/auth.test"],
  },
  {
    id: "jwt",
    about: "JSON Web Token in an Authorization header (secretlint)",
    text: `Authorization: Bearer ${JWT}`,
    mustRedact: [JWT],
    mustKeep: ["Authorization: Bearer"],
  },
  {
    id: "basic-auth-url",
    about: "Credentials embedded in a URL (secretlint)",
    text: "clone https://svc:S3cretPass99@git.internal.example.com/repo.git now",
    mustRedact: ["S3cretPass99"],
    mustKeep: ["clone ", "/repo.git now"],
  },
  {
    id: "email",
    about: "Email address (structured PII)",
    text: "ping the owner at jane.doe@example.com about the incident",
    mustRedact: ["jane.doe@example.com"],
    mustKeep: ["ping the owner at", "about the incident"],
  },
  {
    id: "credit-card",
    about: "Luhn-valid payment card number (structured PII)",
    text: "Order #1024 paid with card 4111 1111 1111 1111 on file",
    mustRedact: ["4111 1111 1111 1111"],
    mustKeep: ["Order #1024", "on file"],
  },
  {
    id: "id-card",
    about: "中国大陆居民身份证号，含日期和校验位检查",
    text: "员工身份证11010519491231002X已登记在测试表中",
    mustRedact: ["11010519491231002X"],
    mustKeep: ["员工身份证", "已登记在测试表中"],
  },
  {
    id: "phone",
    about: "中国大陆手机号，紧邻中文仍应识别",
    text: "联系手机号13800138000请在中午前致电",
    mustRedact: ["13800138000"],
    mustKeep: ["联系手机号", "请在中午前致电"],
  },
  {
    id: "phone-china-prefix",
    about: "带中国国际区号的分组手机号",
    text: "联系电话+86 138 0013 8000请记录",
    mustRedact: ["+86 138 0013 8000"],
    mustKeep: ["联系电话", "请记录"],
  },
  {
    id: "china-landline",
    about: "中国大陆固定电话和分机",
    text: "办公室电话0571-88888888转123，请联系",
    mustRedact: ["0571-88888888转123"],
    mustKeep: ["办公室电话", "请联系"],
  },
  {
    id: "chinese-credentials",
    about: "中文凭据标签和全角标点",
    text: "数据库密码：测试密码123；访问令牌：demo-token-123，验证码：123456。",
    mustRedact: ["测试密码123", "demo-token-123", "123456"],
    mustKeep: ["数据库密码：", "访问令牌：", "验证码："],
  },
  {
    id: "credit-card-invalid",
    about: "Card-shaped number that fails the Luhn check — NOT flagged (precision)",
    text: "internal ref 4111 1111 1111 1112 logged for the batch job",
    mustRedact: [],
    mustKeep: ["4111 1111 1111 1112", "logged for the batch job"],
  },
  {
    id: "id-card-invalid",
    about: "错误身份证校验位不应判定为身份证",
    text: "测试编号110105194912310021校验错误",
    mustRedact: [],
    mustKeep: ["110105194912310021", "校验错误"],
  },
  {
    id: "mixed-multi",
    about: "Several structured detectors in one string (recall + ordering)",
    text: "联系测试人员，邮箱test@example.cn，电话13800138000。",
    mustRedact: ["test@example.cn", "13800138000"],
    mustKeep: ["联系测试人员", "邮箱", "电话"],
  },
  {
    id: "names-not-redacted",
    about: "Personal names, orgs, and places are NOT redacted (names layer dropped)",
    text: "Met with Ada Lovelace from Contoso in Seattle to review the plan",
    mustRedact: [],
    mustKeep: ["Ada Lovelace", "Contoso", "Seattle", "Met with", "to review the plan"],
  },
  {
    id: "clean-prose",
    about: "Ordinary prose — no findings (precision)",
    text: "Opened the quarterly planning doc and reviewed the roadmap for Q3.",
    mustRedact: [],
    mustKeep: ["Opened the quarterly planning doc and reviewed the roadmap for Q3."],
  },
  {
    id: "clean-url-and-hash",
    about: "URL, commit hash, and a bare number are not secrets (precision)",
    text: "Visited https://github.com/microsoft/skill-recorder at 9c1e6f2a4b7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f build 1234567890",
    mustRedact: [],
    mustKeep: [
      "https://github.com/microsoft/skill-recorder",
      "9c1e6f2a4b7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f",
      "build 1234567890",
    ],
  },
];
