import { describe, expect, expectTypeOf, test } from 'bun:test'
import { z } from 'zod'
import type {
  HarnessClientNotification,
  HarnessClientNotificationMethod,
  HarnessNotification,
  HarnessNotificationMethod,
  HarnessRequest,
  HarnessRequestMethod,
  HarnessResponse,
  HarnessServerNotification,
  HarnessServerNotificationMethod,
} from '../../src/app/methods'
import {
  createHarnessResponseSchema,
  HarnessClientNotificationSchema,
  HarnessClientNotificationSchemas,
  HarnessNotificationMethodSchema,
  HarnessNotificationSchema,
  HarnessNotificationSchemas,
  HarnessRequestMethodSchema,
  HarnessRequestSchema,
  HarnessRequestSchemas,
  HarnessServerNotificationSchema,
  HarnessServerNotificationSchemas,
  HarnessSuccessResponseSchemas,
  parseHarnessRequest,
} from '../../src/app/schema'
import { JSON_RPC_ERROR_CODES } from '../../src/rpc/errors'
import {
  JsonRpcErrorResponseSchema,
  JsonRpcSuccessResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import agentFixture from './fixtures/agent.json'
import { agentExecution } from './fixtures/agent-execution'
import approvalFixture from './fixtures/approval.json'
import { browserTurnFixture } from './fixtures/browser-turn'
import capabilitiesFixture from './fixtures/capabilities.json'
import { chat } from './fixtures/chat-turn'
import diagnosticsFixture from './fixtures/diagnostics.json'
import diagnosticsExportFixture from './fixtures/diagnostics-export.json'
import eventFixture from './fixtures/event-stream.json'
import { expertTaskFixture as task } from './fixtures/expert-task'
import { expertTurnFixture as expert } from './fixtures/expert-turn'
import healthFixture from './fixtures/health.json'
import historyFixture from './fixtures/history.json'
import initializeFixture from './fixtures/initialize.json'
import { inspectionFixtures } from './fixtures/inspection'
import { jobFixtures } from './fixtures/jobs'
import { mcp } from './fixtures/mcp'
import modelFixture from './fixtures/model.json'
import { pluginFixtures } from './fixtures/plugin-settings'
import pluginsFixture from './fixtures/plugins.json'
import { presetFixture } from './fixtures/preset'
import rolloutFixture from './fixtures/rollout.json'
import fixtures from './fixtures/schema.json'
import { skill } from './fixtures/skill'
import threadFixture from './fixtures/thread.json'
import turnFixture from './fixtures/turn.json'
import { workflowFixtures } from './fixtures/workflow'
import { workspaceReadFixture } from './fixtures/workspace-read'

/** 复用既有 wire 样例，所有请求与结果必须能通过统一入口。 */
const messages = {
  ...inspectionFixtures,
  ...workflowFixtures,
  ...jobFixtures,
  initialize: initializeFixture,
  'health/ping': healthFixture,
  'capabilities/read': capabilitiesFixture,
  'agent/list': agentFixture,
  'agent/expert/skills/read': agentFixture.skills,
  'agent/list/watch': agentFixture.watch,
  'agent/discovery/refresh': agentFixture.refresh,
  'agent/discovery/watch': agentFixture.discovery,
  'agent/expert/candidates/read': agentFixture.candidates,
  'agent/expert/register': agentFixture.register,
  'agent/expert/registration/read': agentFixture.registration,
  'agent/expert/registration/list': agentFixture.registrations,
  'agent/expert/unregister': agentFixture.unregister,
  'agent/expert/unregistration/read': agentFixture.unregistration,
  'agent/expert/config/candidates/read': agentFixture.configCandidates,
  'agent/expert/config/change': agentFixture.configChange,
  'agent/expert/config/change/read': agentFixture.configChangeRead,
  'agent/expert/settings/read': agentFixture.settings,
  'agent/expert/enabled/set': agentFixture.enablement,
  'agent/execution/read': agentExecution,
  'mcp/list': mcp.list,
  'mcp/discover': mcp.discover,
  'skill/list': skill.list,
  'skill/read': skill.read,
  'service/catalog/watch': skill.watch,
  'preset/list': presetFixture,
  'model/list': modelFixture,
  ...pluginFixtures,
  'plugins/snapshot': pluginsFixture,
  'rollout/export': rolloutFixture,
  'diagnostics/export': diagnosticsExportFixture,
  'diagnostics/read': diagnosticsFixture,
  'thread/create': threadFixture.create,
  'thread/read': threadFixture.read,
  'thread/list': threadFixture.list,
  'thread/list/watch': threadFixture.watch,
  'thread/resume': threadFixture.resume,
  'turn/start': turnFixture.start,
  'expert/task/read': task.read,
  'expert/task/refresh': task.refresh,
  'expert/task/cancel': task.cancel,
  'expert/task/cancel/approval/respond': task.cancelApproval,
  'chat/turn/thread/create': chat.create,
  'chat/turn/start': chat.start,
  'chat/turn/admission': chat.admission,
  'expert/turn/capability': expert.Capability,
  'expert/turn/thread/create': expert.ThreadCreate,
  'expert/turn/start': expert.Start,
  'expert/turn/admission': expert.Admission,
  'expert/turn/read': expert.Read,
  'expert/turn/watch': expert.Watch,
  'expert/turn/unwatch': expert.Unwatch,
  'expert/turn/approval/respond': expert.Approval,
  'expert/turn/interrupt': expert.Interrupt,
  'browser/turn/thread/create': browserTurnFixture.create,
  'browser/turn/start': browserTurnFixture.start,
  'browser/turn/admission': browserTurnFixture.admission,
  'browser/turn/interrupt': browserTurnFixture.interrupt,
  'browser/turn/approval/read': browserTurnFixture.approval,
  'browser/turn/approval/receipt/read': browserTurnFixture.approvalReceipt,
  'browser/turn/delegation/read': browserTurnFixture.delegation,
  'browser/turn/delegation/watch': browserTurnFixture.delegationWatch,
  'browser/turn/delegation/unwatch': browserTurnFixture.delegationUnwatch,
  'browser/turn/outline/read': browserTurnFixture.outline,
  'browser/turn/result/read': browserTurnFixture.result,
  'workspace/read/grant/current': workspaceReadFixture.grant,
  'workspace/read/grant/watch': workspaceReadFixture.watch,
  'workspace/read/grant/unwatch': workspaceReadFixture.unwatch,
  'workspace/read/thread/create': workspaceReadFixture.create,
  'workspace/read/start': workspaceReadFixture.start,
  'workspace/read/admission': workspaceReadFixture.admission,
  'workspace/read/result': workspaceReadFixture.result,
  'thread/turn/read': turnFixture.threadTurn,
  'thread/turn/locate': turnFixture.locateTurn,
  'turn/read': turnFixture.read,
  'turn/interrupt': turnFixture.interrupt,
  'approval/respond': approvalFixture,
  'events/read': eventFixture.read,
  'thread/subscribe': eventFixture.subscribe,
  'thread/unsubscribe': eventFixture.unsubscribe,
  'history/read': historyFixture,
  'history/watch': historyFixture.watch,
} satisfies Record<
  HarnessRequestMethod,
  { request: unknown; response: unknown }
>

test('固定 Browser Turn 只收原授予和文本，拒绝身份、路由与预算覆盖', () => {
  const start = browserTurnFixture.start.request
  for (const override of [
    { grantId: 'selected-tab' },
    { tabId: 1 },
    { profileId: 'foreign' },
    { budget: {} },
    { model: 'other' },
    { input: [{ type: 'image' }] },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...start,
        params: { ...start.params, ...override },
      }).success,
    ).toBe(false)
  }
  expect(
    HarnessRequestSchema.safeParse({
      ...browserTurnFixture.create.request,
      params: {},
    }).success,
  ).toBe(false)
})

