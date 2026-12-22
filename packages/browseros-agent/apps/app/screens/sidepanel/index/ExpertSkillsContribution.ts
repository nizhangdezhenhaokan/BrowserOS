import {
  ExpertSkillsPanel,
  type ExpertTabBinding,
} from '@browseros/harness-client-ui/agent-list'
import { expertTabId } from '@browseros/harness-client-ui/slots'

const pluginId = 'browseros.a2a'

/** 只使用随 WXT 打包的组件与标签文案，远端不参与组件解析。 */
export const expertTabBindings: readonly ExpertTabBinding[] = [
  {
    pluginId,
    register(slots, expertId) {
      slots.register({
        name: 'sidebar.expert-tabs',
        id: expertTabId(pluginId, expertId, 'skills'),
        order: 10,
        label: '技能详情',
        component: ExpertSkillsPanel,
      })
    },
  },
]
