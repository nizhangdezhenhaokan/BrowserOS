import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createTestSessionLocks } from './__fixtures__/session-locks'
import {
  createBrowserOSHarnessClient,
  requestBrowserOSHarnessConnection,
} from './harness-connection'

const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const runtime: { lastError?: unknown } = {}
const replies: ((value: unknown) => void)[] = []
const issue = mock((callback: (value: unknown) => void) => {
  replies.push(callback)
})
const response = (key: string) => ({
  port: 9001,
  ticket: key.repeat(43),
  hostEpoch: crypto.randomUUID(),
  expiresAt: Date.now() + 15_000,
})
function settle(value: unknown) {
  const next = replies.shift()
  assert(next)
  next(value)
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'chrome', {
    value: { runtime, browserOS: { getHarnessConnection: issue } },
    configurable: true,
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: createTestSessionLocks(),
  })
})
afterEach(() => {
  delete runtime.lastError
  replies.length = 0
  issue.mockClear()
  if (originalChrome)
    Object.defineProperty(globalThis, 'chrome', originalChrome)
  else Reflect.deleteProperty(globalThis, 'chrome')
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else Reflect.deleteProperty(navigator, 'locks')
})

test('并发取票串行进入 Chromium，一次性票只交给原请求，排队时可立即退出', async () => {
  const lifetime = new AbortController()
  const first = requestBrowserOSHarnessConnection()
  const skipped = requestBrowserOSHarnessConnection(lifetime.signal)
  const second = requestBrowserOSHarnessConnection()
  await Bun.sleep(0)
  expect(issue).toHaveBeenCalledTimes(1)
  lifetime.abort()
  await expect(skipped).rejects.toThrow()
  const a = response('a')
  settle(a)
  expect(await first).toEqual(a)
  await Bun.sleep(0)
  expect(issue).toHaveBeenCalledTimes(2)
  const b = response('b')
  settle(b)
  expect(await second).toEqual(b)
})

test('连接关闭可立即退出，但未结算的原生回调仍独占取票，迟到票不创建 socket', async () => {
  const client = createBrowserOSHarnessClient()
  const opening = client.connect()
  await Bun.sleep(0)
  expect(issue).toHaveBeenCalledTimes(1)
  const other = requestBrowserOSHarnessConnection()
  client.close()
  await expect(opening).rejects.toThrow()
  expect(issue).toHaveBeenCalledTimes(1)
  settle(response('a'))
  await Bun.sleep(0)
  expect(issue).toHaveBeenCalledTimes(2)
  const valid = response('b')
  settle(valid)
  expect(await other).toEqual(valid)
})

test('授权拒绝和损坏的票均不重试，也不阻塞其他面板', async () => {
  const denied = requestBrowserOSHarnessConnection()
  const invalid = requestBrowserOSHarnessConnection()
  const valid = requestBrowserOSHarnessConnection()
  await Bun.sleep(0)
  runtime.lastError = { message: 'private' }
  settle(response('a'))
  delete runtime.lastError
  await expect(denied).rejects.toThrow('Harness connection is unavailable')
  await Bun.sleep(0)
  settle({ ...response('b'), ticket: 'invalid' })
  await expect(invalid).rejects.toThrow()
  await Bun.sleep(0)
  const accepted = response('c')
  settle(accepted)
  expect(await valid).toEqual(accepted)
  expect(issue).toHaveBeenCalledTimes(3)
})
