/** 技能工具保留现有业务校验，通过公共 AI 类型交付执行。 */
import { adaptLocalTools, type LocalTool as Tool } from "../ai/tool-results";
import type { AiTool } from "../ai/types";

import {
  BROWSER_SKILL_ARCHITECTURE,
  SkillPlanSchema,
  SkillSubmissionSchema,
  type SkillArchitecture,
  type SkillPlan,
  type SkillSubmission,
} from "../../common/skill";

/** Everything the builder's skill-specific tools are bound to for one session. */
export interface SkillToolContext {
  architecture: SkillArchitecture;
  browserToolNames?: string[];
  /** Streamed to the UI as the agent works. */
  onProgress?: (message: string) => void;
  /** Called when the agent proposes a (validated) plan for review. */
  onPlan: (plan: SkillPlan) => void;
  /** Called when the agent submits the final (validated) skill. */
  onSubmit: (submission: SkillSubmission) => void;
}

/**
 * Build the skill-specific tools exposed to one Skill Builder session. The agent
 * reads the recording via the shared read-tools (get_analysis / get_timeline), then
 * proposes a reviewable plan (propose_plan) and — once the user approves — submits
 * the final skill (submit_skill). Both submissions are zod-validated; the
 * architecture is injected server-side so the agent can't set it.
 */
