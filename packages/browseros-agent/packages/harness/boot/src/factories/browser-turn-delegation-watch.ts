import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  BrowserTurnDelegationReadResult,
  BrowserTurnDelegationWatchResult,
} from '@browseros/harness-protocol/app/browser-turn'
import { sameThreadGrant } from './authorized-thread-read'
import { createCommitWake } from './thread-commit-wake'

/** 子线程只存在于 Host 读视图。结束监听以原根 Turn 为准。 */
export interface DelegationView {
  readonly projection: BrowserTurnDelegationReadResult
  readonly childThreadId: string | undefined
  readonly ended: boolean
}
type Authorized = { scope: PersistenceScope; data: DelegationView }
type Watch = NonNullable<HarnessPersistence['watchThreadCommits']>
type Inspect = (
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<Authorized>>

/** 两条流分别比较。提交提示可能重复或来自未确认提交，不能替代持久读取。 */
function advanced(before: DelegationView, next: DelegationView) {
  const a = before.projection
  const b = next.projection
  const oldChild = a.delegation?.child?.throughSeq ?? 0
  const newChild = b.delegation?.child?.throughSeq ?? 0
  if (
    a.threadId !== b.threadId ||
    a.turnId !== b.turnId ||
    a.acceptedSeq !== b.acceptedSeq ||
    (before.childThreadId && before.childThreadId !== next.childThreadId) ||
    b.throughSeq < a.throughSeq ||
    newChild < oldChild
  )
    throw new Error('委派观察目标或水位发生冲突')
  return a.throughSeq !== b.throughSeq || oldChild !== newChild
}

/** 先验证原接纳，再跟踪根与至多一个已核实的子线程。null 表示原根已结束。 */
export async function observeDelegation(
  watch: Watch,
  inspect: Inspect,
  changed: (hint: BrowserTurnDelegationWatchResult) => void,
  fail: () => void,
  options: RuntimeReadOptions,
): Promise<RuntimeResult<{ close(): Promise<void> } | null>> {
  const initial = await inspect(options)
  options.signal?.throwIfAborted()
  if (!initial.ok) return initial
  const { scope, data } = initial.value
  if (data.ended) return { ok: true, value: null }

  const lifetime = new AbortController()
  const { signal } = lifetime
  const { profileId } = scope.principal
  let previous = data
  let unwatchRoot: (() => void) | undefined
  let unwatchChild: (() => void) | undefined
  const { wake, drained } = createCommitWake(signal, recheck, () => {
    detach()
    fail()
  })

  function detach() {
    if (signal.aborted) return
    lifetime.abort()
    unwatchRoot?.()
    unwatchChild?.()
  }

  function bindChild(view: DelegationView) {
    if (unwatchChild || !view.childThreadId) return
    unwatchChild = watch(profileId, view.childThreadId, wake)
    // 子接纳到安装监听之间可能已经提交 AX 派发，必须补查一次。
    wake()
  }

  async function recheck() {
    const result = await inspect({ signal })
    if (signal.aborted) return
    if (!result.ok || !sameThreadGrant(scope, result.value.scope))
      throw new Error('委派观察授权已变更')
    const next = result.value.data
    const progressed = advanced(previous, next)
    if (next.ended) {
      detach()
      changed({ status: 'ended' })
      return
    }
    bindChild(next)
    previous = next
    if (progressed) changed({ status: 'watching' })
  }

  try {
    unwatchRoot = watch(profileId, data.projection.threadId, wake)
    bindChild(data)
    wake()
  } catch (error) {
    detach()
    throw error
  }
  return {
    ok: true,
    value: {
      async close() {
        detach()
        await drained()
      },
    },
  }
}
