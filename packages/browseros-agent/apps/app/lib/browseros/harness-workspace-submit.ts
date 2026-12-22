import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { WorkspaceReadForm } from '@browseros/harness-client-ui/workspace-progress'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import {
  type PreparedWorkspaceTask,
  releasesWorkspaceRequest,
  type WorkspaceAdmissions,
  watchWorkspaceAdmissions,
} from './harness-workspace-admission'
import { watchHarnessWorkspaceGrantInvalidation } from './harness-workspace-grant-invalidation'
import {
  dismissPendingHarnessWorkspaceAdmission,
  type PendingHarnessWorkspaceAdmission,
} from './harness-workspace-pending-admission'
import { readRecentHarnessWorkspaceReceipt } from './harness-workspace-receipt'
import {
  chooseHarnessWorkspace,
  createHarnessWorkspaceTaskClient,
  prepareHarnessWorkspaceRead,
  revokeHarnessWorkspace,
} from './harness-workspace-task'

export type WorkspaceGrantState =
  | {
      readonly id: string
      readonly status: 'active' | 'revoking' | 'unconfirmed'
    }
  | {
      readonly id?: never
      readonly status:
        | 'checking'
        | 'disconnected'
        | 'check-failed'
        | 'none'
        | 'revoked'
        | 'stale'
    }

export type { PreparedWorkspaceTask } from './harness-workspace-admission'

export const grantMessages = {
  checking: '正在查询工作区授权',
  disconnected: '连接已断开。可重新连接并查询工作区授权。',
  'check-failed': '未能查询当前工作区授权。可重试查询。',
  none: '当前没有工作区授权',
  active: '已有工作区授权',
  revoking: '正在撤销工作区授权',
  unconfirmed: '撤销工作区授权未确认。可重试撤销。',
  revoked: '已撤销工作区授权',
  stale: '原工作区授权已失效',
} as const

