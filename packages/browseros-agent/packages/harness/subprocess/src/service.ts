import { isAbsolute, parse } from 'node:path'
import type { SandboxService } from '@browseros/harness-sandbox/api'
import type {
  LocalCommand,
  LocalOutcome,
  LocalStdioProcess,
  ProcessExit,
  StdioProcessAdmission,
  SubprocessGrant,
  SubprocessIntent,
  SubprocessResult,
  SubprocessService,
} from './api'
import { startLocalStdio, startLocalSubprocess } from './backends/local'

interface SubprocessOptions {
  readonly hostEpoch: string
  readonly maxActive: number
  readonly now: () => number
  readonly scheduleDeadline: (
    deadlineAt: number,
    onDue: () => void,
  ) => () => void
  /** Host 装配与文件服务共用同一执行租约入口。 */
  readonly sandbox: Pick<SandboxService, 'acquire'> &
    Partial<Pick<SandboxService, 'acquireTurn'>>
  /** 后端只在确认原任务退出和关闭管道后返回。 */
  readonly run?: (
    command: LocalCommand,
    signal: AbortSignal,
  ) => Promise<LocalOutcome>
  /** 双向协议入口由可信 Host 选择进程后端。 */
  readonly startStdio?: (
    command: LocalCommand,
    signal: AbortSignal,
  ) => LocalStdioProcess | null
}

const MAX_OUTPUT_BYTES = 1024 * 1024

/** 无效时钟归入执行控制失败，调用和派发共用同一约束。 */
function processTimestamp(now: () => number) {
  const at = now()
  if (!Number.isSafeInteger(at) || at < 0) throw new Error('进程时钟无效')
  return at
}

/** 进程只使用调用、Turn 和固定命令期限的交集。 */
function processDeadline(
  intent: SubprocessIntent,
  startedAt: number,
  timeoutMs: number,
) {
  const deadline = Math.min(
    intent.deadlineAt,
    intent.context.deadlineAt ?? Number.MAX_SAFE_INTEGER,
    Math.min(Number.MAX_SAFE_INTEGER, startedAt + timeoutMs),
  )
  if (!Number.isSafeInteger(deadline)) throw new Error('进程期限无效')
  return deadline
}

function audienceKey(
  commandId: string,
  {
    principal,
    authorization,
  }: Pick<SubprocessGrant, 'principal' | 'authorization'>,
  mode: 'tool' | 'stdio' = 'tool',
) {
  const parts = [
    principal.profileId,
    principal.subjectId,
    authorization.scopeId,
    authorization.policyRevision,
    commandId,
  ]
  if (parts.some((part) => typeof part !== 'string' || !part.trim()))
    throw new Error('命令授权范围无效')
  return JSON.stringify([mode, ...parts])
}

/** Windows 根相对路径仍依赖当前盘符，固定命令要求完整根。 */
function fixedPath(path: string) {
  return (
    typeof path === 'string' &&
    isAbsolute(path) &&
    (process.platform !== 'win32' || parse(path).root.length > 1)
  )
}

/** 复制 Host 登记的值，派发时也只使用这一份命令与显式环境。 */
function captureCommand(command: LocalCommand): LocalCommand {
  const { executable, cwd, maxOutputBytes } = command
  const args = [...command.args]
  if (
    !fixedPath(executable) ||
    !fixedPath(cwd) ||
    [executable, cwd, ...args].some(
      (value) => typeof value !== 'string' || value.includes('\0'),
    ) ||
    !Number.isSafeInteger(maxOutputBytes) ||
    maxOutputBytes < 0 ||
    maxOutputBytes > MAX_OUTPUT_BYTES
  )
    throw new Error('固定进程配置无效')
  const environment = Object.entries(command.env)
  const names = new Set<string>()
  for (const [name, value] of environment) {
    const key = process.platform === 'win32' ? name.toUpperCase() : name
    if (
      !name ||
      /[=\0]/.test(name) ||
      typeof value !== 'string' ||
      value.includes('\0') ||
      names.has(key)
    )
      throw new Error('固定进程环境无效')
    names.add(key)
  }
  return Object.freeze({
    executable,
    cwd,
    args: Object.freeze(args),
    env: Object.freeze(Object.fromEntries(environment)),
    maxOutputBytes,
  })
}

