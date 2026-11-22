/** 在独立进程内暂停准备派发或结果结算，等待父进程终止。 */
import type { ToolOutput } from '@browseros/harness-core-api/ports/tool-executor'
import { openToolHarness } from './sqlite-tool-ledger-harness'

const [, , boundary, path] = process.argv
if ((boundary !== 'after-claim' && boundary !== 'before-result') || !path)
  throw new Error('需要工具崩溃测试边界和数据库路径')

const entered = Promise.withResolvers<void>()
const blockedPolicy = Promise.withResolvers<void>()
const blockedTool = Promise.withResolvers<ToolOutput>()
const harness = await openToolHarness(path, {
  async revalidate() {
    if (boundary === 'after-claim') {
      entered.resolve()
      await blockedPolicy.promise
    }
    return undefined
  },
  async execute() {
    if (boundary === 'after-claim') throw new Error('占用窗口不得进入适配器')
    entered.resolve()
    return blockedTool.promise
  },
})
const run = harness.executor.execute(harness.request)
await Promise.race([
  entered.promise,
  run.finished.then(() => {
    throw new Error('工具提前收尾')
  }),
])
const stop = performance.now() + 3000
const expected = boundary === 'after-claim' ? 'authorized' : 'dispatched'
let snapshot = await harness.executor.read(harness.query)
while (snapshot?.status !== expected && performance.now() < stop) {
  await Bun.sleep(5)
  snapshot = await harness.executor.read(harness.query)
}
if (snapshot?.status !== expected) throw new Error('未观察到目标持久阶段')
process.stdout.write(`${boundary}\n`)
await run.finished
