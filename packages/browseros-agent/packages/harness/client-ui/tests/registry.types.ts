import type { BrowserTurnProgressSource } from '../src/browser-progress'
import type { ExpertResult, ExpertResultSource } from '../src/expert-turn'
import type {
  SlotOutlet,
  SlotProps,
  SlotRegistrar,
  SlotRegistry,
} from '../src/slots'
import type {
  WorkspacePreview,
  WorkspaceTaskProgressSource,
} from '../src/workspace-progress'

// 只由 tsc 验证插件与 Shell 的两侧契约。
declare const slots: SlotRegistrar
declare const registry: SlotRegistry
declare const outlet: typeof SlotOutlet
const name = 'sidebar.header'
const component = () => null

slots.register({
  name,
  id: 'tools',
  component(props) {
    props.openToolsAndSkills()
    // @ts-expect-error 停止由 Shell 控制
    props.stop()
    // @ts-expect-error 审批由 Shell 控制
    props.approve()
    return null
  },
})
// @ts-expect-error 列表项必须有 id
slots.register({ name, component })
// @ts-expect-error 不能通过 priority 覆盖另一个插件
slots.register({ name, component, id: 'tools', priority: 1 })
// @ts-expect-error 不能替换根布局
slots.register({ name: 'root', id: 'takeover', component })
// @ts-expect-error 不能使用 Shell 未提供的 props
slots.register({ name, id: 'bad', component: (_: { send(): void }) => null })
const resultSlot = 'sidebar.expert-result'
declare const result: ExpertResult
declare const results: ExpertResultSource
const target = result.target
const params = { name: resultSlot, registry, ownerProps: { result } } as const
const renderer = {
  name: resultSlot,
  component,
  schemaVersion: 1,
  key: 'r',
} as const
// @ts-expect-error keyed 注册需要 key
slots.register({ name: resultSlot, schemaVersion: 1, target, component })
// @ts-expect-error 需要明确的 Schema 版本
slots.register({ name: resultSlot, key: 'r', target, component })
// @ts-expect-error 必须绑定原专家及回执版本
slots.register(renderer)
slots.register({
  ...renderer,
  target,
  component(props: SlotProps<typeof resultSlot>) {
    // @ts-expect-error 正文是快照
    props.result.text = 'override'
    // @ts-expect-error 无法修改原专家版本
    props.result.target.expertRevision = 'other'
    // @ts-expect-error 不提供任务句柄
    props.result.taskId
    // @ts-expect-error 不提供签名通道
    props.client
    // @ts-expect-error 发送动作属于 Shell
    props.send()
    // @ts-expect-error 不提供审批、停止或远端管理
    props.answer()
    // @ts-expect-error 只读数据源不能查询远端
    results.refreshTask()
    return null
  },
})
// @ts-expect-error header 只能由提供了受控动作的 Shell 渲染
outlet({ name, registry })
// @ts-expect-error 缺少 renderer key
outlet({ ...params, schemaVersion: 1 })
// @ts-expect-error 缺少 schemaVersion
outlet({ ...params, entryKey: 'r' })
// @ts-expect-error 缺少已核验快照
outlet({ name: resultSlot, registry, entryKey: 'r', schemaVersion: 1 })
outlet({ ...params, entryKey: 'r', schemaVersion: 1 })

const progress = 'sidebar.task-progress'
const tabs = 'sidebar.expert-tabs'
// @ts-expect-error 专家标签必须提供本地文案
slots.register({ name: tabs, id: 'local/archive/skills', component })
slots.register({
  name: tabs,
  id: 'local/archive/skills',
  label: '技能',
  component(props) {
    // @ts-expect-error 不能查询其他专家
    props.readSkills('other', new AbortController().signal)
    // @ts-expect-error 不提供签名身份和请求通道
    props.scope
    // @ts-expect-error 不能直接执行专家技能
    props.startTask()
    return null
  },
})
// @ts-expect-error 只允许渲染指定标签，禁止全列表广播
outlet({
  name: tabs,
  registry,
  ownerProps: {
    expertId: 'archive',
    expertRevision: 'x',
    readSkills: async () => [],
  },
})
slots.register({
  name: progress,
  id: 'read-only',
  component(props) {
    // @ts-expect-error 同一 list 的业务贡献没有工作区读取动作
    props.workspaceProgress.getSnapshot()
    // @ts-expect-error 同一 list 的业务贡献没有网页摘要读取动作
    props.browserProgress.getSnapshot()
    return null
  },
})
outlet({ name: progress, registry })
declare const source: WorkspaceTaskProgressSource | BrowserTurnProgressSource
// @ts-expect-error 禁止向所有进度贡献广播任务动作
outlet({ name: progress, registry, ownerProps: { workspaceProgress: source } })
const snapshot = source.getSnapshot()
if (snapshot.state === 'available') snapshot.view()
// @ts-expect-error 观察者拿不到专用连接
source.client.request('turn/interrupt')
// @ts-expect-error 不提供原请求或回执
snapshot.receipt
// @ts-expect-error 组件不能自行发布状态
snapshot.state = 'hidden'
// @ts-expect-error 审批答复由设置页管理
snapshot.respondApproval()

declare const preview: WorkspacePreview
// @ts-expect-error 预览不携带文件路径
preview.path
// @ts-expect-error 授予标识留在适配层
preview.workspaceId
// @ts-expect-error 不把目标和连接交给面板
preview.threadId
// @ts-expect-error 只监听失效，不允许操作连接
preview.invalidated.abort()
// @ts-expect-error 已核验正文只读
preview.text = ''
