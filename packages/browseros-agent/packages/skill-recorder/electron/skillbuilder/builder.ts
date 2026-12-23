/** 技能方案和文件预览通过公共 AI 会话生成，用户确认后才执行文件放置。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  BROWSER_SKILL_ARCHITECTURE,
  BuiltSkillSchema,
  renderSkillMarkdown,
  requireTargetPlacement,
  SkillPlanSchema,
  slugifySkillName,
  toBuiltSkill,
  type BuiltSkill,
  type SkillArchitecture,
  type SkillPlan,
  type SkillSubmission,
} from "../../common/skill";
import { unresolvedTokens } from "../../common/values";
import type { SkillBuildInput, SkillBuildProgress, SkillPreview } from "../../common/ipc";
import { requireCatalogue } from "../architectures/catalogue-registry";
import { AgentBuilder, analysisInputKey, type BaseLive, type BuilderContext, type BuilderDependencies } from "../builders/agent-builder";
import { aiErrorDiagnostic } from "../ai/errors";
import { createReadTools } from "../builders/read-tools";
import { loadPersistedAnalysis } from "../describer/describer";
import { createLogger } from "../logger";
import { isValidSessionId, sessionDir } from "../recorder/session-store";
import { readReplayPlan, replayMarkdown, replayPythonSource } from "../recorder/replay-package";
import type { BrowserSkillTool, ReplayPlan } from "../../../shared/src/schemas/recorded-replay";
import { BROWSER_SKILL_BUILDER_INSTRUCTIONS, SKILL_BUILDER_INSTRUCTIONS } from "./instructions";
import { createSkillBuilderTools } from "./tools";

const log = createLogger("SkillBuilder");

const MAX_PREVIEWS = 4;

const KICKOFF_PROMPT =
  "读取 get_analysis；原生工具映射需要证据时，再读取 get_timeline。随后调用 propose_plan，说明任务如何泛化、需要哪些固定值（每项包含 id、name、value，步骤中通过 {{id}} 引用），以及有序步骤（每步有简短标题和描述，并列出实际调用的全部原生工具）。调用 propose_plan 后停止，等待用户审阅。";

const CREATE_PROMPT =
  "必须严格按照下方计划构建 SKILL.md，不得添加、删除、重新排序或重命名其中的固定值或步骤。调用 submit_skill，提交忠实遵循这些步骤、可泛化且优先使用原生工具的指令正文。每个固定值都必须以 {{id}} 引用，不得直接写入字面值。名称和描述已经确定，可原样复用。";

const BROWSER_PLAN_PROMPT =
  "读取 get_analysis，将录制的网页任务编排为 BrowserOS 智能体可执行的步骤，列出每步使用的浏览器工具及可观察的结果。调用 propose_plan 提交计划。";

const BROWSER_CREATE_PROMPT =
  "按下方计划编写 BrowserOS 浏览器智能体执行的 SKILL.md。逐步说明如何找到页面和控件、完成网页操作并检查结果。固定值保持 {{id}} 引用。调用 submit_skill 提交正文。";

/** 保存由浏览器接管；显式目录目标继续供离线验证和旧导出调用使用。 */
export type SkillTarget = { kind: "export"; dir: string } | {
  kind: "export";
  save: (name: string, markdown: string, saveId: string, replay?: ReplayPlan) => Promise<string>;
};
type SkillTargetPicker = () => Promise<SkillTarget | null>;

interface PreparedSkill extends SkillPreview {
  replay?: ReplayPlan;
  skill: BuiltSkill;
  planKey: string;
  analysisKey: string;
}

interface BuildOperation {
  canceled: boolean;
  controller: AbortController;
}

export class SkillPreviewExpiredError extends Error {
  constructor() {
    super("This skill preview is no longer current. Review the skill again before placing it.");
    this.name = "SkillPreviewExpiredError";
  }
}

