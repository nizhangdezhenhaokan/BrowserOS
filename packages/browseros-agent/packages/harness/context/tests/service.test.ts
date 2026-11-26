/** 用受控上界与确定性历史验证组装协议，不调用 Provider。 */
import { expect, mock, test } from 'bun:test'
import { Buffer } from 'node:buffer'
import type {
  ContextAssemblyRequest,
  ContextDataContribution,
  ContextHistoryUnit,
  ContextInstruction,
  ContextTokenEstimate,
  ContextToolContribution,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelMessage,
  ModelTextPart,
} from '@browseros/harness-core-api/ports/model'
import {
  CONTEXT_ASSEMBLY_REVISION,
  type ContextServiceDependencies,
  contextDigest,
  createContextService,
} from '../src/service'

const model = { providerId: 'fake', providerRevision: 'r1', modelId: 'model' }
const agent = { agentDefinitionId: 'agent', revision: 'a1' }
const content = (text: string): [ModelTextPart] => [{ type: 'text', text }]
const current = { role: 'user', content: content('当前输入😀') } as const
const profileId = 'profile'
const threadId = 'thread'
const turnId = 'active-turn'
const boundary = {
  profileId,
  threadId,
  throughSeq: 20,
  projectorVersion: 1,
  revision: 'history-a',
}
const known: ContextTokenEstimate = {
  estimatorId: 'fake-meter',
  estimatorRevision: '1',
  estimatedTokens: 3,
  upperBoundTokens: 5,
}

function userUnit(
  unitId: string,
  seq: number,
  text: string,
  retention: ContextHistoryUnit['retention'] = 'compactable',
): ContextHistoryUnit {
  return {
    unitId,
    retention,
    sources: [{ type: 'events', afterSeq: seq - 1, throughSeq: seq }],
    messages: [{ role: 'user', content: content(text) }],
  }
}

const active = userUnit('current', 20, current.content[0].text, 'required')

function toolUnit(
  status: Extract<ModelMessage, { role: 'tool' }>['status'] = 'succeeded',
  toolTurnId = 'past-turn',
): ContextHistoryUnit {
  return {
    unitId: 'exchange',
    retention: status === 'indeterminate' ? 'required' : 'compactable',
    sources: [
      {
        type: 'model-response',
        turnId: 'past-turn',
        call: {
          modelRequestId: 'past-call',
          attempt: 1,
          purpose: { type: 'step', step: 1 },
        },
        status: 'completed',
      },
      {
        type: 'tool-invocation',
        turnId: toolTurnId,
        invocationId: 'actual-invocation',
      },
    ],
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '运行依据' },
          {
            type: 'tool-call',
            modelCallId: 'proposal',
            toolName: 'lookup',
            argumentsText: ' { "n": 2 } ',
          },
        ],
      },
      {
        role: 'tool',
        modelCallId: 'proposal',
        invocationId: 'actual-invocation',
        status,
        content: content('完整反馈'),
      },
    ],
  }
}

function fixture(overrides: Partial<ContextAssemblyRequest> = {}) {
  const turn = new AbortController()
  const own = new AbortController()
  const request: ContextAssemblyRequest = {
    context: {
      hostEpoch: 'host',
      principal: { profileId, subjectId: 'subject' },
      execution: { threadId, turnId, agentInstanceId: 'instance' },
      lineage: { type: 'root' },
      authorization: { scopeId: 'auth', policyRevision: 'p1', readOnly: true },
      budget: {
        accountId: 'budget',
        limits: {
          maxSteps: null,
          maxModelAttempts: null,
          maxToolCalls: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          timeoutMs: null,
          maxConcurrency: null,
          maxArtifactBytes: null,
        },
      },
      signal: turn.signal,
      deadlineAt: null,
      resources: { scopeId: 'scope', workspace: null, references: [] },
    },
    call: {
      modelRequestId: 'current-call',
      attempt: 1,
      purpose: { type: 'step', step: 2 },
    },
    turnConfiguration: {
      profileId,
      revision: 'turn-config',
      agent,
      driver: {
        kind: 'native-loop',
        model,
        capabilities: {
          interrupt: true,
          resume: false,
          steer: false,
          approvalBridge: false,
          contextInspection: 'full',
        },
      },
    },
    model: {
      model,
      adapterId: 'fake',
      adapterRevision: 'v1',
      settings: {
        maxOutputTokens: 20,
        temperature: null,
        reasoningEffort: null,
        stop: [],
      },
      capabilities: {
        contextWindowTokens: null,
        maxOutputTokens: 200,
        toolCalls: true,
        reasoning: true,
      },
    },
    history: {
      boundary,
      activeInput: { turnId, unitId: active.unitId },
      units: [active],
    },
    assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
    instructions: [],
    data: [],
    tools: [],
    toolChoice: 'none',
    limits: {
      maxInputTokens: 100,
      maxInputBytes: 8192,
      maxMessages: 32,
      maxTools: 4,
      maxInstructionParts: 8,
      maxMetadataBytes: 8192,
    },
    signal: own.signal,
    ...overrides,
  }
  return { request, turn, own }
}

