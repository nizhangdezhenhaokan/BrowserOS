import { expect, test } from 'bun:test'
import { createScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import type { BrowserTabBackend } from '../src/api'
import { createBrowserService } from '../src/service'

const hostEpoch = 'browser-host'
const principal = { profileId: 'profile', subjectId: 'subject' }

function setup(backend: BrowserTabBackend) {
  const scopes = createScopeRegistry(hostEpoch)
  const service = createBrowserService({
    hostEpoch,
    scopes,
    now: () => 100,
    scheduleDeadline: () => () => {},
    backend,
  })
  function target(id: string) {
    return {
      hostEpoch,
      principal,
      execution: { threadId: id, turnId: id, agentInstanceId: id },
      resourceScopeId: id,
    }
  }
  const parent = target('parent')
  const child = target('child')
  const parentRegistration = scopes.register(parent)
  scopes.register(child)
  const spec = { principal, target: 'one-tab', expiresAt: 200 }
  const tab = service.grant(spec)
  return { parent, child, parentRegistration, scopes, service, spec, tab }
}

const operation = () => new AbortController()

test('同一 Tab 换代后原引用失效，跨主体及新 Host 均不能恢复旧授予', async () => {
  const backend = {
    async openTab() {
      throw new Error('不应打开 Tab')
    },
  }
  const { service, spec, tab, child, parent } = setup(backend)
  const wrongSubject = { ...principal, subjectId: 'other' }
  expect(service.resolve(tab.reference, wrongSubject)).toBeUndefined()
  expect(
    setup(backend).service.resolve(tab.reference, principal),
  ).toBeUndefined()
  const next = service.grant(spec)
  expect(next.reference).not.toEqual(tab.reference)
  tab.revoke()
  expect(service.resolve(tab.reference, principal)).toBeUndefined()
  expect(service.resolve(next.reference, principal)).toBeDefined()
  expect(() =>
    service.open(child, parent, tab.reference, operation().signal, 180),
  ).toThrow()
  await service.drain()
})

test('取消中的打开晚到后等待物理关闭，原子作用域最多取得一次', async () => {
  const opened =
    Promise.withResolvers<Awaited<ReturnType<BrowserTabBackend['openTab']>>>()
  const entered = Promise.withResolvers<AbortSignal>()
  const releasing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let closes = 0
  const { service, child, parent, tab } = setup({
    openTab(_target, signal) {
      entered.resolve(signal)
      return opened.promise
    },
  })
  const controller = operation()
  const lease = service.open(
    child,
    parent,
    tab.reference,
    controller.signal,
    180,
  )
  const signal = await entered.promise
  controller.abort()
  expect(signal.aborted).toBe(true)
  const closed = lease.close()
  expect(lease.close()).toBe(closed)
  opened.resolve({
    async snapshot() {
      throw new Error('不应执行操作')
    },
    async close() {
      closes += 1
      releasing.resolve()
      await release.promise
    },
  })
  await expect(lease.ready).rejects.toThrow()
  await releasing.promise
  const pending = Symbol()
  expect(await Promise.race([closed, Promise.resolve(pending)])).toBe(pending)
  release.resolve()
  await closed
  expect(closes).toBe(1)
  expect(() =>
    service.open(child, parent, tab.reference, operation().signal, 180),
  ).toThrow()
  await service.drain()
})

test('最终派发检查等待期间重登记父作用域，旧句柄零 I/O', async () => {
  const verifying = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  let snapshots = 0
  const { service, scopes, child, parent, parentRegistration, tab } = setup({
    async openTab() {
      return {
        async snapshot() {
          snapshots += 1
          return '页面'
        },
        async close() {},
      }
    },
  })
  const lease = service.open(
    child,
    parent,
    tab.reference,
    operation().signal,
    180,
  )
  await lease.ready
  const request = lease.snapshot(
    256,
    operation().signal,
    async () => {
      verifying.resolve()
      await proceed.promise
    },
    {
      invocationId: 'original-invocation',
      expiresAt: 180,
      markEntered() {
        throw new Error('不得报告真正派发')
      },
    },
  )
  await verifying.promise
  parentRegistration.dispose()
  scopes.register(parent)
  expect(service.lease(child)).toBeUndefined()
  proceed.resolve()
  await expect(request).rejects.toThrow()
  expect(snapshots).toBe(0)
  await service.drain()
})

test('派发复核已返回但原实例在微任务交接时停用，未进入后端', async () => {
  let live = true
  let snapshots = 0
  let entered = 0
  const { service, child, parent, tab } = setup({
    async openTab() {
      return {
        async snapshot() {
          snapshots++
          return '不应读取'
        },
        async close() {},
      }
    },
  })
  const lease = service.open(
    child,
    parent,
    tab.reference,
    operation().signal,
    180,
  )
  await lease.ready
  const request = lease.snapshot(
    256,
    operation().signal,
    async () => {
      expect(live).toBe(true)
      queueMicrotask(() => {
        live = false
      })
    },
    {
      invocationId: 'original-invocation',
      expiresAt: 180,
      markEntered() {
        entered++
      },
    },
    () => live,
  )
  await expect(request).rejects.toThrow('原工具派发资格已失效')
  expect(entered).toBe(0)
  expect(snapshots).toBe(0)
  await service.drain()
})

test('物理释放失败保留原退出失败，排空不能声称成功', async () => {
  let closes = 0
  const { service, child, parent, tab } = setup({
    async openTab() {
      return {
        async snapshot() {
          return '页面'
        },
        async close() {
          closes += 1
          throw new Error('关闭未确认')
        },
      }
    },
  })
  const lease = service.open(
    child,
    parent,
    tab.reference,
    operation().signal,
    180,
  )
  await lease.ready
  await expect(lease.close()).rejects.toThrow('关闭未确认')
  await expect(service.drain()).rejects.toThrow('仍未确认释放')
  expect(service.lease(child)).toBeUndefined()
  expect(closes).toBe(1)
})