test('Browser 接纳核对只收原请求与指纹，只返回原回执或空值', () => {
  const { request, response } = browserTurnFixture.admission
  for (const override of [
    { browserGrantFingerprint: 'a'.repeat(63) },
    { browserGrantFingerprint: 'F'.repeat(64) },
    { browserGrantFingerprint: undefined },
    { clientRequestId: '' },
    { input: [] },
    { grantId: browserTurnFixture.start.request.params.grantId },
    { turnId: 'other' },
    { profileId: 'other' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...override },
      }).success,
    ).toBe(false)
  }
  const schema = HarnessSuccessResponseSchemas['browser/turn/admission']
  expect(
    schema.parse({ ...response, result: { receipt: null } }).result,
  ).toEqual({ receipt: null })
  for (const result of [{}, { receipt: {} }, { receipt: null, grantId: 'x' }])
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
})

test('Browser 取消只接受原根接纳三元组，确认沿用 Core 中断结果', () => {
  const { request, response } = browserTurnFixture.interrupt
  for (const override of [
    { threadId: '' },
    { turnId: undefined },
    { acceptedSeq: undefined },
    { acceptedSeq: 0 },
    { acceptedSeq: 1.5 },
    { profileId: 'foreign' },
    { grantId: browserTurnFixture.start.request.params.grantId },
    { approvalId: 'approval' },
    { decision: 'deny' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...override },
      }).success,
    ).toBe(false)
  }
  const schema = HarnessSuccessResponseSchemas['browser/turn/interrupt']
  expect(schema).toBe(HarnessSuccessResponseSchemas['turn/interrupt'])
  for (const status of ['running', 'waiting_approval', 'created']) {
    expect(
      schema.safeParse({
        ...response,
        result: { ...response.result, status },
      }).success,
    ).toBe(false)
  }
})