function create(
  estimateTokens: ContextServiceDependencies['estimateTokens'] = async () =>
    known,
) {
  return createContextService({
    estimateTokens,
    now: () => 10,
    scheduleDeadline: () => () => {},
  })
}

test('组装冻结的真实请求、来源和完整 UTF-8 计量，并只保留一次活跃输入', async () => {
  const { request } = fixture()
  const instructions = content('原始指令')
  const instruction: ContextInstruction = {
    source: {
      type: 'agent-definition',
      definition: agent,
      sectionId: 'main',
      digest: contextDigest(instructions),
    },
    content: instructions,
  }
  const observation = content('网页文本 😀')
  const data: ContextDataContribution = {
    source: {
      type: 'resource',
      resource: { namespace: 'browser', resourceId: 'a\n"b' },
      revision: 'obs',
      digest: contextDigest(observation),
    },
    content: observation,
  }
  const definition = {
    name: 'lookup',
    description: '读取',
    inputSchema: { properties: { n: { type: 'integer' } } },
  }
  const tool: ContextToolContribution = {
    source: {
      type: 'tool-definition',
      toolName: definition.name,
      revision: 'tool-1',
      digest: contextDigest(definition),
    },
    definition,
  }
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<ContextTokenEstimate>()
  const estimator = mock<ContextServiceDependencies['estimateTokens']>(
    async (snapshot) => {
      expect(Object.isFrozen(snapshot.input.tools[0]?.inputSchema)).toBe(true)
      expect(snapshot.configuration).toEqual(request.model)
      entered.resolve()
      return release.promise
    },
  )
  const running = create(estimator).assemble({
    ...request,
    instructions: [instruction],
    data: [data],
    tools: [tool],
    toolChoice: 'auto',
    history: { ...request.history, units: [toolUnit(), active] },
  })
  await entered.promise
  definition.inputSchema.properties.n.type = 'changed'
  instructions[0] = { type: 'text', text: 'changed' }
  observation[0] = { type: 'text', text: 'changed' }
  release.resolve(known)
  const result = await running
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  const { snapshot } = result
  const input = snapshot.request.input
  expect(input.instructions).toEqual(content('原始指令'))
  expect(input.messages).toEqual([
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `[上下文数据来源] ${JSON.stringify({ type: 'resource', resource: data.source.type === 'resource' ? data.source.resource : null, revision: 'obs' })}`,
        },
        ...content('网页文本 😀'),
      ],
    },
    ...toolUnit().messages,
    current,
  ])
  expect(input.tools[0]?.inputSchema).toEqual({
    properties: { n: { type: 'integer' } },
  })
  expect(estimator.mock.calls[0]?.[0]).toBe(snapshot.request)
  expect(
    snapshot.provenance.map(({ target, index }) => [target, index]),
  ).toEqual([
    ['instruction', 0],
    ['message', 0],
    ['message', 1],
    ['message', 2],
    ['message', 3],
    ['tool', 0],
  ])
  expect(Object.isFrozen(snapshot.provenance[1]?.sources[0])).toBe(true)
  expect(snapshot.measurement.inputBytes).toBe(
    Buffer.byteLength(JSON.stringify(input)),
  )
  expect(snapshot.measurement.metadataBytes).toBe(
    Buffer.byteLength(
      JSON.stringify({
        boundary,
        assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
        provenance: snapshot.provenance,
        tokens: snapshot.measurement.tokens,
      }),
    ),
  )
})