interface LiveBuild extends BaseLive {
  sessionDir: string;
  architecture: SkillArchitecture;
  browserTools?: readonly BrowserSkillTool[];
  holder: { plan: SkillPlan | undefined; submission: SkillSubmission | undefined };
  /** Last plan proposed this build (kept so submit can reference it). */
  lastPlan: SkillPlan | null;
}

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Load a previously built + persisted skill for a session, if any. */
export function loadPersistedSkill(sessionId: string): BuiltSkill | null {
  if (!isValidSessionId(sessionId)) return null;
  const raw = readJson<unknown>(path.join(sessionDir(sessionId), "skill.json"));
  if (!raw) return null;
  const parsed = BuiltSkillSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * 将分析泛化为待审阅方案和技能预览，会话绑定模型配置、分析内容与目标架构。
 * 只有显式确认放置后才写入文件，已审阅内容不因会话释放而重新生成。
 */
export class SkillBuilder extends AgentBuilder<LiveBuild> {
  private readonly previews = new Map<string, PreparedSkill>();
  private readonly operations = new Map<string, BuildOperation>();

  constructor(private readonly emitProgress: (p: SkillBuildProgress) => void, dependencies: BuilderDependencies = {}) {
    super("SkillBuilder", dependencies);
  }

  /** Propose a plan (first pass) or refine the current one with NL feedback. */
  async build(input: SkillBuildInput, browserTools?: readonly BrowserSkillTool[]): Promise<SkillPlan> {
    const { sessionId, architecture, feedback } = input;
    if (this.active.has(sessionId)) throw new Error("A build is already running for this session.");
    requireCatalogue(architecture, "skill");
    const analysis = loadPersistedAnalysis(sessionId);
    if (!analysis) throw new Error("There is no analysis for this recording yet.");

    const operation = this.begin(sessionId);
    this.discardPreview(sessionId);
    try {
      const refining = Boolean(feedback && feedback.trim());
      this.emit(sessionId, "start", refining ? "Refining the plan…" : "Planning the skill…");
      const context = await this.prepareContext(sessionId);
      let live = this.live.get(sessionId);
      const priorPlan = live?.architecture === architecture ? live.lastPlan : null;
      if (!refining || !live || !this.matches(live, architecture, context) || live.browserTools !== browserTools) {
        await this.disposeLive(sessionId); // fresh conversation for a fresh plan
        live = await this.createLive(sessionId, architecture, context, browserTools);
        if (refining) live.lastPlan = priorPlan;
      }
      const kickoff = architecture === BROWSER_SKILL_ARCHITECTURE ? BROWSER_PLAN_PROMPT : KICKOFF_PROMPT;
      const prompt = refining ? renderRefinePrompt(feedback!.trim(), live.lastPlan) : kickoff;
      this.requireActive(operation);
      return await this.runProposeTurn(live, prompt, operation);
    } finally {
      this.finish(sessionId);
    }
  }

  /** Prepare the exact file for optional review, without writing or placing it. */
  async prepare(sessionId: string, editedPlan: SkillPlan): Promise<SkillPreview> {
    const plan = SkillPlanSchema.parse(editedPlan);
    const operation = this.begin(sessionId);
    try {
      let prepared = this.previews.get(sessionId);
      if (!prepared || prepared.planKey !== JSON.stringify(plan) || prepared.analysisKey !== analysisInputKey(this.requireAnalysis(sessionId))) {
        this.discardPreview(sessionId);
        prepared = await this.generate(sessionId, plan, operation);
        this.requireActive(operation);
        if (prepared.analysisKey !== analysisInputKey(this.requireAnalysis(sessionId))) throw new SkillPreviewExpiredError();
        this.previews.set(sessionId, prepared);
        while (this.previews.size > MAX_PREVIEWS) {
          const oldest = this.previews.keys().next().value;
          if (oldest === undefined) break;
          this.previews.delete(oldest);
        }
      }
      this.emit(sessionId, "done", "技能已准备好供审阅，尚未导出任何文件。");
      return { id: prepared.id, markdown: prepared.markdown };
    } finally {
      this.finish(sessionId);
    }
  }

  /** 生成任务说明中的 SKILL.md，不依赖录制回放脚本的可用性。 */
  async generateMarkdown(sessionId: string, plan: SkillPlan, browserTools?: readonly BrowserSkillTool[]): Promise<string> {
    const operation = this.begin(sessionId);
    try {
      const prepared = await this.generate(sessionId, plan, operation, false, browserTools);
      if (prepared.analysisKey !== analysisInputKey(this.requireAnalysis(sessionId))) {
        throw new SkillPreviewExpiredError();
      }
      return prepared.markdown;
    } finally {
      this.finish(sessionId);
    }
  }

  discardPreview(sessionId: string, previewId?: string): void {
    if (previewId === undefined || this.previews.get(sessionId)?.id === previewId) {
      this.previews.delete(sessionId);
    }
  }

  override async cancel(sessionId: string): Promise<void> {
    const operation = this.operations.get(sessionId);
    if (operation) operation.canceled = true;
    await super.cancel(sessionId);
  }

  override async forget(sessionId: string): Promise<void> {
    this.discardPreview(sessionId);
    await this.cancel(sessionId);
    await super.forget(sessionId);
  }

  override async dispose(): Promise<void> {
    for (const operation of this.operations.values()) operation.canceled = true;
    this.previews.clear();
    await super.dispose();
  }

  /** Place a reviewed candidate, or generate and place in one step for direct callers.
   *  The picker runs under the operation guard, before any direct-path generation. */
  async create(
    sessionId: string,
    editedPlan: SkillPlan | undefined,
    target: SkillTarget | SkillTargetPicker,
    previewId?: string,
  ): Promise<{ skill: BuiltSkill; path: string } | null> {
    const plan = editedPlan
      ? SkillPlanSchema.parse(editedPlan)
      : this.live.get(sessionId)?.lastPlan ?? null;
    if (!plan) throw new Error("There is no plan to build from yet.");
    const operation = this.begin(sessionId);
    try {
      let prepared = previewId === undefined ? undefined : this.requirePreview(sessionId, plan, previewId);
      const destination = typeof target === "function" ? await target() : target;
      this.requireActive(operation);
      if (!destination) return null;
      requireTargetPlacement(plan.architecture, "skill", destination.kind);
      if ("save" in destination && previewId === undefined) throw new SkillPreviewExpiredError();
      if (previewId !== undefined) {
        // The folder picker can outlive a discarded or replaced preview.
        prepared = this.requirePreview(sessionId, plan, previewId);
      } else {
        this.discardPreview(sessionId);
        prepared = await this.generate(sessionId, plan, operation);
      }
      this.requireActive(operation);
      if (!prepared) throw new Error("There is no prepared skill to place.");
      if (prepared.analysisKey !== analysisInputKey(this.requireAnalysis(sessionId))) throw new SkillPreviewExpiredError();
      const browserStorage = "save" in destination;
      const exportPath = "save" in destination
        ? await destination.save(prepared.skill.name, prepared.markdown, prepared.id, prepared.replay)
        : this.exportSkillTo(prepared.skill, destination.dir, prepared.markdown, prepared.replay);
      // 文件落盘后提交结果优先于迟到的取消；保留预览标识可让失败后的重试复用同一次保存。
      const finalSkill: BuiltSkill = { ...prepared.skill, exportedPath: exportPath, exportedAt: Date.now(), ...(browserStorage ? { storage: "browser" as const } : {}) };
      this.persist(sessionDir(sessionId), finalSkill);
      this.discardPreview(sessionId);
      this.emit(
        sessionId,
        "done",
        browserStorage ? `技能已保存到浏览器技能库：${exportPath}` : `Skill exported to ${exportPath}`,
      );
      return { skill: finalSkill, path: exportPath };
    } finally {
      this.finish(sessionId);
    }
  }

  // --- internals -----------------------------------------------------------

  private begin(sessionId: string): BuildOperation {
    if (this.active.has(sessionId)) throw new Error("Wait for the current step to finish.");
    const operation: BuildOperation = { canceled: false, controller: this.startOperation(sessionId) };
    this.operations.set(sessionId, operation);
    return operation;
  }

  private finish(sessionId: string): void {
    const operation = this.operations.get(sessionId);
    if (operation) this.finishOperation(sessionId, operation.controller);
    this.operations.delete(sessionId);
  }

  private requireActive(operation: BuildOperation): void {
    if (operation.canceled) throw new Error("Skill build canceled.");
    operation.controller.signal.throwIfAborted();
  }

  private requirePreview(sessionId: string, plan: SkillPlan, id: string): PreparedSkill {
    const prepared = this.previews.get(sessionId);
    if (!prepared || prepared.id !== id || prepared.planKey !== JSON.stringify(plan) ||
        prepared.analysisKey !== analysisInputKey(this.requireAnalysis(sessionId))) {
      throw new SkillPreviewExpiredError();
    }
    return prepared;
  }

  private async generate(
    sessionId: string,
    plan: SkillPlan,
    operation: BuildOperation,
    includeReplay = true,
    browserTools?: readonly BrowserSkillTool[],
  ): Promise<PreparedSkill> {
    const context = await this.prepareContext(sessionId);
    let live = this.live.get(sessionId);
    if (live && (!this.matches(live, plan.architecture, context) || live.browserTools !== browserTools)) {
      await this.disposeLive(sessionId);
      live = undefined;
    }
    this.requireActive(operation);
    if (!live) live = await this.createLive(sessionId, plan.architecture, context, browserTools);
    this.requireActive(operation);
    live.lastPlan = plan;
    this.emit(sessionId, "drafting", "Writing the skill…");
    live.holder.submission = undefined;
    const browser = plan.architecture === BROWSER_SKILL_ARCHITECTURE;
    const prompt = browser ? BROWSER_CREATE_PROMPT : CREATE_PROMPT;
    await live.agent.run(`${prompt}\n\n${renderPlanForPrompt(plan)}`, {
      signal: operation.controller.signal,
      allowedTools: browser ? ["get_analysis", "submit_skill"] : ["get_analysis", "get_timeline", "submit_skill"],
      isComplete: () => live!.holder.submission !== undefined,
      finalizePrompt: browser ? "调用 submit_skill 提交浏览器执行步骤。"
        : "请调用 submit_skill 提交严格遵循用户确认方案的技能正文。",
    });
    this.requireActive(operation);
    const submission = live.holder.submission as SkillSubmission | undefined;
    if (!submission) throw new Error("The agent finished without submitting a skill.");
    const unknownTokens = unresolvedTokens(submission.body, plan.values);
    if (unknownTokens.length) {
      log.warn(`skill body references unknown value tokens: ${unknownTokens.map((t) => `{{${t}}}`).join(", ")}`);
    }
    const finalSubmission: SkillSubmission = {
      name: plan.name,
      description: plan.description,
      allowedTools: submission.allowedTools.length ? submission.allowedTools : plan.allowedTools,
      body: submission.body,
    };
    const skill = toBuiltSkill(sessionId, plan.architecture, finalSubmission, plan);
    const replay = includeReplay ? readReplayPlan(sessionDir(sessionId)) : undefined;
    return { id: randomUUID(), skill, planKey: JSON.stringify(plan), analysisKey: context.analysisKey,
      markdown: replayMarkdown(renderSkillMarkdown(skill), replay), replay };
  }

  private emit(sessionId: string, phase: SkillBuildProgress["phase"], message: string): void {
    this.emitProgress({ sessionId, phase, message });
  }

  private async createLive(
    sessionId: string,
    architecture: SkillArchitecture,
    context: BuilderContext,
    browserTools?: readonly BrowserSkillTool[],
  ): Promise<LiveBuild> {
    const dir = sessionDir(sessionId);
    const analysis = context.analysis;
    const browser = architecture === BROWSER_SKILL_ARCHITECTURE;
    if (browser && !browserTools?.length) throw new Error("缺少当前浏览器的工具能力。");

    const holder: LiveBuild["holder"] = { plan: undefined, submission: undefined };
    const tools = [
      ...createReadTools({
        sessionDir: dir,
        analysis,
        browser,
        onProgress: (m) => this.emit(sessionId, "working", m),
      }),
      ...createSkillBuilderTools({
        architecture,
        browserToolNames: browserTools?.map(({ name }) => name),
        onProgress: (m) => this.emit(sessionId, "working", m),
        onPlan: (p) => {
          holder.plan = p;
        },
        onSubmit: (s) => {
          holder.submission = s;
        },
      }),
    ];

    const catalogue = requireCatalogue(architecture, "skill").content;
    const instructions = browser ? BROWSER_SKILL_BUILDER_INSTRUCTIONS : SKILL_BUILDER_INSTRUCTIONS;
    const sections = [instructions, catalogue];
    if (browser && browserTools) {
      const toolDescriptions = browserTools.map(({ name, description, inputSchema }) =>
        `- ${name}：${description}\n  参数：${JSON.stringify(inputSchema)}`);
      sections.push(`## 当前 BrowserOS 智能体工具\n${toolDescriptions.join("\n")}`);
    }

    const agent = await this.createAgent(sessionId, context, tools, sections.join("\n\n"));

    const live: LiveBuild = {
      sessionId,
      sessionDir: dir,
      architecture,
      browserTools,
      agent,
      configVersion: context.snapshot.version,
      analysisKey: context.analysisKey,
      holder,
      lastPlan: null,
    };
    this.registerLive(live);
    return live;
  }

  private async runProposeTurn(
    live: LiveBuild,
    prompt: string,
    operation: BuildOperation,
  ): Promise<SkillPlan> {
    live.holder.plan = undefined;
    this.emit(live.sessionId, "working", "正在思考…");
    const browser = live.architecture === BROWSER_SKILL_ARCHITECTURE;
    await live.agent.run(prompt, {
      signal: operation.controller.signal,
      allowedTools: browser ? ["get_analysis", "propose_plan"] : ["get_analysis", "get_timeline", "propose_plan"],
      isComplete: () => live.holder.plan !== undefined,
      finalizePrompt: browser ? "调用 propose_plan 提交按网页顺序执行的浏览器工具计划。"
        : "请调用 propose_plan 提交供用户审阅的技能方案，不要生成技能正文。",
    });
    this.requireActive(operation);
    const plan = live.holder.plan;
    if (!plan) throw new Error("The agent finished without proposing a plan.");
    live.lastPlan = plan;
    this.emit(live.sessionId, "done", "Plan ready for your review.");
    return plan;
  }

  /** Export (download) the SKILL.md into a user-picked folder as `<baseDir>/<name>/SKILL.md`;
   *  returns its path. Always picks a fresh, non-colliding subfolder within `baseDir`. */
  private exportSkillTo(skill: BuiltSkill, baseDir: string, markdown: string, replay?: ReplayPlan): string {
    const name = slugifySkillName(skill.name);
    let dir = path.join(baseDir, name);
    if (existsSync(dir)) {
      let n = 2;
      while (existsSync(path.join(baseDir, `${name}-${n}`))) n++;
      dir = path.join(baseDir, `${name}-${n}`);
    }
    mkdirSync(dir, { recursive: true });
    if (replay) {
      const scripts = path.join(dir, "scripts");
      mkdirSync(scripts);
      writeFileSync(path.join(scripts, "replay.json"), JSON.stringify(replay, null, 2));
      writeFileSync(path.join(scripts, "replay.py"), replayPythonSource());
    }
    const file = path.join(dir, "SKILL.md");
    writeFileSync(file, markdown);
    return file;
  }

  private persist(dir: string, skill: BuiltSkill): void {
    try {
      writeFileSync(path.join(dir, "skill.json"), JSON.stringify(skill, null, 2));
    } catch (err) {
      log.error("保存技能记录失败", { function: "SkillBuilder.persist", dir, ...aiErrorDiagnostic(err) });
      throw new Error("无法保存技能记录，请检查录制目录权限和磁盘空间。");
    }
  }
}

/** Render the final, user-edited plan into a compact spec the create turn builds from. */
function renderPlanForPrompt(plan: SkillPlan): string {
  const lines = [`标题：${plan.title}`, `名称：${plan.name}`, `描述：${plan.description}`];
  if (plan.generalization) lines.push(`泛化方式：${plan.generalization}`);
  if (plan.values.length) {
    lines.push(
      "",
      "固定值（正文中必须使用对应的 {{id}} 引用，不得自行写入字面值）：",
    );
    for (const v of plan.values) lines.push(`- {{${v.id}}}${v.name ? ` — ${v.name}` : ""}`);
  }
  if (plan.steps.length) {
    lines.push("", "步骤（按顺序）：");
    plan.steps.forEach((s, idx) => {
      const head = [s.title, s.text].filter(Boolean).join(" — ");
      const bits = [`${idx + 1}. (${s.kind}) ${head}`];
      if (s.tools.length) bits.push(`[tools: ${s.tools.join(" → ")}]`);
      lines.push(bits.join(" "));
    });
  }
  if (plan.allowedTools.length) lines.push("", `allowed-tools: ${plan.allowedTools.join(", ")}`);
  return lines.join("\n");
}

function renderRefinePrompt(feedback: string, prior: SkillPlan | null): string {
  const lines = [
    "用户已审阅提出的计划并要求修改。请修订计划，然后",
    "再次调用 propose_plan，暂时不要编写技能正文。",
    "",
  ];
  if (prior) {
    lines.push(`当前计划：${prior.title}（${prior.name}）`);
    lines.push(`- generalization（泛化方式）：${prior.generalization || "（无）"}`);
    if (prior.values.length) {
      lines.push(`- values（固定值）：${prior.values.map((v) => v.name || v.id).join(", ")}`);
    }
    lines.push("");
  }
  lines.push(`用户反馈：${feedback}`);
  return lines.join("\n");
}
