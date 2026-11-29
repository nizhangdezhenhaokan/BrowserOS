import { appendFileSync, writeFileSync } from 'node:fs'
import { externalFixture } from './external-mcp'

const [, , boundary, path, composition] = process.argv
if (
  !path ||
  (composition !== 'static' && composition !== 'cordis') ||
  (boundary !== 'after-claim' && boundary !== 'before-result')
)
  throw Error('需要崩溃边界')
const entered = Promise.withResolvers<void>()
const gate = Promise.withResolvers<void>()
const f = await externalFixture(path, composition, 'old-external-host', {
  async beforeDispatch() {
    if (boundary === 'after-claim') {
      entered.resolve()
      await gate.promise
    }
  },
  async onTool() {
    appendFileSync(`${path}.calls`, '1')
    entered.resolve()
    await gate.promise
  },
})
await f.boot.start()
const { auditId, invocationId, run } = f.invoke()
writeFileSync(`${path}.reference`, JSON.stringify({ auditId, invocationId }))
await Promise.race([
  entered.promise,
  run.finished.then(() => {
    throw Error('工具提前退出')
  }),
])
const expected = boundary === 'after-claim' ? 'authorized' : 'dispatched'
const signal = AbortSignal.timeout(3000)
while (
  (await f.mcp.read(f.caller, auditId, signal))?.snapshot.status !== expected
)
  await Bun.sleep(2)
process.stdout.write(`${boundary}\n`)
await run.finished
