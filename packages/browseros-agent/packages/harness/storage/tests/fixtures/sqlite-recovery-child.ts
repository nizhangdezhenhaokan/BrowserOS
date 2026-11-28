/** 新进程只接收文件路径和新 Host 身份。目标从 Boot 的持久扫描发现。 */
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  coreOptions,
  nativeDriver,
  requireSuccess,
  scope,
  sqliteOptions,
} from './core-sqlite-harness'

const [path, hostEpoch, composition = 'static'] = process.argv.slice(2)
if (composition !== 'static' && composition !== 'cordis')
  throw new Error('未知装配方式')
if (!path || !hostEpoch) throw new Error('缺少 SQLite 路径或新 Host 身份')
const core = coreOptions(hostEpoch)
const writeScope = scope(hostEpoch, 'write')
const {
  hostEpoch: _,
  projector: _projector,
  now: _now,
  ...storage
} = sqliteOptions(path, hostEpoch)
let previousHost: string | undefined
let driverCalls = 0
const verified: { threadId: string; turnId: string; status: string }[] = []
const recovery = createBootStartupRecovery({
  clock: core.clock,
  maxTargets: 3,
  maxRecoveryFacts: 4,
  async resolveScope(target) {
    if (target.profileId !== writeScope.principal.profileId)
      throw new Error('缺少当前 Profile 的恢复权限')
    return writeScope
  },
  async verifyRecovery({ admission, evidence }, signal) {
    signal.throwIfAborted()
    // 测试父进程已等待旧子进程硬退出。该夹具只持有本进程的阻塞 Driver。
    if (admission.hostEpoch !== previousHost)
      throw new Error('原执行未获隔离确认')
    const { threadId, turnId } = admission.proposedExecution
    verified.push({ threadId, turnId, status: evidence.turn.turn.status })
    return { ok: true, value: null }
  },
})
const createBootstrap =
  composition === 'cordis' ? createPluginBootstrap : createCoreBootstrap
const boot = await createBootstrap({
  hostEpoch,
  storage: {
    ...storage,
    limits: { ...storage.limits, maxPageSize: 1 },
    async verifyPreviousHost(previous) {
      if (previous.generation !== 1n || previous.hostEpoch === hostEpoch)
        return false
      previousHost = previous.hostEpoch
      return true
    },
  },
  core: {
    ...core,
    async checkStartup(context, persistence, scan) {
      // 先验证工作集超限时不会查询或恢复其中一部分。
      const limited = createBootStartupRecovery({
        clock: core.clock,
        maxTargets: 2,
        maxRecoveryFacts: 4,
        async resolveScope() {
          throw new Error('超限前不应进入逐项恢复')
        },
        async verifyRecovery() {
          throw new Error('超限前不应进入旧执行核验')
        },
      })
      const overflow = await limited
        .checkStartup(context, persistence, scan)
        .then(
          () => null,
          (cause) => cause,
        )
      if (
        !(overflow instanceof Error) ||
        !overflow.message.includes('工作集超出上限')
      )
        throw new Error('扫描工作集上限未生效', { cause: overflow })
      await recovery.checkStartup(context, persistence, scan)
    },
  },
  drivers: [
    nativeDriver({
      execute() {
        driverCalls++
        throw new Error('启动恢复不得派发原执行')
      },
      async interrupt() {
        driverCalls++
        throw new Error('启动恢复不得调用已退出的 Driver')
      },
    }),
  ],
})
let stopped: boolean
try {
  await boot.start()
  const who = caller(hostEpoch)
  const result = await Promise.all(
    verified.map(async ({ threadId, turnId, status }) => {
      const turn = requireSuccess(
        await boot.facade.readTurn(who, { threadId, turnId }),
      )
      const thread = requireSuccess(
        await boot.facade.readThread(who, { threadId }),
      )
      return {
        before: status,
        after: turn.turn.status,
        activeTurnId: thread.activeTurnId,
      }
    }),
  )
  if (driverCalls !== 0) throw new Error('恢复触发了旧 Driver')
  process.stdout.write(JSON.stringify(result))
} finally {
  const result = await boot.shutdown({
    signal: AbortSignal.timeout(5000),
    deadlineAt: Date.now() + 5000,
  })
  stopped = result.status === 'stopped'
}
if (!stopped) throw new Error('新 Host 未收尾')