/** 设置页和侧栏各持有一个签名连接。只有 Host 快照能使工作区可用于新提交。 */
export function openWorkspaceReadSession(
  onGrant: (grant: WorkspaceGrantState, previous: WorkspaceGrantState) => void,
  onDisconnect?: () => void,
  clearPreview?: () => void,
) {
  let grant: WorkspaceGrantState = { status: 'checking' }
  let lookup: AbortController | undefined
  let mutation: { invalidated: boolean } | undefined
  let disconnected = false
  let closed = false
  function publish(next: WorkspaceGrantState) {
    if (closed) return
    const previous = grant
    grant = next
    onGrant(next, previous)
  }

  function stopLookup() {
    const previous = lookup
    lookup = undefined
    previous?.abort()
    return !!previous
  }

  async function refresh() {
    if (closed || lookup || mutation) return
    clearPreview?.()
    const request = new AbortController()
    lookup = request
    if (grant.status !== 'checking') publish({ status: 'checking' })
    try {
      const id = await client.readCurrentGrant(request.signal)
      if (lookup !== request) return
      disconnected = false
      publish(id === null ? { status: 'none' } : { id, status: 'active' })
    } catch {
      if (lookup === request)
        publish({ status: disconnected ? 'disconnected' : 'check-failed' })
    } finally {
      if (lookup === request) lookup = undefined
    }
  }

  function invalidate() {
    if (closed || (disconnected && !lookup)) return
    stopLookup()
    if (mutation) {
      clearPreview?.()
      mutation.invalidated = true
    } else void refresh()
  }

  const client = createHarnessWorkspaceTaskClient(() => {
    if (closed) return
    disconnected = true
    stopLookup()
    clearPreview?.()
    publish({ status: 'disconnected' })
    onDisconnect?.()
  }, invalidate)
  const unwatch = watchHarnessWorkspaceGrantInvalidation(() => {
    if (!client.hasGrantWatch) invalidate()
  })
  void refresh()

  // 提取 NativeDirectoryFlow 的单次选择和卸载保护。原生对话框只能从点击同步打开。
  function beginMutation() {
    const interrupted = stopLookup()
    clearPreview?.()
    const operation = { invalidated: false }
    mutation = operation
    return (next?: WorkspaceGrantState) => {
      if (mutation !== operation) return
      mutation = undefined
      if (disconnected) return
      if (
        operation.invalidated ||
        (!next && interrupted) ||
        next?.status === 'active'
      )
        void refresh()
      else if (next) publish(next)
    }
  }

  async function choose() {
    if (closed || mutation) return
    const finish = beginMutation()
    let selected: string | undefined
    try {
      selected = await chooseHarnessWorkspace()
    } finally {
      // 取消选择保留原授权，选择器返回的授予不能覆盖更新的跨页变更。
      finish(selected ? { id: selected, status: 'active' } : undefined)
    }
  }

  async function revoke() {
    if (closed || mutation || !grant.id) return
    const id = grant.id
    const finish = beginMutation()
    publish({ id, status: 'revoking' })
    try {
      const revoked = await revokeHarnessWorkspace(id)
      finish({ status: revoked ? 'revoked' : 'stale' })
    } catch {
      finish({ id, status: 'unconfirmed' })
    }
  }

  async function submit(
    workspaceId: string,
    path: string,
    prepared: PreparedWorkspaceTask | undefined,
    onPrepared: (original: PreparedWorkspaceTask) => void,
  ) {
    const source = grant
    const connection = client.connectionSignal
    const binding = prepared?.binding ?? client.receiptBinding
    if (
      !connection ||
      !binding ||
      source.status !== 'active' ||
      source.id !== workspaceId ||
      (prepared && prepared.request.workspaceId !== workspaceId) ||
      !path.trim()
    )
      throw new Error('工作区提交目标已失效')

    const verify = () => {
      if (
        closed ||
        mutation ||
        grant !== source ||
        connection !== client.connectionSignal ||
        !client.matchesReceiptBinding(binding)
      )
        throw new Error('工作区授权或签名连接已更换')
    }
    verify()
    const original = prepared ?? {
      request: prepareHarnessWorkspaceRead({
        threadId: await client.createThread(connection),
        workspaceId,
        path,
      }),
      binding,
    }
    verify()
    let registered: PendingHarnessWorkspaceAdmission | undefined
    function stale() {
      if (grant === source) publish({ status: 'stale' })
      return { rejected: '原工作区授权已失效。' }
    }
    try {
      if (original.recovered) {
        const result = await client.retryPendingAdmission(
          original.recovered,
          connection,
          verify,
        )
        return result === 'stale-grant' ? stale() : result
      }
      return await client.submit(
        original.request,
        connection,
        (admissionOrder) => {
          // 会话存储可跨越撤权和会话切换。发出前再次核验，重试锁定首次登记。
          if (admissionOrder !== undefined)
            registered = {
              ...binding,
              request: original.request,
              admissionOrder,
            }
          try {
            verify()
          } catch (error) {
            // 新键尚未发出，撤下本次登记。重试中的旧请求仍需保留。
            if (!prepared && registered)
              void dismissPendingHarnessWorkspaceAdmission(registered)
            throw error
          }
          onPrepared(
            registered ? { ...original, recovered: registered } : original,
          )
        },
      )
    } catch (error) {
      if (!(error instanceof JsonRpcResponseError)) throw error
      const data = HarnessErrorDataSchema.safeParse(error.data)
      if (!data.success) throw error
      // 只有明确拒绝首次请求才能撤下登记。重试的拒绝不能证明首次没有接纳。
      let rejection: { rejected: string }
      switch (data.data.code) {
        case HARNESS_ERROR_CODES.STALE_RESOURCE:
          rejection = stale()
          break
        case HARNESS_ERROR_CODES.PERMISSION_DENIED:
          rejection = { rejected: '当前连接无权提交这次读取。' }
          break
        case HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED:
          rejection = { rejected: '当前 Harness 未启用工作区读取。' }
          break
        case HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT:
          rejection = { rejected: '原请求与已接纳记录冲突。' }
          break
        default:
          throw error
      }
      if (!prepared && registered)
        await dismissPendingHarnessWorkspaceAdmission(registered)
      return rejection
    }
  }

  return {
    client,
    choose,
    revoke,
    refresh,
    submit,
    close() {
      closed = true
      mutation = undefined
      unwatch()
      stopLookup()
      client.close()
    },
  }
}