test('Browser 审批读取只绑定原 Turn 与同一快照', () => {
  const { request, response } = browserTurnFixture.approval
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, approvalId: 'other' },
    }).success,
  ).toBe(false)
  const { threadId, turnId } = response.result.snapshot.turn
  const schema = HarnessSuccessResponseSchemas['browser/turn/approval/read']
  const pending = {
    ...approvalFixture.pending,
    threadId,
    turnId,
    toolName: 'delegate_agent',
  }
  expect(
    schema.safeParse({
      ...response,
      result: { ...response.result, pendingApproval: pending },
    }).success,
  ).toBe(true)
  expect(
    schema.safeParse({
      ...response,
      result: {
        ...response.result,
        pendingApproval: { ...pending, turnId: 'other' },
      },
    }).success,
  ).toBe(false)
})

test('Browser 审批回执查询只接受原身份并允许明确的空决定', () => {
  const { request, response } = browserTurnFixture.approvalReceipt
  for (const params of [
    { ...request.params, decision: 'approve_once' },
    { ...request.params, profileId: 'foreign' },
    { ...request.params, invocationId: '' },
  ])
    expect(HarnessRequestSchema.safeParse({ ...request, params }).success).toBe(
      false,
    )
  const schema =
    HarnessSuccessResponseSchemas['browser/turn/approval/receipt/read']
  expect(
    schema.safeParse({ ...response, result: { receipt: null } }).success,
  ).toBe(true)
  expect(
    schema.safeParse({
      ...response,
      result: { receipt: { ...response.result.receipt, decision: 'reject' } },
    }).success,
  ).toBe(true)
  expect(schema.safeParse({ ...response, result: {} }).success).toBe(false)
})

test('可归还的委派观察由 Host 分配实例，退订必须精确指定实例', () => {
  const { request, changed } = browserTurnFixture.delegationWatch
  const release = browserTurnFixture.delegationUnwatch.request
  const { watchId } = release.params
  expect(
    HarnessRequestSchema.parse({
      ...request,
      params: { ...request.params, releasable: true },
    }).params,
  ).toEqual({ ...request.params, releasable: true })
  expect(
    HarnessServerNotificationSchema.parse({
      ...changed,
      params: { ...changed.params, watchId },
    }).params,
  ).toEqual({ ...changed.params, watchId })
  for (const params of [
    request.params,
    { ...request.params, watchId: 'bad' },
    { ...release.params, childThreadId: 'child' },
  ])
    expect(HarnessRequestSchema.safeParse({ ...release, params }).success).toBe(
      false,
    )
  expect(
    HarnessRequestSchema.safeParse({ ...request, params: release.params })
      .success,
  ).toBe(false)
})

test.each([
  browserTurnFixture.delegation,
  browserTurnFixture.delegationWatch,
  browserTurnFixture.delegationUnwatch,
])('Browser 委派只接受原根接纳 %#', ({ request }) => {
  for (const override of [
    { threadId: '' },
    { turnId: '' },
    { acceptedSeq: 0 },
    { acceptedSeq: undefined },
    { childThreadId: 'child' },
    { invocationId: 'call' },
    { grantId: 'grant' },
    { profileId: 'profile' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...override },
      }).success,
    ).toBe(false)
  }
})

test('Browser 委派只读查询拒绝错误水位和泄漏的原始输出', () => {
  const { response } = browserTurnFixture.delegation
  const schema = HarnessSuccessResponseSchemas['browser/turn/delegation/read']
  const { result } = response
  const { delegation, acceptedSeq } = result
  const accepts = (patch: object) =>
    schema.safeParse({
      ...response,
      result: { ...result, ...patch },
    }).success
  expect(accepts({ delegation: null, throughSeq: acceptedSeq })).toBe(true)
  expect(
    accepts({
      delegation: { approval: 'reject', status: 'failed', child: null },
    }),
  ).toBe(true)
  expect(
    accepts({
      delegation: {
        ...delegation,
        child: { ...delegation.child, throughSeq: 999 },
      },
    }),
  ).toBe(true)
  for (const patch of [
    { throughSeq: acceptedSeq },
    { throughSeq: acceptedSeq - 1, delegation: null },
    { delegation: { ...delegation, approval: 'reject' } },
    { delegation: { ...delegation, status: 'prepared' } },
    { delegation: { approval: 'reject', status: 'authorized', child: null } },
    { delegation: { ...delegation, child: null } },
    ...[
      { throughSeq: 1 },
      { throughSeq: 2 },
      { settled: false },
      { status: 'failed' },
      { status: 'running' },
      { axStatus: 'completed' },
      { axStatus: 'prepared' },
      { axStatus: 'authorized' },
      { axStatus: 'dispatched' },
      { output: 'raw' },
      { childTurnId: 'child' },
    ].map((child) => ({
      delegation: { ...delegation, child: { ...delegation.child, ...child } },
    })),
  ])
    expect(accepts(patch)).toBe(false)
})

