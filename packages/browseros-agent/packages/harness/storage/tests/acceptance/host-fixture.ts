import { open } from 'node:fs/promises'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import type { createStaticHostLifecycle } from '../../../boot/src/lifecycle/static-host-lifecycle'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

export type C6Composition = 'static' | 'cordis'

// 两种产物复用同一套验收身份、临时数据库和 stdin 关闭协议。
export async function runC6Host(
  composition: C6Composition,
  createHost: typeof createStaticHostLifecycle,
): Promise<void> {
  const path = process.argv[2]
  const token = process.env.HARNESS_C6_TOKEN
  if (!path || !token) throw new Error('C6 Host 需要新库路径和测试凭据')
  await (await open(path, 'wx')).close()
  const hostEpoch = crypto.randomUUID()
  const fixture = loopFixture(path, modelFixture(), true, undefined, hostEpoch)
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'harness-c6', version: '1' },
    allowedOrigins: ['http://127.0.0.1:8080'],
    authenticate: (request) =>
      request.headers.get('authorization') === `Bearer ${token}`
        ? fixture.own
        : null,
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  const host = await createHost({
    bootstrap: fixture.options,
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
  })
  await host.start()
  try {
    const { kind, capabilities } = await fixture.driver
    console.log(
      JSON.stringify({
        url: transport.url(),
        hostEpoch,
        composition,
        driver: { kind, capabilities },
      }),
    )
    // 父进程关闭控制管道即请求有序退出，业务连接可一直保持到 shutdown。
    process.stdin.resume()
    await new Promise<void>((done, fail) => {
      process.stdin.once('end', done)
      process.stdin.once('error', fail)
    })
  } finally {
    const result = await host.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    })
    if (result.status !== 'stopped') {
      console.error('C6 Host 关闭未完成', result.reason)
      process.exitCode = 1
    }
  }
}
