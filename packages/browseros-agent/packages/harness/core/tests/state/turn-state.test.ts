import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  type TurnStatus,
  TurnStatusSchema,
  TurnTerminalStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  canTransitionTurnStatus,
  occupiesActiveTurnSlot,
} from '../../src/state/turn-state'

/** 用完整执行路径验证规则，不复制源码中的迁移表。 */
function expectAllowedPath(first: TurnStatus, ...rest: TurnStatus[]): void {
  let current = first
  for (const next of rest) {
    expect(canTransitionTurnStatus(current, next)).toBe(true)
    current = next
  }
}

describe('Turn 正常执行与等待', () => {
  test('开始、审批等待、远端等待及最终完成可以顺序推进', () => {
    expectAllowedPath(
      'created',
      'running',
      'waiting_approval',
      'running',
      'waiting_remote',
      'running',
      'completed',
    )
  })

  test.each(['waiting_approval', 'waiting_remote'] as const)(
    '%s 在等待解除后的结算路径无需补发 running',
    (waiting) => {
      // 这里只验证结构准入，真实等待与本轮退出条件另由 Controller 核对。
      expect(canTransitionTurnStatus(waiting, 'completed')).toBe(true)
      expect(canTransitionTurnStatus(waiting, 'failed')).toBe(true)
    },
  )

  test('未启动不能直接完成或进入等待，但允许明确的启动失败', () => {
    expect(canTransitionTurnStatus('created', 'completed')).toBe(false)
    expect(canTransitionTurnStatus('created', 'waiting_approval')).toBe(false)
    expect(canTransitionTurnStatus('created', 'waiting_remote')).toBe(false)
    expect(canTransitionTurnStatus('created', 'failed')).toBe(true)
    expect(canTransitionTurnStatus('running', 'failed')).toBe(true)
  })

  test('切换等待类型需要先恢复运行', () => {
    expect(canTransitionTurnStatus('waiting_approval', 'waiting_remote')).toBe(
      false,
    )
    expect(canTransitionTurnStatus('waiting_remote', 'waiting_approval')).toBe(
      false,
    )
  })
})

describe('Turn 取消与异常中断', () => {
  test.each([
    'created',
    'running',
    'waiting_approval',
    'waiting_remote',
  ] as const)('%s 取消须经过仍占位的 cancelling', (status) => {
    expectAllowedPath(status, 'cancelling', 'cancelled')
    expect(occupiesActiveTurnSlot(status)).toBe(true)
    expect(occupiesActiveTurnSlot('cancelling')).toBe(true)
    expect(occupiesActiveTurnSlot('cancelled')).toBe(false)
    expect(canTransitionTurnStatus(status, 'cancelled')).toBe(false)
  })

  test('取消进入收尾后拒绝迟到进展及正常完成/失败覆盖', () => {
    for (const lateStatus of [
      'created',
      'running',
      'waiting_approval',
      'waiting_remote',
      'completed',
      'failed',
    ] as const) {
      expect(canTransitionTurnStatus('cancelling', lateStatus)).toBe(false)
    }
    // 已确认操作结果不能被这条控制规则改写，调用事实由后续账本独立记录。
  })

  test('所有非终态均保留异常中断路径，中断后不能重新执行', () => {
    for (const status of TurnStatusSchema.options) {
      if (TurnTerminalStatusSchema.safeParse(status).success) continue
      expect(canTransitionTurnStatus(status, 'interrupted')).toBe(true)
      expect(canTransitionTurnStatus('interrupted', status)).toBe(false)
    }
  })
})

describe('Turn 不可逆边界与类型复用', () => {
  test.each(TurnTerminalStatusSchema.options)(
    '%s 不占活跃槽位，且不允许任何后续迁移',
    (terminal) => {
      expect(occupiesActiveTurnSlot(terminal)).toBe(false)
      for (const next of TurnStatusSchema.options) {
        expect(canTransitionTurnStatus(terminal, next)).toBe(false)
      }
    },
  )

  test('同态确认和回到 created 均不构成合法迁移', () => {
    for (const status of TurnStatusSchema.options) {
      expect(canTransitionTurnStatus(status, status)).toBe(false)
      expect(canTransitionTurnStatus(status, 'created')).toBe(false)
    }
  })

  test('公开函数参数复用 protocol 状态，返回值只是同步判断', () => {
    expectTypeOf(canTransitionTurnStatus).parameters.toEqualTypeOf<
      [from: TurnStatus, to: TurnStatus]
    >()
    expectTypeOf(occupiesActiveTurnSlot).parameters.toEqualTypeOf<
      [status: TurnStatus]
    >()
    expectTypeOf(canTransitionTurnStatus).returns.toEqualTypeOf<boolean>()
    expectTypeOf(occupiesActiveTurnSlot).returns.toEqualTypeOf<boolean>()
  })
})