test('Browser 正文只交付有界的原助手文本和读水位', () => {
  const { request, response } = browserTurnFixture.result
  const { summary } = response.result
  const schema = HarnessSuccessResponseSchemas['browser/turn/result/read']
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, itemId: 'other-item' },
    }).success,
  ).toBe(false)
  expect(
    schema.safeParse({ ...response, result: { summary: null } }).success,
  ).toBe(true)
  for (const fields of [
    { itemSeq: summary.acceptedSeq },
    { throughSeq: summary.itemSeq - 1 },
    { text: ' ' },
    { text: '页'.repeat(22_000) },
    { rawSnapshot: 'private' },
  ])
    expect(
      schema.safeParse({
        ...response,
        result: { summary: { ...summary, ...fields } },
      }).success,
    ).toBe(false)
})

test('固定读取拒绝调用方身份、原生根路径及工具覆盖', () => {
  const start = workspaceReadFixture.start.request
  for (const fields of [
    { root: 'C:/private' },
    { workspaceId: 'C:/private' },
    { principal: { profileId: 'foreign' } },
    { tool: 'other-tool' },
    { path: '' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...start,
        params: { ...start.params, ...fields },
      }).success,
    ).toBe(false)
  }
  expect(
    HarnessRequestSchema.safeParse({
      ...workspaceReadFixture.create.request,
      params: {},
    }).success,
  ).toBe(false)
})

test('当前授予查询由 Host 定位，只返回原 UUID 或明确的 null', () => {
  const { request, response } = workspaceReadFixture.grant
  for (const params of [{}, { profileId: 'foreign' }, response.result])
    expect(HarnessRequestSchema.safeParse({ ...request, params }).success).toBe(
      false,
    )
  const schema = HarnessSuccessResponseSchemas['workspace/read/grant/current']
  expect(
    schema.parse({ ...response, result: { workspaceId: null } }).result,
  ).toEqual({ workspaceId: null })
  for (const result of [
    {},
    { workspaceId: 'C:/private' },
    { ...response.result, root: 'C:/private' },
    { ...response.result, hostEpoch: 'another-epoch' },
  ])
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
})

test('只读核对要求完整原参数，结果仅含原凭据或 null', () => {
  const { request, response } = workspaceReadFixture.admission
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: {
        threadId: request.params.threadId,
        clientRequestId: request.params.clientRequestId,
      },
    }).success,
  ).toBe(false)
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, profileId: 'foreign' },
    }).success,
  ).toBe(false)
  const schema = HarnessSuccessResponseSchemas['workspace/read/admission']
  expect(
    schema.parse({ ...response, result: { receipt: null } }).result,
  ).toEqual({
    receipt: null,
  })
  for (const result of [{}, { ...response.result, path: 'private.txt' }])
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
})

test('结果查询只收原 Turn，预览核对 UTF-8 和截断计数', () => {
  const { request, response } = workspaceReadFixture.result
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, workspaceId: crypto.randomUUID() },
    }).success,
  ).toBe(false)
  const schema = HarnessSuccessResponseSchemas['workspace/read/result']
  for (const result of [
    { ...response.result, omittedBytes: 1 },
    { ...response.result, text: '字'.repeat(3000), bytes: 9000 },
    { ...response.result, path: 'file.txt' },
  ]) {
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
  }
  expect(
    schema.safeParse({
      ...response,
      result: { ...response.result, text: '', bytes: 0 },
    }).success,
  ).toBe(true)
})

/** 泛型 Client 可按等待表中的方法取得准确响应类型。 */
function readResponse<TMethod extends HarnessRequestMethod>(
  method: TMethod,
  value: unknown,
): HarnessResponse<TMethod> {
  return createHarnessResponseSchema(method).parse(value)
}

/** 故意无效的调用只由 tsc 检查，不在运行时执行。 */
function _checkRejectedConsumers() {
  // @ts-expect-error 未知方法不能用于构造响应校验器。
  createHarnessResponseSchema('unknown/method')
  // @ts-expect-error 通知名不属于请求方法。
  createHarnessResponseSchema('thread/event')
  // @ts-expect-error 聚合请求需先按 method 收窄，不能直接断言为历史方法。
  const _specificRequest: HarnessRequest<'history/read'> =
    HarnessRequestSchema.parse(historyFixture.request)
  // @ts-expect-error 历史响应类型不能交给活性探测的等待请求。
  const _wrongResponse: HarnessResponse<'health/ping'> = readResponse(
    'history/read',
    historyFixture.response,
  )
  // @ts-expect-error Host 通知不能作为 Client 通知。
  const _wrongDirection: HarnessClientNotification =
    HarnessServerNotificationSchema.parse(eventFixture.notifications[0])
}

