import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  ApprovalRespondRequestSchema,
  ApprovalRespondSuccessResponseSchema,
} from '../../src/app/approval'
import {
  BrowserTurnApprovalReadRequestSchema,
  BrowserTurnApprovalReadSuccessResponseSchema,
  BrowserTurnApprovalReceiptReadRequestSchema,
  BrowserTurnApprovalReceiptReadSuccessResponseSchema,
  BrowserTurnResultReadRequestSchema,
  BrowserTurnResultReadSuccessResponseSchema,
  BrowserTurnStartRequestSchema,
  BrowserTurnThreadCreateRequestSchema,
} from '../../src/app/browser-turn'
import {
  CapabilitiesReadRequestSchema,
  CapabilitiesReadSuccessResponseSchema,
} from '../../src/app/capabilities'
import {
  DiagnosticsExportRequestSchema,
  DiagnosticsExportSuccessResponseSchema,
  DiagnosticsReadRequestSchema,
  DiagnosticsReadSuccessResponseSchema,
} from '../../src/app/diagnostics'
import {
  EventsReadRequestSchema,
  EventsReadSuccessResponseSchema,
  ThreadEventNotificationSchema,
  ThreadSubscribeRequestSchema,
  ThreadSubscribeSuccessResponseSchema,
  ThreadUnsubscribeRequestSchema,
  ThreadUnsubscribeSuccessResponseSchema,
} from '../../src/app/event-stream'
import {
  HealthPingRequestSchema,
  HealthPingSuccessResponseSchema,
} from '../../src/app/health'
import {
  HistoryReadRequestSchema,
  HistoryReadSuccessResponseSchema,
} from '../../src/app/history'
import {
  InitializedNotificationSchema,
  InitializeRequestSchema,
  InitializeSuccessResponseSchema,
} from '../../src/app/initialize'
import type {
  HarnessClientNotification,
  HarnessClientNotificationMethod,
  HarnessNotification,
  HarnessNotificationMap,
  HarnessNotificationMethod,
  HarnessNotificationParams,
  HarnessRequest,
  HarnessRequestMap,
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
  HarnessResponse,
  HarnessServerNotification,
  HarnessServerNotificationMethod,
  HarnessSuccessResponse,
} from '../../src/app/methods'
import {
  ModelListRequestSchema,
  ModelListSuccessResponseSchema,
} from '../../src/app/model'
import {
  PluginsSnapshotRequestSchema,
  PluginsSnapshotSuccessResponseSchema,
} from '../../src/app/plugins'
import {
  RolloutExportRequestSchema,
  RolloutExportSuccessResponseSchema,
} from '../../src/app/rollout'
import {
  ThreadCreateRequestSchema,
  ThreadCreateSuccessResponseSchema,
  ThreadListRequestSchema,
  ThreadListSuccessResponseSchema,
  ThreadReadRequestSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeRequestSchema,
  ThreadResumeSuccessResponseSchema,
} from '../../src/app/thread'
import {
  TurnInterruptRequestSchema,
  TurnInterruptSuccessResponseSchema,
  TurnReadRequestSchema,
  TurnReadSuccessResponseSchema,
  TurnStartRequestSchema,
  TurnStartSuccessResponseSchema,
} from '../../src/app/turn'
import {
  WorkspaceReadAdmissionRequestSchema,
  WorkspaceReadAdmissionSuccessResponseSchema,
  WorkspaceReadCurrentGrantRequestSchema,
  WorkspaceReadCurrentGrantSuccessResponseSchema,
  WorkspaceReadGrantChangedNotificationSchema,
  WorkspaceReadGrantWatchRequestSchema,
  WorkspaceReadGrantWatchSuccessResponseSchema,
  WorkspaceReadResultRequestSchema,
  WorkspaceReadResultSuccessResponseSchema,
  WorkspaceReadStartRequestSchema,
  WorkspaceReadThreadCreateRequestSchema,
} from '../../src/app/workspace-read'
import {
  JsonRpcErrorResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import approvalFixture from './fixtures/approval.json'
import { browserTurnFixture } from './fixtures/browser-turn'
import capabilitiesFixture from './fixtures/capabilities.json'
import diagnosticsFixture from './fixtures/diagnostics.json'
import diagnosticsExportFixture from './fixtures/diagnostics-export.json'
import eventFixture from './fixtures/event-stream.json'
import healthFixture from './fixtures/health.json'
import historyFixture from './fixtures/history.json'
import initializeFixture from './fixtures/initialize.json'
import modelFixture from './fixtures/model.json'
import pluginsFixture from './fixtures/plugins.json'
import rolloutFixture from './fixtures/rollout.json'
import threadFixture from './fixtures/thread.json'
import turnFixture from './fixtures/turn.json'
import { workspaceReadFixture } from './fixtures/workspace-read'

/** 每个已知方法都必须有独立 Schema 产生的请求与结果，不能遗漏映射项。 */
const samples = {
  initialize: {
    request: InitializeRequestSchema.parse(initializeFixture.request),
    response: InitializeSuccessResponseSchema.parse(initializeFixture.response),
  },
  'health/ping': {
    request: HealthPingRequestSchema.parse(healthFixture.request),
    response: HealthPingSuccessResponseSchema.parse(healthFixture.response),
  },
  'capabilities/read': {
    request: CapabilitiesReadRequestSchema.parse(capabilitiesFixture.request),
    response: CapabilitiesReadSuccessResponseSchema.parse(
      capabilitiesFixture.response,
    ),
  },
  'rollout/export': {
    request: RolloutExportRequestSchema.parse(rolloutFixture.request),
    response: RolloutExportSuccessResponseSchema.parse(rolloutFixture.response),
  },
  'diagnostics/export': {
    request: DiagnosticsExportRequestSchema.parse(
      diagnosticsExportFixture.request,
    ),
    response: DiagnosticsExportSuccessResponseSchema.parse(
      diagnosticsExportFixture.response,
    ),
  },
  'diagnostics/read': {
    request: DiagnosticsReadRequestSchema.parse(diagnosticsFixture.request),
    response: DiagnosticsReadSuccessResponseSchema.parse(
      diagnosticsFixture.response,
    ),
  },
  'plugins/snapshot': {
    request: PluginsSnapshotRequestSchema.parse(pluginsFixture.request),
    response: PluginsSnapshotSuccessResponseSchema.parse(
      pluginsFixture.response,
    ),
  },
  'model/list': {
    request: ModelListRequestSchema.parse(modelFixture.request),
    response: ModelListSuccessResponseSchema.parse(modelFixture.response),
  },
  'thread/create': {
    request: ThreadCreateRequestSchema.parse(threadFixture.create.request),
    response: ThreadCreateSuccessResponseSchema.parse(
      threadFixture.create.response,
    ),
  },
  'thread/read': {
    request: ThreadReadRequestSchema.parse(threadFixture.read.request),
    response: ThreadReadSuccessResponseSchema.parse(
      threadFixture.read.response,
    ),
  },
  'thread/list': {
    request: ThreadListRequestSchema.parse(threadFixture.list.request),
    response: ThreadListSuccessResponseSchema.parse(
      threadFixture.list.response,
    ),
  },
  'thread/resume': {
    request: ThreadResumeRequestSchema.parse(threadFixture.resume.request),
    response: ThreadResumeSuccessResponseSchema.parse(
      threadFixture.resume.response,
    ),
  },
  'turn/start': {
    request: TurnStartRequestSchema.parse(turnFixture.start.request),
    response: TurnStartSuccessResponseSchema.parse(turnFixture.start.response),
  },
  'browser/turn/thread/create': {
    request: BrowserTurnThreadCreateRequestSchema.parse(
      browserTurnFixture.create.request,
    ),
    response: ThreadCreateSuccessResponseSchema.parse(
      browserTurnFixture.create.response,
    ),
  },
  'browser/turn/start': {
    request: BrowserTurnStartRequestSchema.parse(
      browserTurnFixture.start.request,
    ),
    response: TurnStartSuccessResponseSchema.parse(
      browserTurnFixture.start.response,
    ),
  },
  'browser/turn/approval/read': {
    request: BrowserTurnApprovalReadRequestSchema.parse(
      browserTurnFixture.approval.request,
    ),
    response: BrowserTurnApprovalReadSuccessResponseSchema.parse(
      browserTurnFixture.approval.response,
    ),
  },
  'browser/turn/approval/receipt/read': {
    request: BrowserTurnApprovalReceiptReadRequestSchema.parse(
      browserTurnFixture.approvalReceipt.request,
    ),
    response: BrowserTurnApprovalReceiptReadSuccessResponseSchema.parse(
      browserTurnFixture.approvalReceipt.response,
    ),
  },
  'browser/turn/result/read': {
    request: BrowserTurnResultReadRequestSchema.parse(
      browserTurnFixture.result.request,
    ),
    response: BrowserTurnResultReadSuccessResponseSchema.parse(
      browserTurnFixture.result.response,
    ),
  },
  'workspace/read/grant/current': {
    request: WorkspaceReadCurrentGrantRequestSchema.parse(
      workspaceReadFixture.grant.request,
    ),
    response: WorkspaceReadCurrentGrantSuccessResponseSchema.parse(
      workspaceReadFixture.grant.response,
    ),
  },
  'workspace/read/grant/watch': {
    request: WorkspaceReadGrantWatchRequestSchema.parse(
      workspaceReadFixture.watch.request,
    ),
    response: WorkspaceReadGrantWatchSuccessResponseSchema.parse(
      workspaceReadFixture.watch.response,
    ),
  },
  'workspace/read/thread/create': {
    request: WorkspaceReadThreadCreateRequestSchema.parse(
      workspaceReadFixture.create.request,
    ),
    response: ThreadCreateSuccessResponseSchema.parse(
      workspaceReadFixture.create.response,
    ),
  },
  'workspace/read/start': {
    request: WorkspaceReadStartRequestSchema.parse(
      workspaceReadFixture.start.request,
    ),
    response: TurnStartSuccessResponseSchema.parse(
      workspaceReadFixture.start.response,
    ),
  },
  'workspace/read/admission': {
    request: WorkspaceReadAdmissionRequestSchema.parse(
      workspaceReadFixture.admission.request,
    ),
    response: WorkspaceReadAdmissionSuccessResponseSchema.parse(
      workspaceReadFixture.admission.response,
    ),
  },
  'workspace/read/result': {
    request: WorkspaceReadResultRequestSchema.parse(
      workspaceReadFixture.result.request,
    ),
    response: WorkspaceReadResultSuccessResponseSchema.parse(
      workspaceReadFixture.result.response,
    ),
  },
  'turn/read': {
    request: TurnReadRequestSchema.parse(turnFixture.read.request),
    response: TurnReadSuccessResponseSchema.parse(turnFixture.read.response),
  },
  'turn/interrupt': {
    request: TurnInterruptRequestSchema.parse(turnFixture.interrupt.request),
    response: TurnInterruptSuccessResponseSchema.parse(
      turnFixture.interrupt.response,
    ),
  },
  'approval/respond': {
    request: ApprovalRespondRequestSchema.parse(approvalFixture.request),
    response: ApprovalRespondSuccessResponseSchema.parse(
      approvalFixture.response,
    ),
  },
  'events/read': {
    request: EventsReadRequestSchema.parse(eventFixture.read.request),
    response: EventsReadSuccessResponseSchema.parse(eventFixture.read.response),
  },
  'thread/subscribe': {
    request: ThreadSubscribeRequestSchema.parse(eventFixture.subscribe.request),
    response: ThreadSubscribeSuccessResponseSchema.parse(
      eventFixture.subscribe.response,
    ),
  },
  'thread/unsubscribe': {
    request: ThreadUnsubscribeRequestSchema.parse(
      eventFixture.unsubscribe.request,
    ),
    response: ThreadUnsubscribeSuccessResponseSchema.parse(
      eventFixture.unsubscribe.response,
    ),
  },
  'history/read': {
    request: HistoryReadRequestSchema.parse(historyFixture.request),
    response: HistoryReadSuccessResponseSchema.parse(historyFixture.response),
  },
} satisfies {
  [TMethod in HarnessRequestMethod]: {
    request: HarnessRequest<TMethod>
    response: HarnessSuccessResponse<TMethod>
  }
}

/** 两个方向的通知也必须复用已有消息格式。 */
const notifications = {
  initialized: InitializedNotificationSchema.parse(
    initializeFixture.initialized,
  ),
  'thread/event': ThreadEventNotificationSchema.parse(
    eventFixture.notifications[0],
  ),
  'workspace/read/grant/changed':
    WorkspaceReadGrantChangedNotificationSchema.parse(
      workspaceReadFixture.watch.changed,
    ),
} satisfies {
  [TMethod in HarnessNotificationMethod]: HarnessNotification<TMethod>
}

/** 保留故意无效的消费者代码，只由 tsc 检查，不在运行时调用。 */
function _checkRejectedConsumers() {
  // @ts-expect-error 未知方法不属于封闭请求表。
  type _UnknownRequest = HarnessRequest<'unknown/method'>
  // @ts-expect-error 请求表不能用通知名索引。
  type _NotificationAsRequest = HarnessRequestMap['thread/event']
  // @ts-expect-error 通知表不能用请求名索引。
  type _RequestAsNotification = HarnessNotificationMap['turn/start']
  // @ts-expect-error 无参请求必须省略 params，不能传空对象。
  const _emptyParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'health/ping',
    params: {},
  }
  // @ts-expect-error 无参请求也不能显式传 undefined。
  const _undefinedParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'capabilities/read',
    params: undefined,
  }
  // @ts-expect-error 默认创建也必须传入参数对象。
  const _missingParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/create',
  }
  // @ts-expect-error 联合请求仍须保持方法与参数匹配。
  const _mixedRequest: HarnessRequest<'thread/read' | 'turn/start'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'turn/start',
    params: { threadId: 'thr_1' },
  }
  // @ts-expect-error 无参分支不能让同一联合中的有参分支省略参数。
  const _mixedNoParams: HarnessRequest<'health/ping' | 'thread/read'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/read',
  }
  const _injectedScope: HarnessRequest<'history/read'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'history/read',
    // @ts-expect-error 宿主 Profile 不能由客户端参数选择。
    params: { threadId: 'thr_1', profileId: 'other' },
  }
  const _nullId: HarnessRequest = {
    jsonrpc: '2.0',
    // @ts-expect-error 请求 ID 不能使用 null。
    id: null,
    method: 'health/ping',
  }
  const _notificationId: HarnessNotification = {
    jsonrpc: '2.0',
    // @ts-expect-error initialized 不能携带请求 ID。
    id: 1,
    method: 'initialized',
  }
  const _initializedParams: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'initialized',
    // @ts-expect-error initialized 必须省略参数，不能传空对象。
    params: {},
  }
  // @ts-expect-error 无参通知也不能显式传 undefined。
  const _initializedUndefined: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'initialized',
    params: undefined,
  }
  // @ts-expect-error thread/event 必须携带订阅通知载荷。
  const _missingEvent: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'thread/event',
  }
  // @ts-expect-error 服务端不能按客户端通知类型发送 thread/event。
  const _wrongClientDirection: HarnessClientNotification =
    notifications['thread/event']
  // @ts-expect-error 客户端不能按服务端通知类型发送 initialized。
  const _wrongServerDirection: HarnessServerNotification =
    notifications.initialized
  const _wrongResult: HarnessSuccessResponse<'health/ping'> = {
    jsonrpc: '2.0',
    id: 1,
    // @ts-expect-error 活性结果不能用历史页替代。
    result: samples['history/read'].response.result,
  }
  const _responseMethod: HarnessSuccessResponse<'health/ping'> = {
    ...samples['health/ping'].response,
    // @ts-expect-error 成功响应不添加 method 字段。
    method: 'health/ping',
  }
  // @ts-expect-error 成功结果与错误不能同时出现。
  const _mixedResponse: HarnessResponse<'health/ping'> = {
    ...samples['health/ping'].response,
    error: { code: -32603, message: 'Failure' },
  }
}

