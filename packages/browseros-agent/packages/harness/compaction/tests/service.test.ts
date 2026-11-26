/** 通过服务入口验证一次摘要、快照隔离与取消收尾。 */
import { expect, mock, test } from 'bun:test'
import { createCompactionService } from '@browseros/harness-compaction/service'
import { captureHistory } from '@browseros/harness-context/history'
import type { CompactionRequest } from '@browseros/harness-core-api/ports/compaction'
import {
  type ContextHistoryUnit,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'

type SummaryResult = Awaited<ReturnType<CompactionRequest['runModel']>>

const completed: SummaryResult = {
  status: 'completed',
  finishReason: 'stop',
  response: {
    role: 'assistant',
    content: [{ type: 'text', text: '原历史的摘要。' }],
  },
  usage: {
    inputTokens: 42,
    outputTokens: 3,
    cacheReadInputTokens: null,
    reasoningOutputTokens: null,
  },
  providerRequestId: null,
  error: null,
}

function unit(
  unitId: string,
  seq: number,
  retention: ContextHistoryUnit['retention'] = 'compactable',
): ContextHistoryUnit {
  return {
    unitId,
    retention,
    sources: [{ type: 'events', afterSeq: seq - 1, throughSeq: seq }],
    messages: [{ role: 'user', content: [{ type: 'text', text: unitId }] }],
  }
}

function fixture(runModel: CompactionRequest['runModel']) {
  const controller = new AbortController()
  const boundary = {
    profileId: 'profile',
    threadId: 'thread',
    throughSeq: 9,
    projectorVersion: MODEL_HISTORY_PROJECTOR_VERSION,
    revision: 'history-1',
  }
  const first = unit('first', 2)
  const second = unit('second', 4)
  const current = unit('current', 9, 'required')
  const unitIds: [string, ...string[]] = [first.unitId, second.unitId]
  const request = {
    plan: { boundary, unitIds, targetInputTokens: 100 },
    history: {
      boundary,
      activeInput: { turnId: 'active-turn', unitId: current.unitId },
      units: [unit('prefix', 1), first, second, current],
    },
    compactionId: 'checkpoint-id',
    signal: controller.signal,
    runModel,
  } satisfies CompactionRequest
  return { request, controller }
}

test('通过单次 Core 回调构造待提交候选并隔离原请求的后续修改', async () => {
  const reply = Promise.withResolvers<SummaryResult>()
  const runModel = mock<CompactionRequest['runModel']>(() => reply.promise)
  const { request } = fixture(runModel)
  const pending = createCompactionService().compact(request)

  request.plan.unitIds.reverse()
  request.history.boundary.revision = 'changed'
  request.history.units.pop()
  request.compactionId = 'changed-id'
  reply.resolve(completed)
  const { checkpoint, effectiveHistory } = await pending

  expect(runModel).toHaveBeenCalledTimes(1)
  const call = runModel.mock.calls[0]
  if (!call) throw new Error('摘要回调缺失')
  const [input, signal] = call
  expect(signal).toBe(request.signal)
  expect(Object.isFrozen(input)).toBe(true)
  expect(input.toolChoice).toBe('none')
  expect(input.tools).toEqual([])
  const [message] = input.messages
  if (message?.role !== 'user' || !message.content[0])
    throw new Error('摘要资料必须是 user 文本')
  expect(JSON.parse(message.content[0].text)).toEqual([
    { kind: 'history', messages: unit('first', 2).messages },
    { kind: 'history', messages: unit('second', 4).messages },
  ])
  expect(checkpoint).toMatchObject({
    compactionId: 'checkpoint-id',
    strategyId: 'model-summary',
    strategyRevision: '1',
    source: { revision: 'history-1', throughSeq: 9 },
    coveredUnitIds: ['first', 'second'],
  })
  expect(checkpoint.summary.content.at(-1)?.text).toBe('原历史的摘要。')
  expect(effectiveHistory.units.map(({ unitId }) => unitId)).toEqual([
    'prefix',
    'compaction:checkpoint-id',
    'current',
  ])
  expect(Object.isFrozen(effectiveHistory)).toBe(true)
  expect(captureHistory(effectiveHistory)).toEqual(effectiveHistory)
})

test('历史过期、覆盖当前输入或检查点身份冲突时零模型调用', async () => {
  const runModel = mock(async () => completed)
  const { request } = fixture(runModel)
  const service = createCompactionService()
  await expect(
    service.compact({
      ...request,
      plan: {
        ...request.plan,
        boundary: { ...request.history.boundary, revision: 'stale' },
      },
    }),
  ).rejects.toThrow('压缩计划与原历史边界不一致')
  await expect(
    service.compact({
      ...request,
      plan: { ...request.plan, unitIds: ['current'] },
    }),
  ).rejects.toThrow('压缩计划覆盖必须保留的历史单元')
  await expect(
    service.compact({ ...request, compactionId: '' }),
  ).rejects.toThrow('模型字符串字段无效')
  await expect(
    service.compact({
      ...request,
      history: {
        ...request.history,
        units: [
          unit('compaction:checkpoint-id', 1),
          ...request.history.units.slice(1),
        ],
      },
    }),
  ).rejects.toThrow('压缩检查点身份与原历史冲突')
  expect(runModel).not.toHaveBeenCalled()
})

test('已取消的请求直接返回脱敏 AbortError', async () => {
  const runModel = mock(async () => completed)
  const { request, controller } = fixture(runModel)
  controller.abort('私有取消原因')
  await expect(
    createCompactionService().compact(request),
  ).rejects.toMatchObject({
    name: 'AbortError',
    message: '上下文压缩已取消',
  })
  expect(runModel).not.toHaveBeenCalled()
})

test.each(['成功', '失败'] as const)(
  '取消后等待原回调%s收尾再拒绝',
  async (outcome) => {
    const entered = Promise.withResolvers<AbortSignal>()
    const reply = Promise.withResolvers<SummaryResult>()
    const runModel = mock<CompactionRequest['runModel']>((_input, signal) => {
      entered.resolve(signal)
      return reply.promise
    })
    const { request, controller } = fixture(runModel)
    const pending = createCompactionService().compact(request)
    const settled = mock(() => {})
    void pending.then(settled, settled)

    const receivedSignal = await entered.promise
    controller.abort('私有取消原因')
    await new Promise<void>((resolve) => setImmediate(resolve))
    const settledBeforeReply = settled.mock.calls.length
    if (outcome === '成功') reply.resolve(completed)
    else reply.reject(new Error('晚到的回调错误'))

    expect(receivedSignal.aborted).toBe(true)
    expect(settledBeforeReply).toBe(0)
    await expect(pending).rejects.toMatchObject({
      name: 'AbortError',
      message: '上下文压缩已取消',
    })
    expect(runModel).toHaveBeenCalledTimes(1)
  },
)

test('Core 回调失败时保留原错误且不重试', async () => {
  const failure = new Error('模型结算未确认')
  const runModel = mock(async () => {
    throw failure
  })
  const { request } = fixture(runModel)
  await expect(createCompactionService().compact(request)).rejects.toBe(failure)
  expect(runModel).toHaveBeenCalledTimes(1)
})

test('摘要被截断时拒绝使用结果且不重试', async () => {
  const runModel = mock(async () => ({
    ...completed,
    finishReason: 'length' as const,
  }))
  const { request } = fixture(runModel)
  await expect(createCompactionService().compact(request)).rejects.toThrow(
    '压缩模型未正常结束',
  )
  expect(runModel).toHaveBeenCalledTimes(1)
})