for (const [name, fixture] of Object.entries(messages)) {
  const method = HarnessRequestMethodSchema.parse(name)
  describe(`${method} 统一入口`, () => {
    test('对象和文本请求都得到同一份完整消息', () => {
      expect<unknown>(HarnessRequestSchema.parse(fixture.request)).toEqual(
        fixture.request,
      )
      expect<unknown>(
        parseHarnessRequest(JSON.stringify(fixture.request)),
      ).toEqual({
        success: true,
        data: fixture.request,
      })
    })

    test('按原方法选择成功响应，并复用通用错误响应', () => {
      const schema = createHarnessResponseSchema(method)
      expect<unknown>(schema.parse(fixture.response)).toEqual(fixture.response)
      expect<unknown>(
        schema.parse(approvalFixture.expiredErrorResponse),
      ).toEqual(approvalFixture.expiredErrorResponse)
    })

    test.each([{ params: { unexpected: true } }, { params: [] }])(
      '错误参数由对应方法拒绝 %#',
      ({ params }) => {
        const input = { ...fixture.request, params }
        expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
        const parsed = parseHarnessRequest(JSON.stringify(input))
        expect(parsed.success).toBe(false)
        if (!parsed.success) {
          expect(parsed.id).toBe(fixture.request.id)
          expect(parsed.error.code).toBe(JSON_RPC_ERROR_CODES.INVALID_PARAMS)
        }
      },
    )
  })
}

describe('封闭方法表与 JSON 防护', () => {
  test('注册表冻结且请求/结果恰好覆盖全部已知方法', () => {
    expect(Object.keys(HarnessRequestSchemas).sort()).toEqual(
      Object.keys(messages).sort(),
    )
    expect(Object.keys(HarnessSuccessResponseSchemas).sort()).toEqual(
      Object.keys(messages).sort(),
    )
    for (const registry of [
      HarnessRequestSchemas,
      HarnessSuccessResponseSchemas,
      HarnessClientNotificationSchemas,
      HarnessServerNotificationSchemas,
      HarnessNotificationSchemas,
    ]) {
      expect(Object.isFrozen(registry)).toBe(true)
    }
    expectTypeOf<
      keyof typeof HarnessRequestSchemas
    >().toEqualTypeOf<HarnessRequestMethod>()
    expectTypeOf<
      keyof typeof HarnessSuccessResponseSchemas
    >().toEqualTypeOf<HarnessRequestMethod>()
  })

  test.each(fixtures.unknownMethods)(
    '未知或继承的方法 %s 不会被派发',
    (method) => {
      const input = { jsonrpc: '2.0', id: 0, method }
      expect(HarnessRequestMethodSchema.safeParse(method).success).toBe(false)
      expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
      const parsed = parseHarnessRequest(JSON.stringify(input))
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.id).toBe(0)
        expect(parsed.error.code).toBe(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND)
      }
      expect(() =>
        Reflect.apply(createHarnessResponseSchema, undefined, [method]),
      ).toThrow(z.ZodError)
    },
  )

  test.each([null, 1, {}, [], undefined].map((method) => ({ method })))(
    '方法名不接受非字符串 %#',
    ({ method }) => {
      expect(HarnessRequestMethodSchema.safeParse(method).success).toBe(false)
      expect(HarnessNotificationMethodSchema.safeParse(method).success).toBe(
        false,
      )
    },
  )

  test('合法 JSON 的 null 原型对象仍可作为请求', () => {
    const request = Object.assign(Object.create(null), healthFixture.request)
    expect<unknown>(HarnessRequestSchema.parse(request)).toEqual(
      healthFixture.request,
    )
  })

  test.each(['method', 'params'])(
    '读取 %s 前拒绝 getter，且不执行它',
    (field) => {
      let reads = 0
      const input = { ...historyFixture.request }
      Object.defineProperty(input, field, {
        enumerable: true,
        get() {
          reads += 1
          return field === 'method'
            ? 'history/read'
            : historyFixture.request.params
        },
      })
      expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
      expect(reads).toBe(0)
    },
  )

  test('具体方法的参数错误路径不会被聚合入口吞掉', () => {
    const result = HarnessRequestSchema.safeParse({
      ...eventFixture.read.request,
      params: { threadId: 'thr_1', afterSeq: 5, throughSeq: 4 },
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'params.throughSeq',
        ),
      ).toBe(true)
  })

  test('查询参数中的 Profile 覆盖仍按原 Schema 拒绝', () => {
    const request = {
      ...historyFixture.request,
      params: { ...historyFixture.request.params, profileId: 'other-profile' },
    }
    expect(HarnessRequestSchema.safeParse(request).success).toBe(false)
    expect(parseHarnessRequest(JSON.stringify(request))).toMatchObject({
      success: false,
      id: historyFixture.request.id,
      error: { code: JSON_RPC_ERROR_CODES.INVALID_PARAMS },
    })
  })
})

