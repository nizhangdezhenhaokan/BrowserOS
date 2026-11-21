/** 短控制调度的容量、顺序和排空验证，不将 Promise 完成当作数据库或资源退出证明。 */
import { expect, test } from 'bun:test'
import {
  ControlMailboxRejectedError,
  createControlMailbox,
} from '../../src/runtime/control-mailbox'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('同步预留运行和等待名额，FIFO 执行，满时不运行回调或隐藏等待', async () => {
  const box = createControlMailbox(2),
    release = deferred(),
    order: number[] = []
  const first = box.submit(async () => {
    order.push(1)
    await release.promise
    order.push(2)
    return 'first'
  })
  const second = box.submit(async () => {
    order.push(3)
    return 42
  })
  let overflow = false
  expect(box.inspect()).toEqual({ closed: false, capacity: 2, pending: 2 })
  await expect(
    box.submit(async () => {
      overflow = true
    }),
  ).rejects.toMatchObject({ reason: 'capacity' })
  expect(overflow).toBe(false)
  expect(order).toEqual([1])
  release.resolve()
  expect(await first).toBe('first')
  expect(await second).toBe(42)
  await box.idle()
  expect(order).toEqual([1, 2, 3])
  expect(box.inspect().pending).toBe(0)
  expect(await box.submit(async () => true)).toBe(true)
})

for (const sync of [false, true]) {
  test(`失败原因保持不透明且不阻断后继，原回调只执行一次，同步=${sync}`, async () => {
    const box = createControlMailbox(2),
      cause = { private: 'opaque' }
    let attempts = 0
    const failing = sync
      ? () => {
          attempts++
          throw cause
        }
      : async () => {
          attempts++
          throw cause
        }
    const first = box.submit(failing)
    const second = box.submit(async () => 7)
    await expect(first).rejects.toBe(cause)
    expect(await second).toBe(7)
    await box.idle()
    expect(attempts).toBe(1)
    expect(box.inspect().pending).toBe(0)
    expect(Object.isFrozen(cause)).toBe(false)
  })
}

test('关闭拒绝新提交，但已接纳操作继续执行，屏障等待真实回调退出', async () => {
  const box = createControlMailbox(2),
    release = deferred()
  let ran = false,
    done = false
  const first = box.submit(async () => {
    await release.promise
  })
  const second = box.submit(async () => {
    ran = true
  })
  box.close()
  box.close()
  const idle = box.idle()
  expect(box.idle()).toBe(idle)
  void idle.then(() => {
    done = true
  })
  await expect(box.submit(async () => {})).rejects.toBeInstanceOf(
    ControlMailboxRejectedError,
  )
  expect(box.inspect()).toEqual({ closed: true, capacity: 2, pending: 2 })
  await Promise.resolve()
  expect(done).toBe(false)
  release.resolve()
  await Promise.all([first, second, idle])
  expect(ran).toBe(true)
  expect(done).toBe(true)
})

test('idle 只捕获原批次，后续新提交不延长旧屏障', async () => {
  const box = createControlMailbox(2),
    firstRelease = deferred(),
    secondRelease = deferred()
  const first = box.submit(async () => {
    await firstRelease.promise
  })
  const boundary = box.idle()
  const second = box.submit(async () => {
    await secondRelease.promise
  })
  firstRelease.resolve()
  await boundary
  expect(box.inspect().pending).toBe(1)
  secondRelease.resolve()
  await Promise.all([first, second, box.idle()])
})

test('不同 Turn 的邮箱互不阻塞，回调仅在微任务入口执行', async () => {
  const first = createControlMailbox(1),
    second = createControlMailbox(1),
    release = deferred()
  let entered = false
  const held = first.submit(async () => {
    entered = true
    await release.promise
  })
  expect(entered).toBe(false)
  expect(await second.submit(async () => 11)).toBe(11)
  expect(first.inspect().pending).toBe(1)
  release.resolve()
  await held
})

test('idle 无操作立即完成，只观察有限调度状态，不冻结业务结果', async () => {
  const box = createControlMailbox(1),
    value = { text: '原结果' }
  await box.idle()
  expect(await box.submit(async () => value)).toBe(value)
  expect(Object.isFrozen(value)).toBe(false)
  expect(Object.isFrozen(box)).toBe(true)
  expect(Object.isFrozen(box.inspect())).toBe(true)
  expect(Object.keys(box).sort()).toEqual([
    'close',
    'idle',
    'inspect',
    'submit',
  ])
})

test('运行回调可以提交后继但不能等待它；没有同步递归执行', async () => {
  const box = createControlMailbox(2),
    order: number[] = []
  let next: Promise<void> | undefined
  await box.submit(async () => {
    order.push(1)
    next = box.submit(async () => {
      order.push(3)
    })
    order.push(2)
  })
  await next
  expect(order).toEqual([1, 2, 3])
})

for (const capacity of [
  0,
  -1,
  1.5,
  Infinity,
  NaN,
  Number.MAX_SAFE_INTEGER + 1,
]) {
  test(`拒绝非法容量 ${capacity}`, () => {
    expect(() => createControlMailbox(capacity)).toThrow('正安全整数')
  })
}

test('非法回调拒绝后不占容量', async () => {
  const box = createControlMailbox(1)
  await expect(box.submit(null as never)).rejects.toBeInstanceOf(TypeError)
  expect(box.inspect().pending).toBe(0)
  expect(await box.submit(async () => 1)).toBe(1)
})