/** 只做输入提示，不解析本机根目录。真实路径、文件身份和访问范围由 Host 核验。 */
function relativePath(path: string) {
  if (!path.trim() || path.includes('\0') || /^([\\/]|[a-z]:)/i.test(path))
    return false
  let depth = 0
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue
    depth += part === '..' ? -1 : 1
    if (depth < 0) return false
  }
  return depth > 0
}

export type WorkspaceSubmissionReceipt = { turnId: string; hint: string }

/** 只在显式展开后连接。会话存储不可用时，未确认的输入只随当前对话保留。 */
export function openSidebarWorkspaceRead(
  publish: (form: WorkspaceReadForm) => void,
  accept: (receipt: WorkspaceSubmissionReceipt) => void,
  local: { current: PreparedWorkspaceTask | undefined },
) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let path = ''
  let grant: WorkspaceGrantState = { status: 'checking' }
  const localOnly = '接纳未确认，记录仅在本页可用。请核对原回执。'
  let notice = local.current ? localOnly : ''
  let busy = false
  let checked = false
  let prepared = local.current
  let recovery: WorkspaceAdmissions = { entries: [], removing: false }
  const session = openWorkspaceReadSession((next) => {
    if (grant.id !== next.id) path = ''
    grant = next
    admissions.cancel()
    // 换票后仍须查原回执。核对为空后重查同一授予，无需再核对一次。
    if (next.status === 'disconnected') checked = false
    render()
  })
  const { client } = session
  const admissions = watchWorkspaceAdmissions(
    client,
    (next) => {
      recovery = next
      render()
    },
    (target) => {
      if (releasesWorkspaceRequest(prepared, target)) releaseInput()
    },
  )

  function releaseInput() {
    prepared = local.current = undefined
    admissions.track(undefined)
    checked = false
    notice = path = ''
  }

  function blocked() {
    return (
      signal.aborted || busy || recovery.removing || !!recovery.confirmation
    )
  }

  async function act(work: () => Promise<void>, failure: string) {
    if (blocked()) return
    busy = true
    notice = ''
    render()
    try {
      await work()
    } catch {
      if (!signal.aborted) notice = failure
    } finally {
      busy = false
      render()
    }
  }

  async function accepted(receipt: TurnStartResult) {
    local.current = undefined
    const saved = await readRecentHarnessWorkspaceReceipt()
    if (signal.aborted) return
    const same =
      saved &&
      client.matchesReceiptBinding(saved) &&
      saved.receipt.threadId === receipt.threadId &&
      saved.receipt.turnId === receipt.turnId &&
      saved.receipt.acceptedSeq === receipt.acceptedSeq
    accept({
      turnId: receipt.turnId,
      hint: same ? '可在上方查看进度' : '最近入口未确认',
    })
  }

  async function check(selected?: PendingHarnessWorkspaceAdmission) {
    checked = false
    const target = selected ?? prepared
    if (!target) return
    const restored = await admissions.check(target, signal)
    if (signal.aborted || restored === undefined) return
    if (restored && 'saved' in restored) return accepted(restored.saved.receipt)
    if (selected) {
      if (!restored) {
        notice = '原待核对记录已变更，请检查最近任务。'
        return
      }
      const { pending, binding } = restored
      prepared = { request: pending.request, recovered: pending, binding }
      admissions.track(pending)
      path = ''
    }
    checked = true
    notice = '当前未查到原接纳回执。可再次核对，原授权有效时也可重试原请求。'
  }

  async function submit(workspaceId: string) {
    const previous = prepared
    let originalSent = false
    checked = false
    let result: Awaited<ReturnType<typeof session.submit>>
    try {
      result = await session.submit(
        workspaceId,
        previous?.request.path ?? path,
        previous,
        (original) => {
          originalSent = true
          prepared = original
          local.current = original.recovered ? undefined : original
          admissions.track(original.recovered)
        },
      )
    } catch {
      // 另一页已移除或结清时，迟到的断连不能重新冻结输入。
      if (!prepared && (previous || originalSent)) return
      if (!prepared) throw new Error('读取提交前未成功')
      notice = prepared.recovered ? '接纳未确认，请核对原回执。' : localOnly
      return
    }
    if (signal.aborted) return
    if (result && 'rejected' in result) {
      if (!previous) prepared = local.current = undefined
      notice = result.rejected
    } else if (result) await accepted(result)
    else if (prepared) notice = '原请求未重新发送，可继续核对。'
  }

  function describeInput(valid: boolean) {
    if (
      prepared &&
      checked &&
      grant.status === 'active' &&
      prepared.request.workspaceId !== grant.id
    )
      return '工作区授权已更换，只能核对原回执。'
    if (!prepared && path && !valid) return '请输入工作区内的文件相对路径。'
    return notice
  }

  function render() {
    if (signal.aborted) return
    const source = grant
    const input = path
    const connected = !!client.receiptBinding
    if (
      connected &&
      prepared &&
      !client.matchesReceiptBinding(prepared.binding)
    ) {
      releaseInput()
    }
    const original = prepared
    const active = source.status === 'active'
    const available =
      source.status === 'check-failed' || source.status === 'disconnected'
    const valid = relativePath(path)
    const canSubmit =
      active &&
      !recovery.removing &&
      !recovery.confirmation &&
      (original
        ? checked &&
          original.request.workspaceId === source.id &&
          client.matchesReceiptBinding(original.binding)
        : valid)
    const checks =
      original || !connected
        ? []
        : recovery.entries
            .filter((entry) => client.matchesReceiptBinding(entry))
            .map((entry) => ({
              key: String(entry.admissionOrder),
              path: entry.request.path,
              check: () => {
                if (
                  !prepared &&
                  client.matchesReceiptBinding(entry) &&
                  recovery.entries.includes(entry)
                )
                  void act(() => check(entry), '未能核对原读取，请重试。')
              },
              requestDismiss() {
                if (!blocked() && !prepared && grant === source)
                  admissions.requestDismiss(entry)
              },
            }))
    publish({
      grant: grantMessages[source.status],
      path: original ? (connected ? original.request.path : '') : path,
      notice: [recovery.problem, describeInput(valid)]
        .filter(Boolean)
        .join(' '),
      confirmation: recovery.confirmation,
      retryList: recovery.retry,
      busy:
        busy ||
        recovery.removing ||
        source.status === 'checking' ||
        source.status === 'revoking',
      hasGrant: !!source.id,
      locked:
        !active || !!original || !!recovery.confirmation || recovery.removing,
      prepared: !!original,
      checks,
      canSubmit,
      edit(value) {
        if (blocked() || grant !== source || !active || prepared) return
        path = value
        notice = ''
        render()
      },
      choose() {
        if (grant === source && !prepared)
          void act(session.choose, '无法选择工作区，请重试。')
      },
      ...(source.id &&
        typeof globalThis.chrome?.browserOS?.revokeHarnessWorkspace ===
          'function' && {
          revoke() {
            if (grant === source) void act(session.revoke, '撤销授权未确认。')
          },
        }),
      ...(available && {
        refresh() {
          if (!blocked() && grant === source) void session.refresh()
        },
      }),
      submit() {
        if (
          canSubmit &&
          source.id &&
          grant === source &&
          prepared === original &&
          (original ? checked : input === path)
        )
          void act(() => submit(source.id), '未能提交，请检查授权和连接。')
      },
      ...(original && {
        requestDismiss() {
          if (!blocked() && prepared === original && grant === source)
            admissions.requestDismiss(original)
        },
        check() {
          if (prepared === original)
            void act(() => check(), '未能核对原回执，请重试。')
        },
        ...(original.recovered && {
          back() {
            if (blocked() || prepared !== original) return
            releaseInput()
            render()
          },
        }),
      }),
    })
  }

  render()
  return () => {
    lifetime.abort()
    admissions.close()
    session.close()
  }
}
