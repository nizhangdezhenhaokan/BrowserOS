import { describe, expect, test } from 'bun:test'
import {
  HistoryReadResultSchema,
  HistoryReadSuccessResponseSchema,
} from '../../src/app/history'
import { ThreadItemSchema } from '../../src/app/item'
import {
  createHarnessResponseSchema,
  HarnessSuccessResponseSchemas,
} from '../../src/app/schema'
import {
  ThreadCreateResultSchema,
  ThreadListResultSchema,
  ThreadReadResultSchema,
  ThreadResumeResultSchema,
  ThreadSnapshotSchema,
} from '../../src/app/thread'
import {
  isTerminalTurnStatus,
  TurnSnapshotSchema,
  TurnStatusSchema,
} from '../../src/app/turn'
import { ItemUpdatedEventSchema } from '../../src/events/lifecycle'
import lifecycleFixture from '../events/fixtures/lifecycle.json'
import approvalFixture from './fixtures/approval.json'
import fixtures from './fixtures/audit.json'
import itemFixture from './fixtures/item.json'
import threadFixture from './fixtures/thread.json'
import turnFixture from './fixtures/turn.json'

/** 回归审计发现的单条记录自相矛盾，不假装验证真实授权和存储事务。 */
describe('Thread 快照与创建范围', () => {
  const snapshot = threadFixture.read.response.result

  test('有活跃执行时不能声明尚无任何事件', () => {
    const input = { ...snapshot, ...fixtures.zeroEventSnapshot }
    expect(ThreadSnapshotSchema.safeParse(input).success).toBe(false)
    for (const schema of [ThreadReadResultSchema, ThreadResumeResultSchema]) {
      expect(schema.safeParse(input).success).toBe(false)
    }
  })

  test('零序号仍允许没有活跃执行的空快照', () => {
    const input = { ...snapshot, throughSeq: 0, activeTurnId: null }
    expect<unknown>(ThreadSnapshotSchema.parse(input)).toEqual(input)
  })

  test('公共创建不能返回内部委派线程，读取和恢复仍能表示内部线程', () => {
    const input = {
      ...snapshot,
      thread: { ...snapshot.thread, origin: fixtures.delegatedCreateOrigin },
    }
    expect(ThreadCreateResultSchema.safeParse(input).success).toBe(false)
    expect(ThreadReadResultSchema.safeParse(input).success).toBe(true)
    expect(ThreadResumeResultSchema.safeParse(input).success).toBe(true)
  })

  test('统一成功响应表也拒绝错误创建来源和零事件活跃引用', () => {
    const delegated = {
      ...threadFixture.create.response,
      result: {
        ...threadFixture.create.response.result,
        thread: { ...snapshot.thread, origin: fixtures.delegatedCreateOrigin },
      },
    }
    expect(
      createHarnessResponseSchema('thread/create').safeParse(delegated).success,
    ).toBe(false)
    expect(
      HarnessSuccessResponseSchemas['thread/read'].safeParse({
        ...threadFixture.read.response,
        result: { ...snapshot, ...fixtures.zeroEventSnapshot },
      }).success,
    ).toBe(false)
  })
})

/** 状态不是 created 时，快照必须已经包含接纳之后的状态事实。 */
describe('Turn 状态与快照进度', () => {
  const base = turnFixture.read.response.result.turn

  test.each(fixtures.advancedStatuses)(
    '状态 %s 不能只应用到接纳事件',
    (value) => {
      const status = TurnStatusSchema.parse(value)
      const turn = {
        ...base,
        status,
        startedAt: [
          'running',
          'waiting_approval',
          'waiting_remote',
          'completed',
        ].includes(status)
          ? base.startedAt
          : null,
        completedAt: isTerminalTurnStatus(status)
          ? base.createdAt + 2000
          : null,
        error:
          status === 'failed'
            ? { code: 'START_FAILED', message: 'Start failed' }
            : null,
      }
      expect(
        TurnSnapshotSchema.safeParse({ turn, throughSeq: base.acceptedSeq })
          .success,
      ).toBe(false)
      expect(
        TurnSnapshotSchema.safeParse({ turn, throughSeq: base.acceptedSeq + 1 })
          .success,
      ).toBe(true)
    },
  )

  test('created 仍可与接纳序号相等，不要求凭空增加一个状态事件', () => {
    expect(
      TurnSnapshotSchema.safeParse({
        turn: { ...base, status: 'created', startedAt: null },
        throughSeq: base.acceptedSeq,
      }).success,
    ).toBe(true)
  })

  test('turn/read 的响应工厂沿用快照约束', () => {
    expect(
      createHarnessResponseSchema('turn/read').safeParse({
        ...turnFixture.read.response,
        result: { turn: base, throughSeq: base.acceptedSeq },
      }).success,
    ).toBe(false)
  })
})

