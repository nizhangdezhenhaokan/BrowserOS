import type { ExpertTaskObservation } from '@browseros/harness-protocol/app/expert-task'
import type {
  ExpertFirstReply,
  ExpertTurnSelection,
} from '@browseros/harness-protocol/app/expert-turn'
import type { PresentationSource } from '../plugins/runtime'
import type { ExpertTaskSnapshot } from './expert-turn'

/** 本地展示契约。版本 1 只支持签名回执中的外部纯文本，不从内容推断结构或渲染器。 */
export const EXPERT_RESULT_SCHEMA_VERSION = 1
export type ExpertResultTarget = Readonly<
  ExpertTurnSelection & {
    origin: 'first' | 'query' | 'cancel'
    version: number
  }
>

export type ExpertResult = Readonly<
  {
    target: ExpertResultTarget
    schemaVersion: typeof EXPERT_RESULT_SCHEMA_VERSION
    source: ExpertTaskObservation['source']
    text: string
  } & ({ kind: 'message' } | Pick<ExpertTaskObservation, 'kind' | 'state'>)
>

// 仅供 Shell 查找当前投影的授权，Slot 只拿到拷贝的公开结果。
const owners = new WeakMap<ExpertResult, PresentationSource>()
export function resultPresentation(result: ExpertResult) {
  return owners.get(result)
}

/** 仅此处组装展示快照。结果组件拿不到任务句柄、审批、请求、凭据或控制函数。 */
export function expertResults({
  phase,
}: Pick<ExpertTaskSnapshot, 'phase'>): readonly ExpertResult[] | undefined {
  if (phase.state !== 'ready') return
  const { view, presentation } = phase
  const first = view.reply
  if (
    !first ||
    first.kind === 'unconfirmed' ||
    view.decision?.decision !== 'approve_once'
  )
    return
  const { expertId, expertRevision } = view
  function project(
    origin: ExpertResultTarget['origin'],
    version: number,
    value: Exclude<ExpertFirstReply, { kind: 'unconfirmed' }>,
  ): ExpertResult {
    const item: ExpertResult = Object.freeze({
      target: Object.freeze({ expertId, expertRevision, origin, version }),
      schemaVersion: EXPERT_RESULT_SCHEMA_VERSION,
      source: value.source,
      text: value.text,
      ...(value.kind === 'message'
        ? { kind: value.kind }
        : { kind: value.kind, state: value.state }),
    })
    if (presentation) owners.set(item, presentation)
    return item
  }

  // 首次版本是发送线程的快照水位。只有查询与取消位于同一条管理线程，能比较版本。
  const original = project('first', view.throughSeq, first)
  const observations: ExpertResult[] = []
  const task = phase.remote
  if (first.kind === 'task' && task && task !== 'unavailable') {
    if (task.latest)
      observations.push(project('query', task.observedVersion, task.latest))
    const receipt = task.cancellation?.receipt
    if (receipt?.outcome === 'settled' && receipt.observation)
      observations.push(project('cancel', receipt.version, receipt.observation))
  }
  observations.sort((a, b) => b.target.version - a.target.version)
  return Object.freeze([...observations, original])
}