describe('方法映射与已有消息组合', () => {
  for (const [method, { request, response }] of Object.entries(samples)) {
    test(`${method} 保持请求与结果的既有 wire 格式`, () => {
      expect<string>(request.method).toBe(method)
      expect(response.id).toBe(request.id)
      for (const message of [request, response]) {
        expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
          success: true,
          data: message,
        })
      }
    })
  }

  test('完整请求联合恰好覆盖各具体 Schema 的输出类型', () => {
    type KnownRequests = (typeof samples)[keyof typeof samples]['request']
    expectTypeOf<HarnessRequest>().toExtend<KnownRequests>()
    expectTypeOf<KnownRequests>().toExtend<HarnessRequest>()
    expectTypeOf<HarnessRequestMethod>().toEqualTypeOf<keyof typeof samples>()
    expect(Object.keys(samples)).toHaveLength(31)
  })

  test('按方法名取得参数与结果，无参标记不构成 JSON 载荷', () => {
    expectTypeOf<
      HarnessRequestParams<'health/ping'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<
      HarnessRequestParams<'capabilities/read'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<HarnessRequestParams<'turn/start'>>().toEqualTypeOf<
      (typeof samples)['turn/start']['request']['params']
    >()
    expectTypeOf<HarnessRequestResult<'history/read'>>().toEqualTypeOf<
      (typeof samples)['history/read']['response']['result']
    >()
    expect('params' in samples['health/ping'].request).toBe(false)
    expect('params' in samples['capabilities/read'].request).toBe(false)
    const create: HarnessRequest<'thread/create'> = {
      jsonrpc: '2.0',
      id: 0,
      method: 'thread/create',
      params: {},
    }
    expect(create.params).toEqual({})
  })

  test('默认请求联合可以通过 method 收窄到对应参数', () => {
    const request: HarnessRequest = samples['turn/start'].request
    if (request.method !== 'turn/start') throw new Error('Expected turn/start')
    expectTypeOf(request.params).toEqualTypeOf<
      HarnessRequestParams<'turn/start'>
    >()
    expect(request.params.clientRequestId).toBe(
      turnFixture.start.request.params.clientRequestId,
    )
  })

  test('同一结果类型可以走成功或通用错误响应，错误不增加 method', () => {
    const success: HarnessResponse<'health/ping'> =
      samples['health/ping'].response
    const failure: HarnessResponse<'health/ping'> =
      JsonRpcErrorResponseSchema.parse(approvalFixture.expiredErrorResponse)
    expect(success.result.status).toBe('ok')
    expect(failure.error.code).toBe(-32000)
    expect('method' in failure).toBe(false)
  })
})

