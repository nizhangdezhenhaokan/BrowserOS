/** 通用技能经审阅后保存到浏览器技能库，弹窗与主页面共用操作定义。 */
import {
  buildTargetFor,
  type BuildTarget,
  type SkillArchitecture,
} from "../common/architecture-registry";
import type { SkillPlacement } from "../common/ipc";

export interface SkillPlacementAction {
  placement: SkillPlacement;
  primary: boolean;
  label: string;
  title: string;
}

export interface SkillPlacementModel {
  defaultPlacement: SkillPlacement;
  actions: readonly SkillPlacementAction[];
}

export function skillTargetFor(architecture: SkillArchitecture): BuildTarget {
  return buildTargetFor(architecture, "skill");
}

/** 仅声明已实现的导出能力，避免界面暴露宿主专用安装操作。 */
export function skillPlacementModel(target: BuildTarget): SkillPlacementModel {
  if (!target.enabled || target.placements.length !== 1 || target.placements[0] !== "export") {
    throw new Error(`技能目标“${target.label}”必须支持通用技能导出。`);
  }
  return {
    defaultPlacement: "export",
    actions: [{
      placement: "export",
      primary: true,
      label: "保存到浏览器技能库",
      title: "审阅并确认后，将 SKILL.md 保存到浏览器的 .skills 目录",
    }],
  };
}
