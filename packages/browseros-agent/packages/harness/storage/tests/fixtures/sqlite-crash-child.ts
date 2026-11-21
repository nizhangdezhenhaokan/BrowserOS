/** 独立写入进程。触发点只包裹 Core 借用的持久化端口，SQLite 事务照常执行。 */
import type { DriverEvent } from '@browseros/harness-core-api/execution-driver'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  bootCore,
  caller,
  requireSuccess,
  sqliteOptions,
} from './core-sqlite-harness'

const [boundary, path] = process.argv.slice(2)
if ((boundary !== 'before-commit' && boundary !== 'after-commit') || !path)
  throw new Error('缺少崩溃边界或 SQLite 测试文件路径')

const hostEpoch = 'crash-old'
const storage = await createSqliteStorage(sqliteOptions(path, hostEpoch))
let armed = false
const progress = Promise.withResolvers<void>()
const parked = new Promise<never>(() => {})

function markAndPark(boundary: string): Promise<never> {
  // 到达触发点才保活，等待父进程终止，无须运行正常关闭流程。
  setInterval(() => {}, 60_000)
  process.stdout.write(`${boundary}\n`)
  return parked
}

const persistence: HarnessPersistence = {
  read: storage.persistence.read,
  async write(scope, work, options) {
    const hold = armed
    const outcome = await storage.persistence.write(
      scope,
      async (tx) => {
        const decision = await work(tx)
        if (hold && boundary === 'before-commit') {
          const staged = await tx.threads.read(`${hostEpoch}-thread-2`)
          if (decision.action !== 'commit' || staged?.throughSeq !== 1)
            throw new Error('目标 Thread 的完整创建写入尚未暂存')
          return markAndPark(boundary)
        }
        return decision
      },
      options,
    )
    if (hold && boundary === 'after-commit') {
      if (
        outcome.status !== 'committed' ||
        outcome.events.map(({ type }) => type).join(',') !==
          'turn/created,item/created'
      )
        throw new Error('目标接纳尚未提交', { cause: outcome })
      // SQLite 已确认，而 Core 正等待这次调用，故还未取得派发资格。
      return markAndPark(boundary)
    }
    return outcome
  },
}
const core = bootCore(hostEpoch, persistence, {
  execute: () => {
    if (boundary === 'after-commit') throw new Error('未收到确认的接纳不能派发')
    return {
      events: (async function* (): AsyncGenerator<DriverEvent> {
        const itemId = 'crash-assistant'
        yield { type: 'assistant/started', itemId }
        yield {
          type: 'assistant/text-delta',
          itemId,
          delta: '已提交的部分输出 😀',
        }
        progress.resolve()
        await parked
      })(),
      finished: parked,
    }
  },
  interrupt: async () => 'requested',
})
const who = caller(hostEpoch)
await core.start()
const { thread } = requireSuccess(
  await core.facade.createThread(who, { title: '已提交的 Thread' }),
)
const request = {
  threadId: thread.threadId,
  clientRequestId: 'crash-request',
  input: [{ type: 'text', text: '应保留的原始输入' }],
} as const
if (boundary === 'before-commit') {
  requireSuccess(await core.facade.startTurn(who, request))
  await progress.promise
  armed = true
  await core.facade.createThread(who, { title: '未提交的 Thread' })
} else {
  armed = true
  await core.facade.startTurn(who, request)
}
throw new Error('目标调用在崩溃边界之前已返回')