describe('通知映射与方向', () => {
  test('客户端确认握手，服务端通知 Thread 事件和授予变更', () => {
    expectTypeOf<HarnessClientNotificationMethod>().toEqualTypeOf<'initialized'>()
    expectTypeOf<HarnessServerNotificationMethod>().toEqualTypeOf<
      'thread/event' | 'workspace/read/grant/changed'
    >()
    expectTypeOf<HarnessNotificationMethod>().toEqualTypeOf<
      keyof typeof notifications
    >()
    expectTypeOf<
      HarnessNotificationParams<'initialized'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<HarnessNotificationParams<'thread/event'>>().toEqualTypeOf<
      (typeof notifications)['thread/event']['params']
    >()
    expect(Object.keys(notifications)).toHaveLength(3)
  })

  test.each(Object.values(notifications))(
    '已知通知可以 JSON 往返 %#',
    (notification) => {
      const message: HarnessNotification = notification
      expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
        success: true,
        data: message,
      })
      expect('id' in message).toBe(false)
    },
  )

  test('有载荷通知可以按名称和持久事件类型继续收窄', () => {
    const notification: HarnessNotification = notifications['thread/event']
    if (notification.method !== 'thread/event')
      throw new Error('Expected event')
    const { event } = notification.params
    if (event.type !== 'item/text_delta') throw new Error('Expected text delta')
    expectTypeOf(event.payload.delta).toEqualTypeOf<string>()
    expect(event.payload.delta).toBe('A😀')
  })
})