test.each([
  [
    '跨 Turn 活跃输入',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      activeInput: { turnId: 'other', unitId: 'current' },
    }),
  ],
  [
    '跨 Profile 边界',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      boundary: { ...boundary, profileId: 'other' },
    }),
  ],
  [
    '未知历史投影版本',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      boundary: { ...boundary, projectorVersion: 99 },
    }),
  ],
  [
    '重复输入事件',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      units: [userUnit('clone', 20, '重复'), active],
    }),
  ],
  [
    '缺少反馈的提议',
    (request: ContextAssemblyRequest) => {
      const unit = toolUnit()
      return {
        ...request.history,
        units: [{ ...unit, messages: [unit.messages[0]] as const }, active],
      }
    },
  ],
  [
    '真实工具所属 Turn 错误',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      units: [toolUnit('succeeded', 'wrong-turn'), active],
    }),
  ],
  [
    '未知结果被标为可压缩',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      units: [
        { ...toolUnit('indeterminate'), retention: 'compactable' as const },
        active,
      ],
    }),
  ],
  [
    '跨水位事件',
    (request: ContextAssemblyRequest) => ({
      ...request.history,
      units: [userUnit('future', 21, '超界'), active],
    }),
  ],
] as const)('%s 阻止组装', async (_label, history) => {
  const { request } = fixture()
  const estimate = mock(async () => known)
  expect(
    await create(estimate).assemble({ ...request, history: history(request) }),
  ).toMatchObject({
    status: 'blocked',
    reason: 'invalid-history',
    measurement: null,
  })
  expect(estimate).not.toHaveBeenCalled()
})

test('错误摘要、模型引用、未支持的历史能力和旧组装版本明确阻断', async () => {
  const { request } = fixture()
  const instructions = content('正文')
  const bogus: ContextInstruction = {
    source: {
      type: 'platform-instruction',
      sectionId: 'p',
      revision: 'r1',
      digest: 'wrong',
    },
    content: instructions,
  }
  const unsupported: ContextAssemblyRequest[] = [
    { ...request, instructions: [bogus] },
    { ...request, assemblyRevision: 'old' },
    { ...request, toolChoice: 'auto' },
    {
      ...request,
      model: {
        ...request.model,
        model: { ...model, providerRevision: 'wrong' },
      },
    },
    {
      ...request,
      history: { ...request.history, units: [toolUnit(), active] },
      model: {
        ...request.model,
        capabilities: { ...request.model.capabilities, reasoning: false },
      },
    },
  ]
  for (const input of unsupported)
    expect(await create().assemble(input)).toMatchObject({
      status: 'blocked',
      reason: 'unsupported',
    })
})

test('拒绝 getter 与非可信输入来源，不调用估算器', async () => {
  const { request } = fixture()
  const getter = mock(() => 'sensitive')
  const history = { ...request.history, boundary: { ...boundary } }
  Object.defineProperty(history.boundary, 'revision', { get: getter })
  const estimate = mock(async () => known)
  expect(
    await create(estimate).assemble({ ...request, history }),
  ).toMatchObject({ reason: 'invalid-history' })
  expect(getter).not.toHaveBeenCalled()
  expect(estimate).not.toHaveBeenCalled()
})

test('固定上界受输出预留和执行预算约束，经验估计无法产生 ready', async () => {
  const { request } = fixture()
  const estimate = (upper: number | null) => async () => ({
    ...known,
    upperBoundTokens: upper,
  })
  const window = {
    ...request.model,
    capabilities: { ...request.model.capabilities, contextWindowTokens: 100 },
  }
  expect(
    await create(estimate(80)).assemble({ ...request, model: window }),
  ).toMatchObject({ status: 'ready' })
  expect(
    await create(estimate(81)).assemble({ ...request, model: window }),
  ).toMatchObject({ reason: 'capacity' })
  const budget = {
    ...request.context.budget,
    limits: { ...request.context.budget.limits, maxInputTokens: 30 },
  }
  expect(
    await create(estimate(31)).assemble({
      ...request,
      context: { ...request.context, budget },
    }),
  ).toMatchObject({ reason: 'capacity' })
  expect(await create(estimate(null)).assemble(request)).toMatchObject({
    reason: 'token-count-unknown',
    measurement: { tokens: { upperBoundTokens: null } },
  })
  expect(await create(estimate(1)).assemble(request)).toMatchObject({
    reason: 'token-count-unknown',
  })
})

test('容量不足时只提出连续可压缩单元，保留未知工具结果及当前输入', async () => {
  const { request } = fixture()
  const history = {
    ...request.history,
    units: [
      userUnit('old-1', 2, '早期一'),
      userUnit('old-2', 4, '早期二'),
      toolUnit('indeterminate'),
      active,
    ],
  }
  const estimate: ContextServiceDependencies['estimateTokens'] = async ({
    input,
  }) => ({
    ...known,
    estimatedTokens: null,
    upperBoundTokens: input.messages.length * 10,
  })
  const result = await create(estimate).assemble({
    ...request,
    history,
    limits: { ...request.limits, maxMessages: 4, maxInputTokens: 40 },
  })
  expect(result).toMatchObject({
    status: 'compaction-required',
    plan: { boundary, unitIds: ['old-1', 'old-2'], targetInputTokens: 40 },
    measurement: { tokens: { upperBoundTokens: 50 } },
  })
  expect(result).not.toHaveProperty('snapshot')
  expect(
    await create(estimate).assemble({
      ...request,
      history,
      limits: { ...request.limits, maxMessages: 2 },
    }),
  ).toMatchObject({ reason: 'capacity' })
})

