import type {
  EntryKeyOf,
  KindOptions,
  OwnerOf,
  SlotComponent,
} from '@deepseek-ai/dsh-client-ui-slots'
import type { ExpertResult, ExpertResultTarget } from '../store/expert-result'
import type { ReadSelectedSkills } from '../store/expert-tabs'

// 六个位置由 Shell 声明。业务组件只能获得各自声明的展示数据或受控操作。
const list = { kind: 'list', scope: 'root' } as const
export const sidebarSlots = {
  'sidebar.header': list,
  'sidebar.agent-list': list,
  'sidebar.expert-tabs': list,
  'sidebar.expert-result': { kind: 'keyed', scope: 'root' },
  'sidebar.task-progress': list,
  'sidebar.footer': list,
} as const

export type SlotName = keyof typeof sidebarSlots
// 普通 list 共享 ownerProps。专家标签只把当前版本的读取函数交给选中的一项。
type Owners = {
  'sidebar.header': { readonly openToolsAndSkills: () => void }
  'sidebar.expert-result': { readonly result: ExpertResult }
  'sidebar.expert-tabs': {
    readonly expertId: string
    readonly expertRevision: string
    readonly readSkills: ReadSelectedSkills
  }
}
export type SlotWithOwner = keyof Owners
type SidebarSlots = {
  [K in SlotName]: (typeof sidebarSlots)[K] & {
    owner: K extends SlotWithOwner ? Owners[K] : Record<string, never>
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap extends SidebarSlots {
    root: { kind: 'single'; scope: 'root' }
  }
}

export type SlotMap = SidebarSlots
export type SlotProps<K extends SlotName> = OwnerOf<K>

/** 只接受随应用构建的组件。key 唯一，版本仅用于匹配，不参与占位。 */
export type SlotContribution = {
  [K in SlotName]: {
    readonly name: K
    readonly component: SlotComponent<SlotProps<K>>
  } & Readonly<Omit<KindOptions<K, EntryKeyOf<K>>, 'priority' | 'label'>> &
    (SlotMap[K]['kind'] extends 'keyed'
      ? { readonly schemaVersion: number; readonly target: ExpertResultTarget }
      : K extends 'sidebar.expert-tabs'
        ? { readonly label: string }
        : object)
}[SlotName]
