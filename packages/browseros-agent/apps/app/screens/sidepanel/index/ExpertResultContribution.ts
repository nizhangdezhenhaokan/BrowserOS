import {
  ExpertAnswerText,
  type ExpertRendererBinding,
  ExpertReportText,
} from '@browseros/harness-client-ui/expert-turn'

/** 对应受信任配置示例中的本地专家 ID。版本固定在组件实际支持的文本契约。 */
export const expertResultBindings: readonly ExpertRendererBinding[] = [
  {
    pluginId: 'browseros.reports',
    expertId: 'reports',
    key: 'reports.text',
    schemaVersion: 1,
    component: ExpertReportText,
  },
  {
    pluginId: 'browseros.support',
    expertId: 'support',
    key: 'support.answer',
    schemaVersion: 1,
    component: ExpertAnswerText,
  },
]