describe('通知方向与业务载荷', () => {
  const initialized = initializeFixture.initialized
  const event = eventFixture.notifications[0]

  test('合并表的通知各自只属于一个发送方向', () => {
    expect(Object.keys(HarnessNotificationSchemas).sort()).toEqual([
      'agent/discovery/changed',
      'agent/list/changed',
      'browser/turn/delegation/changed',
      'expert/turn/changed',
      'history/changed',
      'initialized',
      'jobs/changed',
      'service/catalog/changed',
      'thread/event',
      'thread/list/changed',
      'workspace/read/grant/changed',
    ])
    expect(Object.keys(HarnessClientNotificationSchemas)).toEqual([
      'initialized',
    ])
    expect(Object.keys(HarnessServerNotificationSchemas)).toEqual([
      'thread/event',
      'jobs/changed',
      'service/catalog/changed',
      'thread/list/changed',
      'history/changed',
      'agent/list/changed',
      'agent/discovery/changed',
      'browser/turn/delegation/changed',
      'expert/turn/changed',
      'workspace/read/grant/changed',
    ])
    expectTypeOf<
      keyof typeof HarnessNotificationSchemas
    >().toEqualTypeOf<HarnessNotificationMethod>()
    expectTypeOf<
      keyof typeof HarnessClientNotificationSchemas
    >().toEqualTypeOf<HarnessClientNotificationMethod>()
    expectTypeOf<
      keyof typeof HarnessServerNotificationSchemas
    >().toEqualTypeOf<HarnessServerNotificationMethod>()
  })

  test('历史变化通知仅由 Host 发送，不含订阅身份、事件或投影', () => {
    const { changed } = historyFixture.watch
    expect(HarnessClientNotificationSchema.safeParse(changed).success).toBe(
      false,
    )
    for (const status of ['changed', 'unavailable'] as const)
      expect(
        HarnessServerNotificationSchema.parse({
          ...changed,
          params: { status },
        }).params,
      ).toEqual({ status })
    for (const params of [
      {},
      { status: 'ended' },
      ...['profileId', 'threadId', 'throughSeq', 'event', 'items', 'text'].map(
        (key) => ({ ...changed.params, [key]: 1 }),
      ),
    ])
      expect(
        HarnessServerNotificationSchema.safeParse({ ...changed, params })
          .success,
      ).toBe(false)
  })

  test('目录通知只由 Host 发送，且只报告本批发布成功或失败', () => {
    const { changed, response } = agentFixture.watch
    expect(HarnessClientNotificationSchema.safeParse(changed).success).toBe(
      false,
    )
    expect(
      HarnessServerNotificationSchema.safeParse({ ...changed, id: 5 }).success,
    ).toBe(false)
    for (const params of [
      changed.params,
      { status: 'failed', catalogRevision: 0 },
    ])
      expect<unknown>(
        HarnessServerNotificationSchema.parse({ ...changed, params }).params,
      ).toEqual(params)
    for (const params of [
      response.result,
      { status: 'inactive', catalogRevision: 0 },
      { ...changed.params, experts: [] },
      { ...changed.params, subjectId: 'other' },
      { status: 'failed', catalogRevision: 0, error: 'secret' },
    ])
      expect(
        HarnessServerNotificationSchema.safeParse({ ...changed, params })
          .success,
      ).toBe(false)
  })

  test('委派提示只传监听状态，不允许业务结果、目标或请求 ID', () => {
    const { changed, response } = browserTurnFixture.delegationWatch
    const schema =
      HarnessSuccessResponseSchemas['browser/turn/delegation/watch']
    expect(HarnessClientNotificationSchema.safeParse(changed).success).toBe(
      false,
    )
    expect(
      HarnessServerNotificationSchema.safeParse({ ...changed, id: 1 }).success,
    ).toBe(false)
    for (const params of [changed.params, response.result]) {
      expect(
        HarnessServerNotificationSchema.parse({ ...changed, params }).params,
      ).toEqual(params)
      expect(schema.parse({ ...response, result: params }).result).toEqual(
        params,
      )
    }
    for (const params of [
      {},
      { status: 'completed' },
      { ...changed.params, childThreadId: 'child' },
      { ...changed.params, axStatus: 'succeeded' },
      { ...changed.params, payload: 'secret' },
    ]) {
      expect(
        HarnessServerNotificationSchema.safeParse({ ...changed, params })
          .success,
      ).toBe(false)
      expect(schema.safeParse({ ...response, result: params }).success).toBe(
        false,
      )
    }
  })

  test('授予变更不携带授予数据、参数或请求 ID', () => {
    const { changed } = workspaceReadFixture.watch
    expect(HarnessServerNotificationSchema.parse(changed)).toEqual(changed)
    expect(HarnessClientNotificationSchema.safeParse(changed).success).toBe(
      false,
    )
    for (const extra of [
      { params: {} },
      { workspaceId: crypto.randomUUID() },
      { id: 1 },
    ])
      expect(
        HarnessServerNotificationSchema.safeParse({ ...changed, ...extra })
          .success,
      ).toBe(false)
  })

  test('两个方向的合法通知可组合并 JSON 往返', () => {
    expect<unknown>(HarnessClientNotificationSchema.parse(initialized)).toEqual(
      initialized,
    )
    expect<unknown>(HarnessServerNotificationSchema.parse(event)).toEqual(event)
    for (const input of [initialized, event]) {
      const notification = HarnessNotificationSchema.parse(input)
      expect<unknown>(notification).toEqual(input)
      expect<unknown>(
        parseJsonRpcMessage(JSON.stringify(notification)),
      ).toEqual({
        success: true,
        data: input,
      })
    }
  })

  test('对端方向的通知被拒绝，并标明 method 位置', () => {
    for (const result of [
      HarnessClientNotificationSchema.safeParse(event),
      HarnessServerNotificationSchema.safeParse(initialized),
    ]) {
      expect(result.success).toBe(false)
      if (!result.success)
        expect(
          result.error.issues.some(
            (issue) => issue.path.join('.') === 'method',
          ),
        ).toBe(true)
    }
  })

  test.each([
    'constructor',
    '__proto__',
    'approval/requested',
    'item/text_delta',
    'turn/start',
  ])('拒绝非通知方法 %s', (method) => {
    expect(HarnessNotificationMethodSchema.safeParse(method).success).toBe(
      false,
    )
    expect(
      HarnessNotificationSchema.safeParse({ ...event, method }).success,
    ).toBe(false)
  })

  test.each([
    { ...initialized, id: 0 },
    { ...initialized, params: {} },
    { ...initialized, params: undefined },
    { ...event, id: 0 },
    { ...event, result: {} },
    { ...event, params: undefined },
  ])('通知不能混入请求/响应或错误参数字段 %#', (input) => {
    expect(HarnessNotificationSchema.safeParse(input).success).toBe(false)
  })

  test('已知通知仍检查订阅边界和持久事件版本', () => {
    const result = HarnessServerNotificationSchema.safeParse({
      ...event,
      params: { ...event.params, afterSeq: event.params.event.seq },
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'params.event.seq',
        ),
      ).toBe(true)
    expect(
      HarnessServerNotificationSchema.safeParse({
        ...event,
        params: {
          ...event.params,
          event: { ...event.params.event, schemaVersion: 2 },
        },
      }).success,
    ).toBe(false)
  })

  test('入口输出保持对应方向和事件判别类型', () => {
    expectTypeOf<
      z.infer<typeof HarnessClientNotificationSchema>
    >().toEqualTypeOf<HarnessClientNotification>()
    expectTypeOf<
      z.infer<typeof HarnessServerNotificationSchema>
    >().toEqualTypeOf<HarnessServerNotification>()
    expectTypeOf<
      z.infer<typeof HarnessNotificationSchema>
    >().toEqualTypeOf<HarnessNotification>()
    const notification = HarnessServerNotificationSchema.parse(event)
    if (
      notification.method !== 'thread/event' ||
      notification.params.event.type !== 'item/text_delta'
    )
      throw new Error('Expected delta')
    expectTypeOf(
      notification.params.event.payload.delta,
    ).toEqualTypeOf<string>()
    expect(notification.params.event.payload.delta).toBe('A😀')
  })
})