test('每种容量上限都独立生效，包括来源计量', async () => {
  const { request } = fixture()
  const limits = [
    { maxInputBytes: 1 },
    { maxMetadataBytes: 1 },
    { maxMessages: 0 },
  ]
  for (const limit of limits)
    expect(
      await create().assemble({
        ...request,
        limits: { ...request.limits, ...limit },
      }),
    ).toMatchObject({ status: 'blocked', reason: 'capacity' })
})

test('被必保留工具单元分隔的区间各自占用一条摘要消息', async () => {
  const { request } = fixture()
  const history = {
    ...request.history,
    units: [
      userUnit('old-1', 2, '早期一'),
      userUnit('old-2', 4, '早期二'),
      toolUnit('indeterminate'),
      userUnit('old-3', 8, '稍晚'),
      active,
    ],
  }
  const context = create()

  expect(
    await context.assemble({
      ...request,
      history,
      limits: { ...request.limits, maxMessages: 4 },
    }),
  ).toMatchObject({ status: 'blocked', reason: 'capacity' })
  expect(
    await context.assemble({
      ...request,
      history,
      limits: { ...request.limits, maxMessages: 5 },
    }),
  ).toMatchObject({
    status: 'compaction-required',
    plan: { unitIds: ['old-1', 'old-2'] },
  })
})

test('已压缩用户摘要保留原检查点来源，并拒绝重复保留覆盖单元', async () => {
  const { request } = fixture()
  const summary = { role: 'user', content: content('早期摘要') } as const
  const unit: ContextHistoryUnit = {
    unitId: 'summary',
    retention: 'compactable',
    messages: [summary],
    sources: [
      {
        type: 'compaction',
        checkpoint: {
          compactionId: 'compaction',
          revision: 'cp-1',
          source: { ...boundary, revision: 'history-before' },
          coveredUnitIds: ['old'],
          strategyId: 'summary',
          strategyRevision: '1',
          summary,
          digest: contextDigest(summary),
        },
      },
    ],
  }
  const service = create()
  expect(
    await service.assemble({
      ...request,
      history: { ...request.history, units: [unit, active] },
    }),
  ).toMatchObject({
    status: 'ready',
    snapshot: {
      provenance: [{ sources: unit.sources }, { sources: active.sources }],
    },
  })
  expect(
    await service.assemble({
      ...request,
      history: {
        ...request.history,
        units: [unit, userUnit('old', 2, '早期'), active],
      },
    }),
  ).toMatchObject({ status: 'blocked', reason: 'invalid-history' })
})

test.each(['attempt', 'turn', 'deadline'] as const)(
  '%s 取消通知估算器并等待其原任务退出',
  async (source) => {
    const { request, own, turn } = fixture()
    const entered = Promise.withResolvers<AbortSignal>()
    const abortFinished = Promise.withResolvers<ContextTokenEstimate>()
    let due: (() => void) | undefined
    const dispose = mock(() => {})
    const service = createContextService({
      now: () => 10,
      scheduleDeadline: (_at, onDue) => {
        due = onDue
        return dispose
      },
      estimateTokens: async (_request, signal) => {
        entered.resolve(signal)
        return abortFinished.promise
      },
    })
    const assembling = service.assemble({
      ...request,
      context: { ...request.context, deadlineAt: 20 },
    })
    const completed = mock(() => {})
    void assembling.then(completed, completed)
    const signal = await entered.promise
    if (source === 'attempt') own.abort('private')
    else if (source === 'turn') turn.abort('private')
    else due?.()
    await Promise.resolve()
    expect(signal.aborted).toBe(true)
    expect(completed).not.toHaveBeenCalled()
    expect(dispose).not.toHaveBeenCalled()
    abortFinished.resolve(known)
    await expect(assembling).rejects.toMatchObject({
      name: 'AbortError',
      message: '上下文组装已取消',
    })
    expect(dispose).toHaveBeenCalledTimes(1)
  },
)

test('已取消或已过期限时零估算和零期限登记', async () => {
  const { request, own } = fixture()
  const estimateTokens = mock(async () => known)
  const scheduleDeadline = mock(() => () => {})
  const service = createContextService({
    now: () => 10,
    scheduleDeadline,
    estimateTokens,
  })
  await expect(
    service.assemble({
      ...request,
      context: { ...request.context, deadlineAt: 10 },
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  own.abort()
  await expect(service.assemble(request)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(estimateTokens).not.toHaveBeenCalled()
  expect(scheduleDeadline).not.toHaveBeenCalled()
})