/** 页内归属和身份冲突可以直接判断；实际授权范围仍来自连接。 */
describe('Thread 列表页一致性', () => {
  const thread = threadFixture.create.response.result.thread
  const first = { ...thread, threadId: 'duplicate' }

  test.each(fixtures.listConflicts)('拒绝页内 %s 冲突', ({ field, value }) => {
    const result = ThreadListResultSchema.safeParse({
      items: [first, { ...thread, threadId: 'other-thread', [field]: value }],
      nextCursor: null,
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === `items.1.${field}`,
        ),
      ).toBe(true)
    }
  })

  test('重复 ID 携带不同元数据也必须拒绝', () => {
    expect(
      ThreadListResultSchema.safeParse({
        items: [first, { ...first, title: 'Conflicting metadata' }],
        nextCursor: null,
      }).success,
    ).toBe(false)
  })

  test('同一 Profile 内的不同线程继续通过，包含已授权的内部线程', () => {
    const page = {
      items: [thread, ...threadFixture.list.response.result.items],
      nextCursor: null,
    }
    expect<unknown>(ThreadListResultSchema.parse(page)).toEqual(page)
  })

  test('保留通用列表的空扫描页语义，不把它等同历史或事件窗口', () => {
    expect(
      ThreadListResultSchema.safeParse({ items: [], nextCursor: 'next-scan' })
        .success,
    ).toBe(true)
  })

  test('完整列表响应也拒绝混合归属', () => {
    expect(
      createHarnessResponseSchema('thread/list').safeParse({
        ...threadFixture.list.response,
        result: {
          items: [
            first,
            { ...thread, threadId: 'other-thread', profileId: 'other-profile' },
          ],
          nextCursor: null,
        },
      }).success,
    ).toBe(false)
  })
})

/** 审批卡必须先从请求事实创建，随后才能记录决定事实。 */
describe('审批 Item 的事实顺序', () => {
  const item = {
    ...itemFixture.base,
    payload: {
      ...itemFixture.payloads.approval,
      status: 'decided',
      resolution: approvalFixture.response.result,
    },
  }

  test.each(fixtures.approvalBoundaryOffsets)(
    '决定序号不能位于创建边界偏移 %s',
    (offset) => {
      const input = {
        ...item,
        payload: {
          ...item.payload,
          resolution: {
            ...item.payload.resolution,
            decidedSeq: item.createdSeq + offset,
          },
        },
      }
      const result = ThreadItemSchema.safeParse(input)
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join('.') === 'payload.resolution.decidedSeq',
          ),
        ).toBe(true)
      }
      const page = {
        profileId: item.profileId,
        threadId: item.threadId,
        throughSeq: item.lastSeq,
        items: [input],
        nextCursor: null,
      }
      expect(HistoryReadResultSchema.safeParse(page).success).toBe(false)
      expect(
        HistoryReadSuccessResponseSchema.safeParse({
          jsonrpc: '2.0',
          id: 0,
          result: page,
        }).success,
      ).toBe(false)
    },
  )

  test.each(['approve_once', 'reject'])(
    '合法的历史决定 %s 仍然通过',
    (decision) => {
      const input = {
        ...item,
        payload: {
          ...item.payload,
          resolution: { ...item.payload.resolution, decision },
        },
      }
      expect(ThreadItemSchema.safeParse(input).success).toBe(true)
    },
  )

  test('Item 事件继续复用同一约束，不从事件入口绕过决定顺序', () => {
    expect(
      ItemUpdatedEventSchema.safeParse({
        ...lifecycleFixture.itemUpdated,
        profileId: item.profileId,
        threadId: item.threadId,
        turnId: item.turnId,
        itemId: item.itemId,
        seq: item.lastSeq,
        payload: {
          item: {
            ...item,
            payload: {
              ...item.payload,
              resolution: {
                ...item.payload.resolution,
                decidedSeq: item.createdSeq,
              },
            },
          },
        },
      }).success,
    ).toBe(false)
  })
})