/** 一次 Host 持有一组命令授权与原执行任务。 */
export function createSubprocessService({
  hostEpoch,
  maxActive,
  now,
  scheduleDeadline,
  sandbox,
  run = (command, signal) => startLocalSubprocess(command, signal).finished,
  startStdio = startLocalStdio,
}: SubprocessOptions): SubprocessService {
  if (!Number.isSafeInteger(maxActive) || maxActive < 1)
    throw new Error('子进程并发限额无效')
  const grants = new Map<
    string,
    {
      readonly command: LocalCommand
      readonly timeoutMs: number
      readonly revoked: AbortController
    }
  >()
  const tasks = new Set<Promise<SubprocessResult | LocalOutcome>>()
  const stopping = new AbortController()
  let draining: Promise<void> | undefined

  function stop() {
    stopping.abort()
    grants.clear()
  }

  return Object.freeze<SubprocessService>({
    grant(input) {
      if (stopping.signal.aborted) throw new Error('子进程服务已停止')
      const key = audienceKey(input.commandId, input, input.mode)
      if (grants.has(key)) throw new Error('固定命令授权已登记')
      if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1)
        throw new Error('固定命令期限无效')
      const grant = {
        command: captureCommand(input.command),
        timeoutMs: input.timeoutMs,
        revoked: new AbortController(),
      }
      grants.set(key, grant)
      return Object.freeze({
        revoke() {
          if (grants.get(key) !== grant) return
          grants.delete(key)
          grant.revoked.abort()
        },
      })
    },
    async execute(intent: SubprocessIntent, commandId, isolation, signal) {
      if (stopping.signal.aborted)
        return { status: 'denied', reason: 'stopped' }
      if (signal.aborted) return { status: 'cancelled', exit: null }
      const { context, origin } = intent
      if (
        origin.source === 'external-mcp' ||
        context.hostEpoch !== hostEpoch ||
        context.authorization.readOnly ||
        !intent.effects.includes('process')
      )
        return { status: 'denied', reason: 'authorization' }
      const key = audienceKey(commandId, context)
      const grant = grants.get(key)
      if (!grant) return { status: 'denied', reason: 'authorization' }
      if (tasks.size >= maxActive)
        return { status: 'denied', reason: 'capacity' }
      const admission = sandbox.acquire(
        intent,
        isolation,
        signal,
        grant.revoked.signal,
      )
      if (admission.status === 'denied') {
        const { reason } = admission
        return reason === 'cancelled'
          ? { status: 'cancelled', exit: null }
          : { status: 'denied', reason }
      }
      using lease = admission.lease

      // 先占用容量，再进后端。派发之前同步复核原授权和原执行登记。
      const task = Promise.resolve().then(
        async (): Promise<SubprocessResult> => {
          const timeout = new AbortController()
          const timedOut = new Error('子进程达到期限')
          const active = AbortSignal.any([
            lease.signal,
            stopping.signal,
            timeout.signal,
          ])
          const interrupted = (
            exit: ProcessExit | null = null,
          ): SubprocessResult => ({
            status: active.reason === timedOut ? 'timed-out' : 'cancelled',
            exit,
          })
          let unschedule: (() => void) | undefined
          try {
            if (active.aborted) return interrupted()
            const at = processTimestamp(now)
            const deadline = processDeadline(intent, at, grant.timeoutMs)
            if (at >= deadline) return { status: 'timed-out', exit: null }
            unschedule = scheduleDeadline(deadline, () =>
              timeout.abort(timedOut),
            )
            const rejected = lease.check()
            const dispatchTime = processTimestamp(now)
            if (active.aborted) return interrupted()
            if (dispatchTime >= deadline)
              return { status: 'timed-out', exit: null }
            if (rejected) return { status: 'denied', reason: 'authorization' }
            const result = await run(grant.command, active)
            // 撤权后仍等待原句柄，完成时保留已观察到的退出。
            return (active.aborted || lease.check() !== null) &&
              result.status === 'exited'
              ? interrupted(result.exit)
              : result
          } catch {
            return active.aborted
              ? interrupted()
              : { status: 'failed', reason: 'control' }
          } finally {
            unschedule?.()
          }
        },
      )
      tasks.add(task)
      try {
        return await task
      } finally {
        tasks.delete(task)
      }
    },
    openStdio(context, commandId, isolation, signal): StdioProcessAdmission {
      if (stopping.signal.aborted)
        return { status: 'denied', reason: 'stopped' }
      if (signal.aborted || context.signal.aborted)
        return { status: 'denied', reason: 'cancelled' }
      if (
        context.hostEpoch !== hostEpoch ||
        context.lineage.type !== 'root' ||
        context.authorization.readOnly
      )
        return { status: 'denied', reason: 'authorization' }
      const key = audienceKey(commandId, context, 'stdio')
      const grant = grants.get(key)
      if (!grant) return { status: 'denied', reason: 'authorization' }
      if (tasks.size >= maxActive)
        return { status: 'denied', reason: 'capacity' }
      const combined = AbortSignal.any([
        signal,
        context.signal,
        stopping.signal,
      ])
      const admission = sandbox.acquireTurn?.(
        context,
        isolation,
        combined,
        grant.revoked.signal,
      )
      if (!admission) return { status: 'denied', reason: 'unavailable' }
      if (admission.status === 'denied') return admission
      const { lease } = admission

      let unschedule: (() => void) | undefined
      function release() {
        try {
          unschedule?.()
        } finally {
          lease[Symbol.dispose]()
        }
      }
      try {
        const at = processTimestamp(now)
        const deadline = Math.min(
          context.deadlineAt ?? Number.MAX_SAFE_INTEGER,
          at + grant.timeoutMs,
          Number.MAX_SAFE_INTEGER,
        )
        const timeout = new AbortController()
        const active = AbortSignal.any([lease.signal, timeout.signal])
        unschedule = scheduleDeadline(deadline, () => timeout.abort())
        let live = true
        const authorized = () =>
          live &&
          !active.aborted &&
          grants.get(key) === grant &&
          lease.check() === null &&
          processTimestamp(now) < deadline
        if (!authorized()) {
          release()
          return {
            status: 'denied',
            reason:
              processTimestamp(now) >= deadline ? 'deadline' : 'authorization',
          }
        }
        const raw = startStdio(grant.command, active)
        if (!raw) {
          release()
          return { status: 'denied', reason: 'unavailable' }
        }
        // 容量及原租约由物理退出屏障移交，停止观察不会释放它们。
        const finished = raw.finished.then((outcome) => {
          live = false
          release()
          tasks.delete(finished)
          return outcome
        })
        tasks.add(finished)
        void finished.catch(() => {})
        return {
          status: 'opened',
          process: Object.freeze({
            ...raw,
            signal: active,
            cwd: grant.command.cwd,
            authorized,
            finished,
            close() {
              live = false
              raw.close()
              return finished
            },
          }),
        }
      } catch {
        release()
        return { status: 'denied', reason: 'unavailable' }
      }
    },
    stop,
    drain() {
      stop()
      draining ??= Promise.all(tasks).then(() => {})
      return draining
    },
  })
}