describe('按请求方法验证响应', () => {
  const schema = createHarnessResponseSchema('health/ping')

  test('通用 RPC 接受的其他结果不能冒充指定方法的结果', () => {
    expect(
      JsonRpcSuccessResponseSchema.safeParse(historyFixture.response).success,
    ).toBe(true)
    expect(schema.safeParse(historyFixture.response).success).toBe(false)
  })

  test.each([
    { ...healthFixture.response, id: null },
    { ...healthFixture.response, method: 'health/ping' },
    { ...healthFixture.response, error: { code: -32603, message: 'Failure' } },
    { jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Failure' } },
    { ...healthFixture.response, result: { status: 'ok' } },
  ])('指定响应仍拒绝错误 envelope、缺失字段及非法业务错误 %#', (input) => {
    expect(schema.safeParse(input).success).toBe(false)
  })

  test('标准错误的 null ID 与独立 ID 匹配规则保持现状', () => {
    const error = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    }
    expect<unknown>(schema.parse(error)).toEqual(
      JsonRpcErrorResponseSchema.parse(error),
    )
    // 此入口只校验方法对应的格式，不代替等待表核对实际请求 ID。
    expect(
      schema.parse({ ...healthFixture.response, id: 'another-request' }).id,
    ).toBe('another-request')
  })

  test('泛型调用方也能保留精确的方法响应类型', () => {
    expectTypeOf<z.infer<typeof schema>>().toExtend<
      HarnessResponse<'health/ping'>
    >()
    const response = readResponse('health/ping', healthFixture.response)
    if (response.result === undefined) throw new Error('Expected success')
    expect(response.result.status).toBe('ok')
    expectTypeOf<
      z.infer<typeof HarnessRequestSchema>
    >().toEqualTypeOf<HarnessRequest>()
  })
})

