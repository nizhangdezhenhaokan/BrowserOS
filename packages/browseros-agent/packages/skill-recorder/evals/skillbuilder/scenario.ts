import type { AnalysisSubmission } from "../../common/analysis";
import type { SkillArchitecture } from "../../common/skill";

/** 通用技能评估要求正确的工具选择、固定值及计算与操作分类。 */
export interface SkillRubric {
  /**
   * 每组包含同类工具或调用方式的关键词；方案步骤或权限中必须命中每组至少一项。
   * 匹配不区分大小写，例如 [["http", "curl", "requests"], ["python", "csv"]]。
   */
  mustUseAny: string[][];
  /** None of these may appear in the steps or allowed-tools — signals of the WRONG tool. */
  forbidden: string[];
  /** The plan must declare at least this many fixed values. Default 0. */
  minValues?: number;
  /** The plan must contain at least this many `calculation` steps. Default 1. */
  minCalculations?: number;
  /** The plan must contain at least this many `action` steps. Default 1. */
  minActions?: number;
}

export interface SkillBuilderScenario {
  /** Slug used for the session id and result keys. */
  id: string;
  /** Human-readable title. */
  title: string;
  /** Which target agent's catalogue the builder generalizes against. */
  architecture: SkillArchitecture;
  /** 目标执行环境的操作系统，用于选择命令格式。 */
  platform: NodeJS.Platform;
  /** Ground-truth description of the task (for docs + humans reading failures). */
  truth: string;
  /** The approved analysis fed to the builder, exactly as the describer would emit it. */
  analysis: AnalysisSubmission;
  rubric: SkillRubric;
}