export function createSkillBuilderTools(ctx: SkillToolContext): AiTool[] {
  const { architecture, onPlan, onSubmit } = ctx;
  const progress = (m: string) => ctx.onProgress?.(m);
  const browserTarget = architecture === BROWSER_SKILL_ARCHITECTURE;
  const toolNameSchema = { type: "string", ...(browserTarget && { enum: ctx.browserToolNames }) };
  const allowedToolDescription = browserTarget
    ? "文件头 allowed-tools 只列出用到的 BrowserOS 浏览器工具标识符。"
    : '文件头 allowed-tools 权限模式，例如 "Bash(git *)"、"Read"、"Write"。';

  const proposePlan: Tool = {
    name: "propose_plan",
    description: browserTarget
      ? "提交自动化中心的网页执行计划。列出固定入口网址等值、有序网页步骤、各步骤使用的浏览器工具和页面验证条件。提交后等待正文阶段。"
      : "提出供用户审阅的技能计划，包括如何泛化任务、需要固定的字面值（每项有简短 id、显示名称和原始值，步骤通过 {{id}} 引用）、有序步骤（每步有简短标题、描述，并按调用顺序列出全部具体原生工具）及 allowed-tools。每轮仅调用一次，然后停止，等待用户审阅或修改。暂时不得编写技能正文。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "采用 kebab-case 的技能标识，例如 \"submit-expense-records\"。" },
        title: { type: "string", description: "便于理解的标题，例如“提交费用报销记录”。" },
        description: {
          type: "string",
          description: "说明触发情境的一句话，将作为 SKILL.md 的 description。",
        },
        summary: { type: "string", description: "用通俗语言概括技能的作用。" },
        generalization: {
          type: "string",
          description:
            "说明如何将录制中的具体操作转化为可重复流程，体现遍历或集合处理方式。",
        },
        values: {
          type: "array",
          description: browserTarget
            ? "固定入口网址等不随执行变化的网页参数。用 {{id}} 引用。每次变化的页面数据在执行时读取。"
            : "流程中每次运行都相同、确实固定的字面值，例如固定网址、文件路径、仓库标识或常量。每项会在审阅界面显示为可编辑参数标签，生成技能时替换对应的 {{id}} 引用。不得为运行时才发现或每次都会变化的内容创建固定值，应在步骤中写明如何获取。",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "步骤中通过 {{id}} 引用的 snake_case 参数键，例如 \"backlog_url\"。",
              },
              name: {
                type: "string",
                description: "参数标签上显示的简短名称，例如“博客待办列表 v2 网址”。",
              },
              value: {
                type: "string",
                description: browserTarget ? "准确的固定网址或网页参数值。" : "准确的固定字面值，即网址、路径、仓库标识或常量。",
              },
            },
            required: ["id", "name", "value"],
            additionalProperties: false,
          },
        },
        steps: {
          type: "array",
          description:
            "按顺序排列、区分类型的泛化步骤。每步有简短标题和描述，并标记为 calculation（读取、推导、判断、格式化，无外部副作用）或 action（提交、发送、创建、删除等会改变外部状态的操作）。",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["calculation", "action"],
                description: "calculation 表示无外部副作用；action 表示会产生外部副作用。",
              },
              title: {
                type: "string",
                description: "步骤的简短标题或名称，例如“列出未关闭的 PR”。",
              },
              text: {
                type: "string",
                description:
                  "使用命令语气的泛化步骤描述。固定值必须通过 {{id}} 引用，不得直接写入内容，例如“打开 {{backlog_url}} 并读取表格”。",
              },
              tools: {
                type: "array",
                items: toolNameSchema,
                description: browserTarget
                  ? "按调用顺序列出当前工具清单中对应的名称。"
                  : '按调用顺序列出具体工具，例如 ["Read", "Write"]，并说明需要的 CLI 或 API。权限模式只填写在 allowedTools 中。',
              },
            },
            required: ["kind", "title", "text", "tools"],
            additionalProperties: false,
          },
        },
        allowedTools: {
          type: "array",
          items: toolNameSchema,
          description: allowedToolDescription,
        },
      },
      required: ["name", "title", "description"],
      additionalProperties: false,
    },
    handler: (raw) => {
      const merged = { ...(raw as Record<string, unknown>), architecture };
      const parsed = SkillPlanSchema.safeParse(merged);
      if (!parsed.success) {
        return {
          textResultForLlm:
            "propose_plan 已拒绝：提交内容不符合结构要求。请修正以下问题后重新调用：\n" +
            parsed.error.issues.map((i) => `- ${i.path.join(".") || "（根节点）"}: ${i.message}`).join("\n"),
          resultType: "failure",
        };
      }
      progress(browserTarget ? "网页执行计划已生成。" : "已提出计划，请审阅。");
      onPlan(parsed.data);
      return browserTarget ? "网页执行计划已记录，等待正文阶段。"
        : "计划已记录并展示给用户。现在停止，等待用户审阅或提出修改。";
    },
  };

  const submitSkill: Tool = {
    name: "submit_skill",
    description: browserTarget
      ? "提交由 BrowserOS 浏览器智能体执行的最终技能，包括名称、触发情境、浏览器工具和网页执行步骤。"
      : "仅在用户批准计划后提交最终技能，包括 SKILL.md 的 name、description、allowed-tools 和 Markdown 指令正文。正文必须是面向代理的命令式、可泛化且优先使用原生工具的流程。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "采用 kebab-case 的技能标识，必须与已批准计划一致。" },
        description: { type: "string", description: "SKILL.md 的 description，包含触发关键词。" },
        allowedTools: {
          type: "array",
          items: toolNameSchema,
          description: allowedToolDescription,
        },
        body: {
          type: "string",
          description: browserTarget
            ? "SKILL.md 文件头之后的 Markdown 正文。按顺序描述网页定位、浏览器操作和页面验证方式。固定值使用 {{id}}。"
            : "SKILL.md 指令正文，即文件头之后的全部 Markdown 内容，包含适用情境、可泛化的有序流程及使用的原生工具或技能。每个固定值必须准确使用对应的 {{id}} 引用，例如 {{backlog_url}}，不得自行写入字面值；生成技能文件时会自动替换。",
        },
      },
      required: ["name", "description", "body"],
      additionalProperties: false,
    },
    handler: (raw) => {
      const parsed = SkillSubmissionSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          textResultForLlm:
            "submit_skill 已拒绝：提交内容不符合结构要求。请修正以下问题后重新调用：\n" +
            parsed.error.issues.map((i) => `- ${i.path.join(".") || "（根节点）"}: ${i.message}`).join("\n"),
          resultType: "failure",
        };
      }
      progress("已收到生成的技能。");
      onSubmit(parsed.data);
      return "技能已记录，可以停止。";
    },
  };

  return adaptLocalTools([proposePlan, submitSkill]);
}