describe('请求文本解析的错误分类', () => {
  test.each(fixtures.parseFailures)(
    '按 RPC 层级保留错误码和可识别 ID %#',
    ({ text, id, code }) => {
      const result = parseHarnessRequest(text)
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.id).toBe(id)
        expect(result.error.code).toBe(code)
      }
    },
  )

  test('未知请求可以通过通用 RPC 解析，但不能通过 Harness 方法校验', () => {
    const text = JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'unknown/method',
    })
    expect(parseJsonRpcMessage(text).success).toBe(true)
    expect(parseHarnessRequest(text)).toMatchObject({
      success: false,
      id: 0,
      error: { code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND },
    })
  })

  test('合法通知使用通知入口，不被请求专用解析器接纳为请求', () => {
    expect(
      HarnessClientNotificationSchema.safeParse(initializeFixture.initialized)
        .success,
    ).toBe(true)
    expect(
      parseHarnessRequest(JSON.stringify(initializeFixture.initialized)),
    ).toMatchObject({
      success: false,
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.INVALID_REQUEST },
    })
  })
})

test('定位原执行只给出原接纳引用，拒绝调用方自报身份和完整记录', () => {
  const { request, response } = turnFixture.locateTurn
  for (const patch of [
    { profileId: 'other' },
    { turnId: 'other' },
    { throughSeq: 0 },
    { throughSeq: undefined },
    { cursor: 'x' },
  ])
    expect(
      HarnessRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...patch },
      }).success,
    ).toBe(false)
  const schema = HarnessSuccessResponseSchemas['thread/turn/locate']
  expect(
    schema.parse({ ...response, result: { reference: null } }).result,
  ).toEqual({ reference: null })
  expect(
    schema.safeParse({
      ...response,
      result: {
        reference: { ...response.result.reference, clientRequestId: 'private' },
      },
    }).success,
  ).toBe(false)
})

test('工作区授予观察兼容无参旧调用，精确归还不接受自报路径或目标', () => {
  const { request } = workspaceReadFixture.watch
  expect(
    HarnessRequestSchema.parse({ ...request, params: { releasable: true } })
      .params,
  ).toEqual({ releasable: true })
  for (const params of [
    {},
    { releasable: false },
    { workspaceId: 'untrusted' },
    { releasable: true, path: 'x' },
  ])
    expect(HarnessRequestSchema.safeParse({ ...request, params }).success).toBe(
      false,
    )
  for (const params of [
    {},
    { watchId: 'x' },
    { ...workspaceReadFixture.unwatch.request.params, workspaceId: 'other' },
  ])
    expect(
      HarnessRequestSchema.safeParse({
        ...workspaceReadFixture.unwatch.request,
        params,
      }).success,
    ).toBe(false)
})

test('提纲仅接受原接纳、有界工具候选和完整结算水位，不能混入摘要或新目标', () => {
  const { request, response } = browserTurnFixture.outline
  const read = HarnessRequestSchemas['browser/turn/outline/read']
  const result = HarnessSuccessResponseSchemas['browser/turn/outline/read']
  expect(read.safeParse(request).success).toBe(true)
  for (const change of [
    { url: 'untrusted' },
    { tabId: 1 },
    { tool: 'snapshot' },
    { acceptedSeq: 0 },
  ])
    expect(
      read.safeParse({ ...request, params: { ...request.params, ...change } })
        .success,
    ).toBe(false)
  const { outline } = response.result
  for (const change of [
    { text: 'heading raw' },
    { text: '提纲候选 · ' },
    { throughSeq: outline.settledSeq },
    { settledSeq: outline.acceptedSeq },
    { schemaVersion: 2 },
    { purpose: 'snapshot' },
    { text: '标题候选 · 隐藏\n<script>' },
    { text: `提纲候选 · ${'中'.repeat(129)}` },
    { text: Array(13).fill(outline.text).join('\n') },
  ]) {
    expect(
      result.safeParse({
        ...response,
        result: { outline: { ...outline, ...change } },
      }).success,
    ).toBe(false)
  }
  expect(result.safeParse(browserTurnFixture.result.response).success).toBe(
    false,
  )
  expect(
    HarnessSuccessResponseSchemas['browser/turn/result/read'].safeParse(
      response,
    ).success,
  ).toBe(false)
})
