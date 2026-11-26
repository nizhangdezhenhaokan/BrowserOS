/** 通过真实 Boot、Core 门面和 SQLite 验证 NativeLoopDriver。 */
import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import type { DriverExecutionRequest } from '@browseros/harness-core-api/execution-driver'
import type {
  ModelEvent,
  ModelPrepareRequest,
  ModelRequestSnapshot,
  ModelResult,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import { ThreadEventNotificationSchema } from '@browseros/harness-protocol/app/event-stream'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import { HarnessSuccessResponseSchemas } from '@browseros/harness-protocol/app/schema'
import type {
  TurnBudgetLimits,
  TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import {
  HARNESS_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
} from '@browseros/harness-protocol/rpc/version'
import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { createVerifyDispatchClaim } from '../../../boot/src/factories/verify-dispatch-claim'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCompactionService } from '../../../compaction/src/service'
import { contextDigest } from '../../../context/src/data'
import {
  CONTEXT_ASSEMBLY_REVISION,
  createContextService,
} from '../../../context/src/service'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { createNativeLoopDriver } from '../../../core/src/drivers/native-loop-driver'
import { createModelExecutionLedger } from '../../../core/src/persistence/model-execution-ledger'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { createToolRegistry } from '../../../core/src/tools/tool-registry'
import {
  caller,
  checkSqliteStartup,
  coreOptions,
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'

const host = 'native-loop-sqlite'
const who = caller(host)
const definition = {
  name: 'echo-count',
  description: '返回原计数',
  inputSchema: { type: 'integer' },
} as const
const usage = {
  inputTokens: 30,
  outputTokens: 10,
  cacheReadInputTokens: null,
  reasoningOutputTokens: null,
} as const

function reply(step: number): Extract<ModelResult, { status: 'completed' }> {
  const text = { type: 'text', text: `第 ${step} 步` } as const
  return {
    status: 'completed',
    finishReason: step < 3 ? 'tool-calls' : 'stop',
    response: {
      role: 'assistant',
      content:
        step < 3
          ? [
              { type: 'reasoning', text: '内部推理' },
              text,
              {
                type: 'tool-call',
                modelCallId: `proposal-${step}`,
                toolName: definition.name,
                argumentsText: String(step),
              },
            ]
          : [text],
    },
    usage,
    providerRequestId: null,
    error: null,
  }
}

function modelFixture(
  options: {
    readonly onExecute?: (
      snapshot: ModelRequestSnapshot,
      prepare: ModelPrepareRequest,
    ) => void
    readonly finished?: Promise<void>
    readonly onFirstText?: () => void
    readonly firstTextGate?: Promise<void>
    readonly lastText?: string
    readonly beforeStep?: (step: number) => Promise<void> | undefined
  } = {},
) {
  const requests: ModelRequestSnapshot[] = []
  const prepare = mock<ModelService['prepare']>(async (request) => {
    const execute: PreparedModelCall['execute'] = (snapshot) => {
      requests.push(snapshot)
      options.onExecute?.(snapshot, request)
      const { purpose } = snapshot.call
      if (purpose.type !== 'step') throw new Error('测试期待普通模型步骤')
      const base = reply(purpose.step)
      const result =
        options.lastText && purpose.step === 3
          ? ({
              ...base,
              response: {
                role: 'assistant',
                content: [
                  { type: 'text', text: options.lastText.slice(0, 2) },
                  { type: 'text', text: options.lastText.slice(2) },
                ],
              },
            } as const)
          : base
      return {
        events: (async function* (): AsyncGenerator<ModelEvent> {
          await options.beforeStep?.(purpose.step)
          for (const [index, part] of result.response.content.entries()) {
            if (
              options.firstTextGate &&
              purpose.step === 1 &&
              part.type === 'text'
            ) {
              yield {
                type: 'part/started',
                index,
                part: { type: 'text', text: '' },
              }
              yield { type: 'part/delta', index, delta: part.text }
              options.onFirstText?.()
              await options.firstTextGate
            } else if (options.lastText && purpose.step === 3 && index === 0) {
              yield {
                type: 'part/started',
                index,
                part: { type: 'text', text: options.lastText.slice(0, 1) },
              }
            } else yield { type: 'part/started', index, part }
          }
          if (options.lastText && purpose.step === 3) {
            // 第二块先有内容，第一块稍后追加。最终正文仍按模型块序排列。
            yield {
              type: 'part/delta',
              index: 0,
              delta: options.lastText.slice(1, 2),
            }
          }
          yield { type: 'settled', result }
        })(),
        finished:
          options.finished ??
          (purpose.step === 1 ? options.firstTextGate : undefined) ??
          Promise.resolve(),
      }
    }
    return {
      configuration: {
        model: request.model,
        settings: request.settings,
        adapterId: 'fake-loop',
        adapterRevision: '1',
        capabilities: {
          contextWindowTokens: 4096,
          maxOutputTokens: 256,
          reasoning: true,
          toolCalls: true,
        },
      },
      execute,
      dispose: async () => {},
    }
  })
  return { prepare, requests }
}

function loopFixture(
  path: string,
  model: ModelService,
  webSocket = false,
  beforeHistory?: () => Promise<void>,
) {
  const scopes = createScopeRegistry(host)
  const core = coreOptions(host)
  const own = scope(host, 'read')
  const guest = { profileId: 'guest-profile', subjectId: 'guest-subject' }
  const callerAccess = webSocket
    ? createCallerAccess(
        host,
        async ({ caller: incoming, access, operation }) => {
          if (operation.method === 'history/read') await beforeHistory?.()
          const identity =
            incoming.type === 'connection'
              ? incoming.session
              : incoming.principal
          const matches = (principal: typeof guest) =>
            identity.profileId === principal.profileId &&
            identity.subjectId === principal.subjectId
          return matches(own.principal) || (access === 'read' && matches(guest))
            ? { allowed: true, authorization: own.authorization }
            : { allowed: false }
        },
      )
    : core.callerAccess
  const {
    hostEpoch: _host,
    projector: _projector,
    now: _now,
    ...storage
  } = sqliteOptions(path, host)
  const registry = createToolRegistry()
  const values: number[] = []
  const registered = registry.register(
    {
      toolName: definition.name,
      revision: 'echo-v1',
      scopeId: 'native-tools',
      namespace: 'test',
      ownerId: 'test-owner',
      schemaVersion: 1,
      description: definition.description,
      inputSchema: definition.inputSchema,
      outputSchema: { type: 'integer' },
      effects: ['read'],
      requiredCapabilities: [],
      timeoutMs: 10_000,
      concurrencyKey: null,
      idempotency: 'none',
    },
    {
      async execute(intent) {
        const value = intent.arguments
        if (typeof value !== 'number') throw new Error('工具期待整数')
        values.push(value)
        return {
          value,
          modelContent: [{ type: 'text', text: `真实反馈 ${value}` }],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
      },
    },
  )
  const readyDriver =
    Promise.withResolvers<ReturnType<typeof createNativeLoopDriver>>()
  const accepted =
    Promise.withResolvers<DriverExecutionRequest<'native-loop'>>()
  const expiresAt = Date.now() + 30_000
  const options: CoreBootstrapOptions = {
    hostEpoch: host,
    storage: {
      ...storage,
      async resolveAccess(input, options) {
        // 第二个 Profile 可以使用自己的只读 SQLite 范围，用于验证真实行过滤。
        if (
          webSocket &&
          input.access === 'read' &&
          input.principal.profileId === guest.profileId &&
          input.principal.subjectId === guest.subjectId
        )
          return { type: 'profile' }
        return storage.resolveAccess(input, options)
      },
    },
    core: {
      ...core,
      limits: {
        ...core.limits,
        maxAssistantTextLength: webSocket
          ? 8192
          : core.limits.maxAssistantTextLength,
      },
      callerAccess,
      scopeRegistry: scopes,
      checkStartup: checkSqliteStartup,
    },
    tools: {
      readCurrent: createReadCurrentToolPolicy({
        hostEpoch: host,
        scopes,
        now: core.clock.now,
        async readOwnerPolicy(_live, request) {
          // Fixture 只授权当前执行的只读计数工具，Boot 仍核对活跃作用域和最终 intent。
          if (
            request.intent.descriptor.reference.registrationId !==
            registered.descriptor.reference.registrationId
          )
            return null
          return {
            binding: request.binding,
            policyRevision: request.intent.context.authorization.policyRevision,
            active: true,
            expiresAt: null,
            limits: { readOnly: true, effects: ['read'], capabilities: [] },
            resourceGrants: [],
            approval:
              webSocket && request.intent.arguments === 1
                ? {
                    reason: '确认第一次计数',
                    argumentsSummary: '计数 1',
                    resourceScopeSummary: '只读测试工具',
                    expiresAt,
                  }
                : null,
          }
        },
      }),
      ledger: {
        async resolveAccess(input, request) {
          if (
            (!webSocket && input.type !== 'internal') ||
            input.hostEpoch !== host
          )
            throw new Error('工具测试需要原 Host 主体')
          const { profileId, subjectId } =
            input.type === 'internal' ? input.principal : input.session
          return {
            ...scope(host, request.method === 'tool/read' ? 'read' : 'write'),
            principal: { profileId, subjectId },
          }
        },
        verifyDispatchClaim: createVerifyDispatchClaim(scopes),
      },
      executor: {
        registry,
        resolveScope: () => 'native-tools',
        resolveAction: () => ({ effects: ['read'], resources: [] }),
      },
      notifyApproval: () => {},
      createDrivers(executor, persistence) {
        const driver = createNativeLoopDriver({
          executor,
          persistence,
          model,
          clock: core.clock,
          nextId: (kind) => `${kind}-${crypto.randomUUID()}`,
          nextItemId: core.ids.nextItemId,
          context: createContextService({
            now: core.clock.now,
            scheduleDeadline: core.scheduleDeadline,
            estimateTokens: async () => ({
              estimatorId: 'fake-loop',
              estimatorRevision: '1',
              estimatedTokens: 64,
              upperBoundTokens: 96,
            }),
          }),
          resolveTurnSetup(request) {
            accepted.resolve(request)
            const reference = registered.descriptor.reference
            return {
              settings: {
                maxOutputTokens: 64,
                temperature: null,
                reasoningEffort: null,
                stop: [],
              },
              modelLimits: {
                maxRequestBytes: 8192,
                maxStreamBytes: webSocket ? 32768 : 8192,
                maxParts: 16,
              },
              maxHistoryRecords: 32,
              assembly: {
                assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
                instructions: [],
                data: [],
                tools: [
                  {
                    definition,
                    source: {
                      type: 'tool-definition',
                      toolName: reference.toolName,
                      revision: reference.revision,
                      digest: contextDigest(definition),
                    },
                  },
                ],
                toolChoice: 'auto',
                limits: {
                  maxInputTokens: 1024,
                  maxInputBytes: 8192,
                  maxMessages: 16,
                  maxTools: 1,
                  maxInstructionParts: 0,
                  maxMetadataBytes: 8192,
                },
              },
              toolReferences: [reference],
              toolLimits: {
                maxArgumentsBytes: 64,
                maxResultBytes: 1024,
                maxModelContentBytes: 256,
                maxArtifacts: 0,
                maxResourceEffects: 0,
              },
            }
          },
        })
        readyDriver.resolve(driver)
        return [driver]
      },
    },
  }
  return {
    options,
    own: own.principal,
    guest,
    values,
    driver: readyDriver.promise,
    accepted: accepted.promise,
  }
}

async function openLoop(path: string, model: ModelService) {
  const { options, ...fixture } = loopFixture(path, model)
  return { ...fixture, boot: await createCoreBootstrap(options) }
}

async function start(boot: CoreBootstrap, budget: TurnBudgetLimits) {
  await boot.start()
  const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
  const { turnId } = requireSuccess(
    await boot.facade.startTurn(who, {
      threadId: thread.threadId,
      clientRequestId: 'native-turn',
      input: [{ type: 'text', text: '执行两次计数' }],
      budget,
    }),
  )
  return { threadId: thread.threadId, turnId }
}

async function waitForTurn(
  boot: CoreBootstrap,
  target: { threadId: string; turnId: string },
  status: TurnStatus,
) {
  const deadline = performance.now() + 3000
  do {
    const { turn } = requireSuccess(await boot.facade.readTurn(who, target))
    if (turn.status === status) return turn
    await Bun.sleep(5)
  } while (performance.now() < deadline)
  throw new Error(`测试未观察到 Turn ${status}`)
}

async function close(boot: CoreBootstrap) {
  expect(
    await boot.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

test('Boot 通过真实 SQLite 完成三步模型、两次工具，派发请求和已落盘快照一致', async () => {
  await withSqliteFile(async (path) => {
    let probe: Database | undefined
    const seen: ModelRequestSnapshot[] = []
    const model = modelFixture({
      onExecute(snapshot) {
        const row = probe
          ?.query<
            { request_json: string; settlement_json: string | null },
            [string, number]
          >(
            'SELECT request_json, settlement_json FROM harness_model_attempts WHERE model_request_id = ? AND attempt = ?',
          )
          .get(snapshot.call.modelRequestId, snapshot.call.attempt)
        // 另一连接在派发刚进入时已能读到原请求，随后才有结算。
        expect(row?.settlement_json).toBeNull()
        if (!row) throw new Error('未读到派发前的原请求')
        seen.push(JSON.parse(row.request_json))
      },
    })
    const { boot, values } = await openLoop(path, model)
    try {
      probe = new Database(path, { readonly: true })
      const target = await start(boot, {
        maxSteps: 3,
        maxModelAttempts: 3,
        maxToolCalls: 2,
      })
      await waitForTurn(boot, target, 'completed')
      expect(model.requests.map(({ call }) => call.purpose)).toEqual(
        [1, 2, 3].map((step) => ({ type: 'step', step })),
      )
      expect(seen).toEqual(model.requests)
      const toolRows = probe
        .query<{ snapshot_json: string }, []>(
          'SELECT snapshot_json FROM harness_tool_invocations',
        )
        .all()
      expect(
        toolRows.map(({ snapshot_json }) => {
          const { status, error } = JSON.parse(snapshot_json)
          return { status, error }
        }),
      ).toEqual([
        { status: 'succeeded', error: null },
        { status: 'succeeded', error: null },
      ])
      expect(values).toEqual([1, 2])
      const history = requireSuccess(
        await boot.facade.readHistory(who, { threadId: target.threadId }),
      )
      const payloads = history.items.map(({ payload }) => payload)
      expect(payloads.filter((p) => p.type === 'assistant_message')).toEqual(
        [1, 2, 3].map((step) => ({
          type: 'assistant_message',
          text: `第 ${step} 步`,
          status: 'completed',
        })),
      )
      const tools = payloads.filter((p) => p.type === 'tool_call')
      expect(tools).toHaveLength(2)
      const feedback = tools.map(
        (tool, index) =>
          ({
            role: 'tool',
            modelCallId: `proposal-${index + 1}`,
            invocationId: tool.invocationId,
            status: 'succeeded',
            content: [{ type: 'text', text: `真实反馈 ${index + 1}` }],
          }) as const,
      )
      expect(
        model.requests.map(({ input }) =>
          input.messages.filter(({ role }) => role === 'tool'),
        ),
      ).toEqual([[], feedback.slice(0, 1), feedback])
      expect(JSON.stringify(payloads)).not.toContain('内部推理')
    } finally {
      probe?.close()
      await close(boot)
    }
  })
})

test('重开后按中间区间压缩工具步骤，只对仍有效的记录计数', async () => {
  await withSqliteFile(async (path) => {
    const { boot } = await openLoop(path, modelFixture())
    let threadId: string
    try {
      const target = await start(boot, {
        maxSteps: 3,
        maxToolCalls: 2,
        maxModelAttempts: 3,
      })
      await waitForTurn(boot, target, 'completed')
      threadId = target.threadId
    } finally {
      await close(boot)
    }
    const storage = await createSqliteStorage(
      sqliteOptions(path, 'history-reader'),
    )
    const reader = scope('history-reader', 'read')
    try {
      const ledger = createModelExecutionLedger(storage.persistence, {
        now: Date.now,
      })
      const history = await ledger.readHistory(reader, threadId, 6)
      const firstTool = history?.units[1]
      const secondTool = history?.units[2]
      if (!history || !firstTool || !secondTool)
        throw new Error('缺少已配对的工具步骤')
      // 只压缩第一组。至少一组未覆盖的模型提议和真实工具反馈仍须完整地传给 Core。
      const candidate = await createCompactionService().compact({
        history,
        compactionId: 'tool-summary',
        signal: new AbortController().signal,
        plan: {
          boundary: history.boundary,
          unitIds: [firstTool.unitId],
          targetInputTokens: 50,
        },
        runModel: async () => reply(3),
      })
      expect(
        await storage.persistence.write(
          scope('history-reader', 'write'),
          async (tx) => ({
            action: 'commit',
            value: await tx.contextCompactions.insert(candidate.checkpoint),
          }),
        ),
      ).toMatchObject({ status: 'committed', value: true })
      // 6 条原记录折叠为 1 条摘要、1 条输入、2 个模型步骤及 1 条工具反馈。
      const restored = await ledger.readHistory(reader, threadId, 5)
      expect(restored).toEqual(candidate.effectiveHistory)
      expect(restored?.units[2]?.messages[1]).toMatchObject({
        role: 'tool',
        content: [{ type: 'text', text: '真实反馈 2' }],
      })
      await expect(ledger.readHistory(reader, threadId, 4)).rejects.toThrow(
        '读取上限',
      )
    } finally {
      await storage.owner.close()
    }
  })
})

test.each([0, 1])(
  '普通模型 maxSteps 为 %i 时不会派发越限模型步骤',
  async (maxSteps) => {
    await withSqliteFile(async (path) => {
      const model = modelFixture()
      const { boot, values } = await openLoop(path, model)
      try {
        const target = await start(boot, { maxSteps })
        expect(await waitForTurn(boot, target, 'failed')).toMatchObject({
          error: { code: 'native-loop-step-limit' },
        })
        expect(model.requests).toHaveLength(maxSteps)
        expect(values).toEqual(maxSteps === 0 ? [] : [1])
      } finally {
        await close(boot)
      }
    })
  },
)

test('错误的取消目标保持原运行，真正中断后仍等待在途模型退出', async () => {
  await withSqliteFile(async (path) => {
    const visible = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<ModelPrepareRequest>()
    const finish = Promise.withResolvers<void>()
    const model = modelFixture({
      finished: finish.promise,
      firstTextGate: finish.promise,
      onFirstText: visible.resolve,
      onExecute: (_, prepare) => entered.resolve(prepare),
    })
    const { boot, values, driver, accepted } = await openLoop(path, model)
    try {
      const turn = await start(boot, {})
      const { context } = await accepted
      const original = await entered.promise
      const native = await driver
      const target = {
        hostEpoch: context.hostEpoch,
        principal: context.principal,
        execution: context.execution,
      }
      expect(
        await native.interrupt({
          ...target,
          execution: { ...target.execution, agentInstanceId: 'other-agent' },
        }),
      ).toBe('not-active')
      expect(original.signal.aborted).toBe(false)

      await visible.promise
      requireSuccess(await boot.facade.interruptTurn(who, turn))
      await waitForTurn(boot, turn, 'cancelling')
      expect(original.signal.aborted).toBe(true)
      expect(values).toEqual([])
      finish.resolve()
      await waitForTurn(boot, turn, 'cancelled')
      const history = requireSuccess(
        await boot.facade.readHistory(who, { threadId: turn.threadId }),
      )
      expect(
        history.items
          .map((item) => item.payload)
          .filter((item) => item.type === 'assistant_message'),
      ).toEqual([
        { type: 'assistant_message', text: '第 1 步', status: 'interrupted' },
      ])
      expect(model.requests).toHaveLength(1)
      expect(await native.interrupt(target)).toBe('not-active')
    } finally {
      finish.resolve()
      await close(boot)
    }
  })
})

const origin = 'http://127.0.0.1:8080'

/** 真实 Bun 客户端按收到的次序保留帧，便于验证响应与通知的顺序。 */
async function connectWire(url: URL, credential: string) {
  // DOM 类型没有 Bun 原生客户端的握手字头重载。
  const BunWebSocket = WebSocket as unknown as new (
    url: URL,
    options: Bun.WebSocketOptions,
  ) => WebSocket
  const socket = new BunWebSocket(url, {
    headers: { origin, authorization: credential },
  })
  socket.binaryType = 'arraybuffer'
  const decode = createWebSocketMessageDecoder(1024 * 1024)
  const sizes: number[] = []
  let cutNextBinary = false
  const frames: JsonRpcMessage[] = []
  socket.addEventListener('message', ({ data }) => {
    sizes.push(
      typeof data === 'string'
        ? new TextEncoder().encode(data).length
        : data.byteLength,
    )
    if (socket.readyState !== WebSocket.OPEN) return
    if (cutNextBinary && typeof data !== 'string') {
      socket.close()
      return
    }
    const text = decode(data)
    if (text === null) return
    const parsed = parseJsonRpcMessage(text)
    if (!parsed.success) throw new Error('收到无效 JSON-RPC')
    frames.push(parsed.data)
  })
  const closed = new Promise<void>((resolve) =>
    socket.addEventListener('close', () => resolve(), { once: true }),
  )
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 0
  function send(message: object) {
    socket.send(JSON.stringify({ jsonrpc: JSON_RPC_VERSION, ...message }))
  }
  async function waitFor<T>(read: () => T | undefined) {
    const deadline = AbortSignal.timeout(3_000)
    while (true) {
      const value = read()
      if (value !== undefined) return value
      deadline.throwIfAborted()
      await Bun.sleep(5)
    }
  }
  function call(method: string, params?: object) {
    const id = ++nextId
    send({ id, method, params })
    return waitFor(() => frames.find((frame) => frame.id === id))
  }
  async function result<M extends HarnessRequestMethod>(
    method: M,
    params: HarnessRequestParams<M>,
  ): Promise<HarnessRequestResult<M>> {
    const frame = await call(method, params)
    if (frame.error) throw new Error(JSON.stringify(frame.error))
    return HarnessSuccessResponseSchemas[method].parse(frame)
      .result as HarnessRequestResult<M>
  }
  async function initialize() {
    const initialized = await result('initialize', {
      protocolVersion: HARNESS_PROTOCOL_VERSION,
      clientInfo: { name: 'sqlite-wire-test', version: '1' },
    })
    send({ method: 'initialized' })
    return initialized
  }
  return {
    frames,
    sizes,
    cutNextFragment: () => {
      cutNextBinary = true
    },
    call,
    result,
    initialize,
    waitFor,
    close: () => {
      socket.close()
      return closed
    },
    closed,
  }
}

/** 持有普通 RPC 和 Core 调用名额，直到测试明确放行历史查询。 */
function historyGate() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  return {
    entered: entered.promise,
    release: release.resolve,
    async hold() {
      if (++calls === 4) entered.resolve()
      await release.promise
    },
  }
}

test('三个并发订阅追平后不轮询，普通请求满载时仍及时提交取消', async () => {
  await withSqliteFile(async (path) => {
    const histories = historyGate()
    const running = Promise.withResolvers<ModelPrepareRequest>()
    const finish = Promise.withResolvers<void>()
    const model = modelFixture({
      onExecute: (_, request) => running.resolve(request),
      beforeStep: () => finish.promise,
      finished: finish.promise,
    })
    const fixture = loopFixture(path, model, true, histories.hold)
    let reads = 0
    const transport = createHarnessWebSocket({
      port: 0,
      hostEpoch: host,
      serverInfo: { name: 'cancel-load-test', version: '1' },
      allowedOrigins: [origin],
      authenticate: () => fixture.own,
      maxConnections: 3,
      maxPendingRequests: 4,
      maxMessageBytes: 8192,
      maxBufferedBytes: 8192,
      maxSubscriptionsPerConnection: 1,
    })
    const lifecycle = await createHostLifecycle({
      bootstrap: {
        ...fixture.options,
        storage: {
          ...fixture.options.storage,
          limits: { ...fixture.options.storage.limits, maxPageSize: 2 },
          async resolveAccess(input, options) {
            if (input.access === 'read') reads++
            return fixture.options.storage.resolveAccess(input, options)
          },
        },
      },
      controlPlane: transport,
      startupRollbackTimeoutMs: 5000,
    })
    try {
      await lifecycle.start()
      const url = transport.url()
      if (!url) throw new Error('WebSocket 未启动')
      const owner = await connectWire(url, 'Bearer owner')
      await owner.initialize()
      const {
        thread: { threadId },
      } = await owner.result('thread/create', {})
      const panels = [
        owner,
        ...(await Promise.all([
          connectWire(url, 'Bearer owner'),
          connectWire(url, 'Bearer owner'),
        ])),
      ]
      await Promise.all(panels.slice(1).map((panel) => panel.initialize()))
      await Promise.all(
        panels.map((panel) =>
          panel.result('thread/subscribe', { threadId, afterSeq: 0 }),
        ),
      )
      const { turnId } = await owner.result('turn/start', {
        threadId,
        clientRequestId: 'cancel-under-reads',
        input: [{ type: 'text', text: '取消这轮' }],
      })
      const target = { threadId, turnId }
      const original = await running.promise
      const atType = (panel: typeof owner, type: string) =>
        panel.frames.find(
          (frame) =>
            frame.method === 'thread/event' &&
            ThreadEventNotificationSchema.parse(frame).params.event.type ===
              type,
        )
      await Promise.all(
        panels.map((panel) =>
          panel.waitFor(() => atType(panel, 'turn/started')),
        ),
      )
      await Bun.sleep(30)
      const idleReads = reads
      await Bun.sleep(160)
      expect(reads).toBe(idleReads)
      const busy = Array.from({ length: 4 }, () =>
        owner.result('history/read', { threadId }),
      )
      // 在失败清理路径也会观察所有已发请求。
      const drained = Promise.allSettled(busy)
      await histories.entered
      expect(
        (await owner.call('history/read', { threadId })).error,
      ).toMatchObject({
        data: { code: 'HOST_UNAVAILABLE', retryable: true },
      })
      const at = performance.now()
      const cancelled = await owner.result('turn/interrupt', target)
      expect(performance.now() - at).toBeLessThan(1000)
      expect(cancelled.status).toBe('cancelling')
      expect(original.signal.aborted).toBe(true)
      await Promise.all(
        panels.map((panel) =>
          panel.waitFor(() => atType(panel, 'turn/status_changed')),
        ),
      )
      histories.release()
      expect(
        (await drained).every((result) => result.status === 'fulfilled'),
      ).toBe(true)
      finish.resolve()
      await Promise.all(
        panels.map((panel) =>
          panel.waitFor(() => atType(panel, 'turn/settled')),
        ),
      )
      const final = await owner.result('turn/read', target)
      expect(final.turn.status).toBe('cancelled')
      const beforeReplay = reads
      const replay = await owner.result('thread/subscribe', {
        threadId,
        afterSeq: 0,
      })
      const received = () =>
        owner.frames
          .flatMap((frame) =>
            frame.method === 'thread/event'
              ? [ThreadEventNotificationSchema.parse(frame).params]
              : [],
          )
          .filter(
            (delivery) => delivery.subscriptionId === replay.subscriptionId,
          )
      const deliveries = await owner.waitFor(() => {
        const events = received()
        return events.at(-1)?.event.seq === final.throughSeq
          ? events
          : undefined
      })
      expect(deliveries.map((delivery) => delivery.afterSeq)).toEqual(
        Array.from({ length: final.throughSeq }, (_, i) => i),
      )
      expect(reads - beforeReplay).toBeLessThanOrEqual(
        Math.ceil(final.throughSeq / 2) + 1,
      )
    } finally {
      histories.release()
      finish.resolve()
      expect(
        await lifecycle.shutdown({
          signal: AbortSignal.timeout(5000),
          deadlineAt: Date.now() + 5000,
        }),
      ).toMatchObject({ status: 'stopped' })
    }
  })
}, 12_000)

test('WebSocket + SQLite 完成鉴权、审批、断线继续执行和有序补订阅', async () => {
  await withSqliteFile(async (path) => {
    const histories = historyGate()
    const firstText = Promise.withResolvers<void>()
    const longAnswer = '中文😀\n"'.repeat(450)
    const secondStep = Promise.withResolvers<void>()
    const model = modelFixture({
      firstTextGate: firstText.promise,
      lastText: longAnswer,
      beforeStep: (step) => (step === 2 ? secondStep.promise : undefined),
    })
    const fixture = loopFixture(path, model, true, histories.hold)
    const transport = createHarnessWebSocket({
      port: 0,
      hostEpoch: host,
      serverInfo: { name: 'test', version: '1' },
      allowedOrigins: [origin],
      authenticate(request) {
        switch (request.headers.get('authorization')) {
          case 'Bearer owner':
            return fixture.own
          case 'Bearer guest':
            return fixture.guest
          default:
            return null
        }
      },
      maxConnections: 2,
      maxPendingRequests: 4,
      maxMessageBytes: 1024,
      maxBufferedBytes: 64 * 1024,
      maxSubscriptionsPerConnection: 1,
    })
    const lifecycle = await createHostLifecycle({
      bootstrap: fixture.options,
      controlPlane: transport,
      startupRollbackTimeoutMs: 5_000,
    })
    let reader: Database | undefined
    try {
      await lifecycle.start()
      const url = transport.url()
      if (!url) throw new Error('未取得已启动的 WebSocket 地址')
      const http = new URL(url)
      http.protocol = 'http:'
      async function rejected(requestOrigin: string, authorization?: string) {
        const headers = new Headers({
          origin: requestOrigin,
          upgrade: 'websocket',
          connection: 'Upgrade',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-version': '13',
        })
        if (authorization) headers.set('authorization', authorization)
        return (await fetch(http, { headers })).status
      }
      expect(await rejected(origin)).toBe(401)
      expect(await rejected('http://127.0.0.1:9999', 'Bearer owner')).toBe(403)

      const owner = await connectWire(url, 'Bearer owner')
      const first = await owner.initialize()
      const driver = await fixture.driver
      expect(first.capabilities.drivers).toEqual([
        { kind: driver.kind, capabilities: driver.capabilities },
      ])
      expect(first.capabilities.drivers[0]?.capabilities.approvalBridge).toBe(
        false,
      )
      expect(first.session).toMatchObject(fixture.own)
      expect(await owner.result('health/ping', undefined)).toEqual({
        status: 'ok',
        hostEpoch: host,
      })
      expect(await owner.result('capabilities/read', undefined)).toEqual(
        first.capabilities,
      )
      const { thread } = await owner.result('thread/create', {})
      const { threadId } = thread
      const snapshot = await owner.result('thread/read', { threadId })
      expect(snapshot.thread).toEqual(thread)
      // 该方法通过协议校验。当前装配提供历史回补，未接执行恢复服务。
      expect(
        (await owner.call('thread/resume', { threadId })).error,
      ).toMatchObject({
        data: { code: 'CAPABILITY_UNSUPPORTED' },
      })

      const guest = await connectWire(url, 'Bearer guest')
      expect((await guest.initialize()).session).toMatchObject(fixture.guest)
      expect(await rejected(origin, 'Bearer owner')).toBe(429)
      expect((await guest.result('thread/list', {})).items).toEqual([])
      for (const method of ['thread/read', 'events/read', 'thread/subscribe']) {
        const params =
          method === 'thread/read' ? { threadId } : { threadId, afterSeq: 0 }
        expect((await guest.call(method, params)).error).toMatchObject({
          code: -32000,
          data: { code: 'STALE_RESOURCE' },
        })
      }

      // 先验证回补，再替换成从快照水位继续的订阅。
      const backfill = await owner.result('thread/subscribe', {
        threadId,
        afterSeq: 0,
      })
      await owner.waitFor(() =>
        owner.frames.find((frame) => frame.method === 'thread/event'),
      )
      const initialNotification = owner.frames.findIndex(
        (frame) => frame.method === 'thread/event',
      )
      expect(owner.frames[initialNotification - 1]).toMatchObject({
        result: backfill,
      })
      const unusedThread = await owner.result('thread/create', {})
      expect(
        (
          await owner.call('thread/subscribe', {
            threadId: unusedThread.thread.threadId,
            afterSeq: 0,
          })
        ).error,
      ).toMatchObject({ data: { code: 'HOST_UNAVAILABLE' } })
      const live = await owner.result('thread/subscribe', {
        threadId,
        afterSeq: snapshot.throughSeq,
      })
      expect(live.subscriptionId).not.toBe(backfill.subscriptionId)
      expect(
        (
          await owner.call('thread/subscribe', {
            threadId,
            afterSeq: snapshot.throughSeq + 1,
          })
        ).error,
      ).toMatchObject({ data: { code: 'STALE_RESOURCE' } })
      expect(
        (
          await owner.result('thread/unsubscribe', {
            threadId,
            subscriptionId: backfill.subscriptionId,
          })
        ).status,
      ).toBe('not_found')
      const params = {
        threadId,
        clientRequestId: 'websocket-turn',
        input: [{ type: 'text' as const, text: '执行两次计数' }],
        budget: { maxSteps: 3, maxModelAttempts: 3, maxToolCalls: 2 },
      }
      const accepted = await owner.result('turn/start', params)
      const turnId = accepted.turnId
      // 模型尚未发出 settled，退出 Promise 也被门闩挡住。用独立连接核对首段已提交。
      reader = new Database(path, { readonly: true })
      const firstDelta = await owner.waitFor(() =>
        owner.frames
          .flatMap((frame) =>
            frame.method === 'thread/event'
              ? [ThreadEventNotificationSchema.parse(frame).params.event]
              : [],
          )
          .find((event) => event.type === 'item/text_delta'),
      )
      expect(firstDelta).toMatchObject({
        type: 'item/text_delta',
        payload: { delta: '第 1 步', textOffset: 0 },
      })
      const durable = reader
        .query<{ event_json: string }, [string, number]>(
          'SELECT event_json FROM harness_events WHERE thread_id=? AND seq=?',
        )
        .get(threadId, firstDelta.seq)
      expect(JSON.parse(durable?.event_json ?? 'null')).toEqual(firstDelta)
      expect(
        reader
          .query(
            'SELECT count(*) AS n FROM harness_model_attempts WHERE settlement_json IS NULL',
          )
          .get(),
      ).toEqual({ n: 1 })
      firstText.resolve()
      const pending = await owner.waitFor(() => {
        for (const frame of owner.frames) {
          if (frame.method !== 'thread/event') continue
          const { event, subscriptionId } =
            ThreadEventNotificationSchema.parse(frame).params
          if (
            event.type === 'approval/requested' &&
            subscriptionId === live.subscriptionId
          )
            return event.payload.approval
        }
      })
      const answer = {
        threadId,
        turnId,
        approvalId: pending.approvalId,
        invocationId: pending.invocationId,
        decision: 'approve_once' as const,
      }
      expect(fixture.values).toEqual([])
      expect(
        (await guest.call('approval/respond', answer)).error,
      ).toMatchObject({ data: { code: 'PERMISSION_DENIED' } })
      const pendingHistory = Promise.allSettled(
        Array.from({ length: 4 }, () =>
          owner.result('history/read', { threadId }),
        ),
      )
      await histories.entered
      const approval = await owner.result('approval/respond', answer)
      histories.release()
      expect(
        (await pendingHistory).every((result) => result.status === 'fulfilled'),
      ).toBe(true)
      expect(approval).toMatchObject({
        status: 'recorded',
        approvalId: pending.approvalId,
      })
      expect(await owner.result('approval/respond', answer)).toEqual(approval)
      expect(
        (
          await owner.call('approval/respond', {
            ...answer,
            decision: 'reject',
          })
        ).error,
      ).toMatchObject({ data: { code: 'REQUEST_ID_CONFLICT' } })

      await owner.waitFor(() =>
        model.requests.length === 2 ? true : undefined,
      )
      const delivered = owner.frames
        .filter((frame) => frame.method === 'thread/event')
        .map((frame) => ThreadEventNotificationSchema.parse(frame).params)
        .filter((event) => event.subscriptionId === live.subscriptionId)
      const resumeFrom = delivered.at(-1)?.event.seq ?? snapshot.throughSeq
      expect(delivered.some(({ event }) => event.type === 'item/created')).toBe(
        true,
      )
      expect(delivered.at(-1)?.event.type).not.toBe('turn/settled')

      await Promise.all([owner.close(), guest.close()])
      const statusQuery = reader.query<{ status: string }, [string, string]>(
        'SELECT status FROM harness_turns WHERE thread_id = ? AND turn_id = ?',
      )
      expect(statusQuery.get(threadId, turnId)?.status).toBe('running')
      secondStep.resolve()
      await owner.waitFor(() =>
        statusQuery.get(threadId, turnId)?.status === 'completed'
          ? true
          : undefined,
      )

      const reconnect = await connectWire(url, 'Bearer owner')
      expect((await reconnect.initialize()).session.connectionId).not.toBe(
        first.session.connectionId,
      )
      expect(await reconnect.result('turn/start', params)).toEqual(accepted)
      const resumed = await reconnect.result('thread/subscribe', {
        threadId,
        afterSeq: resumeFrom,
      })
      const replayed = await reconnect.waitFor(() => {
        const events = reconnect.frames
          .filter((frame) => frame.method === 'thread/event')
          .map((frame) => ThreadEventNotificationSchema.parse(frame).params)
        return events.at(-1)?.event.type === 'turn/settled' ? events : undefined
      })
      let afterSeq = resumeFrom
      for (const delivery of replayed) {
        expect(delivery.subscriptionId).toBe(resumed.subscriptionId)
        expect(delivery.afterSeq).toBe(afterSeq)
        expect(delivery.event.seq).toBe(afterSeq + 1)
        afterSeq = delivery.event.seq
      }
      expect(replayed.at(-1)?.event).toMatchObject({
        type: 'turn/settled',
        payload: { turn: { status: 'completed' } },
      })
      expect(
        reconnect.frames.findIndex((frame) => frame.method === 'thread/event'),
      ).toBeGreaterThan(
        reconnect.frames.findIndex(
          (frame) => frame.result && 'subscriptionId' in Object(frame.result),
        ),
      )
      expect(
        (await reconnect.result('turn/read', { threadId, turnId })).turn.status,
      ).toBe('completed')
      const history = await reconnect.result('history/read', { threadId })
      expect(
        history.items.filter(
          ({ payload }) => payload.type === 'assistant_message',
        ),
      ).toHaveLength(3)
      expect(
        history.items.filter(({ payload }) => payload.type === 'tool_call'),
      ).toHaveLength(2)
      expect(fixture.values).toEqual([1, 2])
      expect(model.requests).toHaveLength(3)

      expect(history.items.at(-1)?.payload).toMatchObject({
        type: 'assistant_message',
        text: longAnswer,
        status: 'completed',
      })
      const completed = replayed
        .map((row) => row.event)
        .find(
          (event) =>
            event.type === 'item/completed' &&
            event.payload.item.payload.type === 'assistant_message' &&
            event.payload.item.payload.text === longAnswer,
        )
      if (!completed || !('itemId' in completed))
        throw new Error('缺少长正文完成事件')
      const deltas = replayed
        .map((row) => row.event)
        .filter((row) => row.type === 'item/text_delta')
        .filter((row) => row.itemId === completed.itemId)
      expect(deltas.map((row) => row.payload.delta).join('')).toBe(longAnswer)
      expect(deltas.length).toBeGreaterThan(1)
      expect(Math.max(...owner.sizes, ...reconnect.sizes)).toBeLessThanOrEqual(
        1024,
      )
      // 恰在一条超长持久事件的首个分片断开，该事件尚未应用，游标仍在前一条。
      const partial = await connectWire(url, 'Bearer owner')
      await partial.initialize()
      partial.cutNextFragment()
      await partial.result('thread/subscribe', {
        threadId,
        afterSeq: completed.seq - 1,
      })
      await partial.closed
      expect(
        partial.frames.some((frame) => frame.method === 'thread/event'),
      ).toBe(false)
      const exact = await reconnect.result('thread/subscribe', {
        threadId,
        afterSeq: completed.seq - 1,
      })
      const recovered = await reconnect.waitFor(() =>
        reconnect.frames
          .flatMap((frame) =>
            frame.method === 'thread/event'
              ? [ThreadEventNotificationSchema.parse(frame).params]
              : [],
          )
          .find((row) => row.subscriptionId === exact.subscriptionId),
      )
      expect(recovered.event).toEqual(completed)
      const page = await reconnect.result('events/read', {
        threadId,
        afterSeq: resumeFrom,
        limit: 2,
      })
      expect(page.throughSeq).toBe(afterSeq)
      expect(page.events).toEqual(
        replayed.slice(0, 2).map(({ event }) => event),
      )
      expect(page.nextAfterSeq).toBe(replayed[1]?.event.seq ?? null)
      expect(
        (
          await reconnect.result('thread/unsubscribe', {
            threadId,
            subscriptionId: exact.subscriptionId,
          })
        ).status,
      ).toBe('unsubscribed')
      await reconnect.result('thread/subscribe', { threadId, afterSeq })
      expect(
        await lifecycle.shutdown({
          signal: AbortSignal.timeout(5000),
          deadlineAt: Date.now() + 5000,
        }),
      ).toMatchObject({ status: 'stopped' })
      await reconnect.closed
      expect(transport.url()).toBeNull()
    } finally {
      histories.release()
      firstText.resolve()
      secondStep.resolve()
      reader?.close()
      expect(
        await lifecycle.shutdown({
          signal: AbortSignal.timeout(5000),
          deadlineAt: Date.now() + 5000,
        }),
      ).toMatchObject({ status: 'stopped' })
    }
  })
}, 12_000)
