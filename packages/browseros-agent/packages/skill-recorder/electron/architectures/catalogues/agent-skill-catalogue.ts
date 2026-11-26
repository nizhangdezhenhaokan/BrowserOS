import { defineCatalogueProvider } from "../catalogue-provider";

/**
 * 面向通用技能代理的版本化能力说明，仅假设文件、Shell、CLI 和文档化 HTTP API。
 * 不依赖宿主专有工具，使导出的技能可移植到用户选择的代理。
 */
export const AGENT_SKILL_CATALOGUE_VERSION = "2026-11-26.tool-guidance";

const AGENT_SKILL_CATALOGUE = `
# 目标：支持技能的任意 AI 代理——通用技能目录（仅可移植能力）

**通用代理技能**是可移植的 \`SKILL.md\` 文件，由 YAML 文件头和 Markdown **指令正文**组成。它不针对特定宿主，因此不得假设任何专有内置工具可用。

文件头字段：
- \`name\`：采用 kebab-case，符合 \`^[a-z0-9-]+$\`。
- \`description\`：一行触发关键词，说明代理应在何时使用此技能。
- \`allowed-tools\`：可选，允许技能使用的工具模式的 YAML 列表，例如 \`Read\`、\`Write\`、\`Grep\`、\`Glob\`；确需 Shell 时，可按目标代理支持的格式限制为具体命令，例如 \`Bash(curl *)\`。省略时使用默认工具集合。

正文是面向代理的命令式说明，描述何时使用技能、具体执行流程，以及如何处理输入和边界情况。

## 仅假设可移植能力存在

- 不得假设存在宿主专属集成，包括 Teams、Outlook、Calendar、WorkIQ 或浏览器自动化。只能依赖一般代理可合理提供的能力：读写文件、执行 Shell 命令和标准 CLI、调用有文档的 HTTP API。
- 根据任务选择有文档的 HTTP API、文件操作或标准 CLI。使用 CLI 前确认目标环境具备相应工具和配置，并按目标操作系统编写命令。步骤的 tools 只使用具体工具名称，命令权限模式只填入 allowed-tools。
- 不得依赖 GitHub CLI（\`gh\`），不得要求用户安装该工具，也不得在步骤、命令示例或 allowed-tools 中使用它。涉及 GitHub 的任务应使用有文档的 HTTP API，并将所需权限和由目标执行环境提供的认证列为前置条件；缺少接口或授权时说明限制，不得回退到 GitHub CLI。
- 将每个录制的界面操作映射到可移植工具、API 调用或 CLI，不得编写“点击”“输入”等界面步骤。

## 编写 SKILL.md 正文

- 编写可泛化的流程：如果录制处理了 N 个具体对象，正文应遍历该类型的全部对象，而不是只处理录制中的示例。
- 根据计划确定每项输入的来源：固定值、用户提供，或由代理自行查找。
- 保持简洁并采用命令语气，包括简短的适用情境说明和有序步骤。
- 本项目只导出 SKILL.md，不创建独立脚本、参考资料或资源文件。不得要求调用技能包中并不存在的文件；如需脚本，应在正文中说明由执行代理运行时创建，或直接给出可审阅的命令示例。
`.trim();

export default defineCatalogueProvider({
  architecture: "agent-skill",
  skill: {
    version: AGENT_SKILL_CATALOGUE_VERSION,
    content: AGENT_SKILL_CATALOGUE,
  },
});
