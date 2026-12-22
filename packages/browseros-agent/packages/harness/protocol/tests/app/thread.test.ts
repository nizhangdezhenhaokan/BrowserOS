import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_READ_AGENT,
  isDirectoryThread,
  THREAD_CREATE_METHOD,
  THREAD_LIST_METHOD,
  THREAD_READ_METHOD,
  THREAD_RESUME_METHOD,
  type Thread,
  type ThreadCreateParams,
  ThreadCreateParamsSchema,
  type ThreadCreateRequest,
  ThreadCreateRequestSchema,
  ThreadCreateResultSchema,
  ThreadCreateSuccessResponseSchema,
  ThreadListChangedNotificationSchema,
  type ThreadListParams,
  ThreadListParamsSchema,
  ThreadListRequestSchema,
  ThreadListResultSchema,
  ThreadListSuccessResponseSchema,
  ThreadListWatchRequestSchema,
  ThreadListWatchSuccessResponseSchema,
  ThreadOriginSchema,
  ThreadReadParamsSchema,
  ThreadReadRequestSchema,
  ThreadReadResultSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeParamsSchema,
  ThreadResumeRequestSchema,
  ThreadResumeResultSchema,
  ThreadResumeSuccessResponseSchema,
  ThreadSchema,
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '../../src/app/thread'
import { parseJsonRpcMessage } from '../../src/rpc/schema'
import fixtures from './fixtures/thread.json'

/** 四种方法共用 RPC 边界，但各自使用固定方法名及业务 Schema。 */
const methods = [
  {
    name: 'create',
    method: THREAD_CREATE_METHOD,
    requestSchema: ThreadCreateRequestSchema,
    responseSchema: ThreadCreateSuccessResponseSchema,
    fixture: fixtures.create,
  },
  {
    name: 'read',
    method: THREAD_READ_METHOD,
    requestSchema: ThreadReadRequestSchema,
    responseSchema: ThreadReadSuccessResponseSchema,
    fixture: fixtures.read,
  },
  {
    name: 'list',
    method: THREAD_LIST_METHOD,
    requestSchema: ThreadListRequestSchema,
    responseSchema: ThreadListSuccessResponseSchema,
    fixture: fixtures.list,
  },
  {
    name: 'resume',
    method: THREAD_RESUME_METHOD,
    requestSchema: ThreadResumeRequestSchema,
    responseSchema: ThreadResumeSuccessResponseSchema,
    fixture: fixtures.resume,
  },
] as const

for (const {
  name,
  method,
  requestSchema,
  responseSchema,
  fixture,
} of methods) {
  describe(`thread/${name} 消息`, () => {
    test('请求及成功响应可以通过 JSON 往返和通用 RPC 解析', () => {
      const request = requestSchema.parse(fixture.request)
      const response = responseSchema.parse(fixture.response)
      expect(request.method).toBe(method)
      expect(response.id).toBe(request.id)
      for (const message of [request, response]) {
        expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
          success: true,
          data: message,
        })
      }
    })

    test.each([0, 'ui:thread:1'])('保留有效请求 ID %s', (id) => {
      expect(requestSchema.parse({ ...fixture.request, id }).id).toBe(id)
      expect(responseSchema.parse({ ...fixture.response, id }).id).toBe(id)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { id: 0.5 },
      { id: undefined },
      { method: 'thread/unknown' },
      { params: undefined },
      { params: null },
      { result: {} },
      { profileId: 'other-profile' },
    ])('拒绝无效请求 envelope %#', (changes) => {
      expect(
        requestSchema.safeParse({ ...fixture.request, ...changes }).success,
      ).toBe(false)
    })

    test('拒绝缺少请求 ID 或参数对象的消息', () => {
      const { id: _id, ...notification } = fixture.request
      const { params: _params, ...withoutParams } = fixture.request
      expect(requestSchema.safeParse(notification).success).toBe(false)
      expect(requestSchema.safeParse(withoutParams).success).toBe(false)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { result: null },
      { result: undefined },
      { method: 'thread/read' },
      { params: {} },
      { error: { code: -32603, message: 'Failure' } },
    ])('拒绝无效成功响应 envelope %#', (changes) => {
      expect(
        responseSchema.safeParse({ ...fixture.response, ...changes }).success,
      ).toBe(false)
    })
  })
}

/** 创建只接受顶层会话配置，不接受宿主绑定、授权或执行状态。 */
describe('创建线程参数', () => {
  test.each([{}, { title: '' }, fixtures.create.request.params])(
    '允许服务端解析默认配置，且不会自动填充字段 %#',
    (params) => {
      expect<unknown>(ThreadCreateParamsSchema.parse(params)).toEqual(params)
    },
  )

  test.each([
    { title: null },
    { title: 1 },
    { title: undefined },
    { agentDefinitionId: '' },
    { agentDefinitionId: null },
    { agentDefinitionId: undefined },
    { threadId: 'chosen-by-client' },
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { driver: 'acp' },
    { origin: { type: 'delegation' } },
    { parentThreadId: 'thr_1' },
    { grants: ['browser.write'] },
    { input: [{ type: 'text', text: 'start now' }] },
  ])('拒绝无效或越界的创建参数 %#', (params) => {
    expect(ThreadCreateParamsSchema.safeParse(params).success).toBe(false)
  })

  test('拒绝数组参数，包括空数组', () => {
    expect(ThreadCreateParamsSchema.safeParse([]).success).toBe(false)
  })
})

/** 读取与恢复只定位持久线程，不提供重放输入或覆盖配置的入口。 */
describe('读取与恢复参数', () => {
  test('保留导入的非 UUID 线程 ID', () => {
    const params = { threadId: 'legacy-conversation-1' }
    expect(ThreadReadParamsSchema.parse(params)).toEqual(params)
    expect(ThreadResumeParamsSchema.parse(params)).toEqual(params)
  })

  test.each([
    {},
    { threadId: '' },
    { threadId: null },
    { threadId: undefined },
    { threadId: 1 },
    { threadId: 'thr_1', profileId: 'other-profile' },
    { threadId: 'thr_1', driver: 'acp' },
    { threadId: 'thr_1', history: [] },
    { threadId: 'thr_1', path: 'rollout.jsonl' },
    { threadId: 'thr_1', input: [{ type: 'text', text: 'replay' }] },
    { threadId: 'thr_1', afterSeq: 12 },
  ])('拒绝无效目标及配置、重放、订阅字段 %#', (params) => {
    expect(ThreadReadParamsSchema.safeParse(params).success).toBe(false)
    expect(ThreadResumeParamsSchema.safeParse(params).success).toBe(false)
  })
})

/** 列表复用分页基础；默认隐藏和授权过滤由后续查询服务执行。 */
describe('线程分页与筛选', () => {
  test.each([
    {},
    { query: '标题' },
    { archived: true, includeInternal: false },
    { limit: 1, cursor: 'next-page' },
    fixtures.list.request.params,
  ])('保留合法筛选参数，不填充默认值 %#', (params) => {
    expect<unknown>(ThreadListParamsSchema.parse(params)).toEqual(params)
  })

  test('游标原样传递，页大小支持安全整数范围', () => {
    const params = ThreadListParamsSchema.parse({
      ...fixtures.list.request.params,
      limit: Number.MAX_SAFE_INTEGER,
    })
    expect(params.cursor).toBe('  Page/ABC+=  ')
    expect(params.limit).toBe(Number.MAX_SAFE_INTEGER)
  })

  test.each([
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { limit: Number.MAX_SAFE_INTEGER + 1 },
    { limit: '20' },
    { limit: undefined },
    { cursor: '' },
    { cursor: null },
    { cursor: undefined },
    { query: '' },
    { query: null },
    { query: undefined },
    { archived: 'false' },
    { archived: undefined },
    { includeInternal: 1 },
    { includeInternal: undefined },
    { afterSeq: 12 },
    { profileId: 'other-profile' },
  ])('拒绝无效分页、筛选或身份字段 %#', (params) => {
    expect(ThreadListParamsSchema.safeParse(params).success).toBe(false)
  })

  test.each([
    { items: [], nextCursor: null },
    { items: [], nextCursor: 'continue' },
    fixtures.list.response.result,
  ])('校验空页、末页和内部线程元数据 %#', (page) => {
    expect<unknown>(ThreadListResultSchema.parse(page)).toEqual(page)
  })

  test.each([
    { items: [] },
    { items: [], nextCursor: '' },
    { items: [], nextCursor: null, throughSeq: 12 },
    { items: [{ threadId: 'thr_1' }], nextCursor: null },
    { items: [fixtures.read.response.result], nextCursor: null },
  ])('拒绝不完整列表、全局事件序号及以快照代替元数据 %#', (page) => {
    expect(ThreadListResultSchema.safeParse(page).success).toBe(false)
  })
})

/** 元数据校验不把 Thread、AgentDefinition 和 DriverSession 混为一体。 */
describe('线程元数据与来源', () => {
  const thread = fixtures.create.response.result.thread
  const internal = fixtures.list.response.result.items[0]

  test.each(['native-loop', 'acp', 'tool-task'])(
    '复用已有驱动种类 %s',
    (driver) => {
      expect(ThreadSchema.parse({ ...thread, driver }).driver).toBe(driver)
    },
  )

  test('允许无标题、已归档线程和 Unix 毫秒 0', () => {
    const parsed = ThreadSchema.parse({
      ...thread,
      title: '',
      archived: true,
      createdAt: 0,
      updatedAt: 0,
    })
    expect(parsed.title).toBe('')
    expect(parsed.archived).toBe(true)
    expect(parsed.createdAt).toBe(0)
  })

  test('委派来源保留导航关联，并可由判别字段收窄类型', () => {
    const parsed = ThreadSchema.parse(internal)
    expect(parsed.origin.type).toBe('delegation')
    if (parsed.origin.type === 'delegation') {
      expect(parsed.origin.parentThreadId).toBe('thr_1')
      expect(parsed.origin.delegationId).toBe('delegation_1')
    }
  })

  test('所有元数据字段都必须显式提供', () => {
    for (const key of Object.keys(thread)) {
      const input: Record<string, unknown> = { ...thread }
      delete input[key]
      expect(ThreadSchema.safeParse(input).success).toBe(false)
    }
  })

  test.each([
    { threadId: '' },
    { profileId: '' },
    { agentDefinitionId: '' },
    { driver: 'unknown' },
    { title: null },
    { archived: 'false' },
    { createdAt: -1 },
    { createdAt: 0.5 },
    { updatedAt: 0 },
    { updatedAt: Infinity },
    { updatedAt: Number.MAX_SAFE_INTEGER + 1 },
    { updatedAt: '2026-11-01T00:00:00Z' },
    { driverSessionId: 'private-handle' },
    { credentials: { token: 'private-token' } },
    { activeTurnId: 'turn_1' },
  ])('拒绝无效元数据、错误时间或额外内部字段 %#', (changes) => {
    expect(ThreadSchema.safeParse({ ...thread, ...changes }).success).toBe(
      false,
    )
  })

  // 使用 unknown 保留非法输入，避免测试表把 fixture 的字符串收窄成字面量。
  const invalidOrigins: unknown[] = [
    {},
    { type: 'unknown' },
    { type: 'root', parentThreadId: 'thr_1' },
    { type: 'delegation', parentThreadId: 'thr_1' },
    { type: 'delegation', delegationId: 'delegation_1' },
    { type: 'delegation', delegationId: '', parentThreadId: 'thr_1' },
    { type: 'delegation', delegationId: 'delegation_1', parentThreadId: '' },
    { ...internal.origin, profileId: 'other-profile' },
  ]

  test.each(invalidOrigins)('拒绝来源判别字段和父子关联错误 %#', (origin) => {
    expect(ThreadOriginSchema.safeParse(origin).success).toBe(false)
  })

  test('拒绝把线程自身作为委派父线程', () => {
    expect(
      ThreadSchema.safeParse({
        ...internal,
        origin: { ...internal.origin, parentThreadId: internal.threadId },
      }).success,
    ).toBe(false)
  })
})

/** 快照序号只属于一个线程，不从列表游标、连接或请求 ID 推导。 */
describe('线程快照边界', () => {
  test.each([fixtures.create, fixtures.read, fixtures.resume])(
    '创建、读取和恢复共用快照格式 %#',
    ({ response }) => {
      const result = response.result
      expect<unknown>(ThreadSnapshotSchema.parse(result)).toEqual(result)
      expect<unknown>(ThreadCreateResultSchema.parse(result)).toEqual(result)
      expect<unknown>(ThreadReadResultSchema.parse(result)).toEqual(result)
      expect<unknown>(ThreadResumeResultSchema.parse(result)).toEqual(result)
    },
  )

  test('允许零序号及安全整数上界，且不从旧 Turn 推导执行动作', () => {
    const snapshot = fixtures.resume.response.result
    expect(
      ThreadSnapshotSchema.parse({ ...snapshot, throughSeq: 0 }).throughSeq,
    ).toBe(0)
    const parsed = ThreadResumeResultSchema.parse({
      ...snapshot,
      activeTurnId: 'turn_still_running',
      throughSeq: Number.MAX_SAFE_INTEGER,
    })
    expect(parsed.activeTurnId).toBe('turn_still_running')
    expect(parsed.throughSeq).toBe(Number.MAX_SAFE_INTEGER)
  })

  test.each([
    { activeTurnId: '' },
    { activeTurnId: 1 },
    { activeTurnId: undefined },
    { throughSeq: -1 },
    { throughSeq: 0.5 },
    { throughSeq: Number.MAX_SAFE_INTEGER + 1 },
    { throughSeq: '12' },
    { throughSeq: undefined },
    { cursor: 'page-2' },
    { turns: [] },
    { resumed: true },
  ])('拒绝错误快照字段与混入的分页、历史、执行状态 %#', (changes) => {
    expect(
      ThreadSnapshotSchema.safeParse({
        ...fixtures.read.response.result,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('拒绝缺失 activeTurnId 或 throughSeq', () => {
    const snapshot = fixtures.read.response.result
    expect(
      ThreadSnapshotSchema.safeParse({
        thread: snapshot.thread,
        throughSeq: snapshot.throughSeq,
      }).success,
    ).toBe(false)
    expect(
      ThreadSnapshotSchema.safeParse({
        thread: snapshot.thread,
        activeTurnId: snapshot.activeTurnId,
      }).success,
    ).toBe(false)
  })

  test('JSON 防护在读取 getter 前拒绝消息', () => {
    let reads = 0
    const thread = { ...fixtures.read.response.result.thread }
    Object.defineProperty(thread, 'title', {
      enumerable: true,
      get() {
        reads += 1
        return 'unsafe'
      },
    })
    expect(
      ThreadReadSuccessResponseSchema.safeParse({
        ...fixtures.read.response,
        result: { ...fixtures.read.response.result, thread },
      }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('Schema 推导保留方法、可选参数、线程和分页项目类型', () => {
    expectTypeOf(
      ThreadCreateParamsSchema.parse({}),
    ).toEqualTypeOf<ThreadCreateParams>()
    expectTypeOf(
      ThreadListParamsSchema.parse({}),
    ).toEqualTypeOf<ThreadListParams>()
    expectTypeOf(
      ThreadSchema.parse(fixtures.create.response.result.thread),
    ).toEqualTypeOf<Thread>()
    expectTypeOf(
      ThreadReadResultSchema.parse(fixtures.read.response.result),
    ).toEqualTypeOf<ThreadSnapshot>()
    const request: ThreadCreateRequest = ThreadCreateRequestSchema.parse(
      fixtures.create.request,
    )
    expectTypeOf(request.method).toEqualTypeOf<typeof THREAD_CREATE_METHOD>()
    const page = ThreadListResultSchema.parse(fixtures.list.response.result)
    expectTypeOf(page.items).toEqualTypeOf<Thread[]>()
  })
})

test('原生会话目录只允许用户根线程，管理线程不能按普通会话恢复', () => {
  const root = ThreadSchema.parse(fixtures.create.response.result.thread)
  expect(isDirectoryThread(root)).toBe(true)
  expect(
    isDirectoryThread({
      ...root,
      archived: true,
      agentDefinitionId: 'native-expert-text',
    }),
  ).toBe(true)
  for (const agentDefinitionId of [
    EXPERT_TASK_READ_AGENT,
    EXPERT_TASK_CONTROL_AGENT,
  ])
    expect(isDirectoryThread({ ...root, agentDefinitionId })).toBe(false)
  expect(
    isDirectoryThread({
      ...root,
      origin: {
        type: 'delegation',
        parentThreadId: 'parent',
        delegationId: 'child',
      },
    }),
  ).toBe(false)
})

test('目录观察只接受空参数，只通知核对或失效，拒绝回执与通知夹带私有字段', () => {
  const { request, response, changed } = fixtures.watch
  expect<unknown>(ThreadListWatchRequestSchema.parse(request)).toEqual(request)
  expect<unknown>(ThreadListWatchSuccessResponseSchema.parse(response)).toEqual(
    response,
  )
  for (const params of [
    undefined,
    null,
    { profileId: 'other' },
    { threadId: 'root' },
    { query: '正文' },
    { archived: true },
    { includeInternal: true },
    { cursor: 'a' },
  ])
    expect(
      ThreadListWatchRequestSchema.safeParse({ ...request, params }).success,
    ).toBe(false)
  for (const status of ['changed', 'unavailable']) {
    const message = { ...changed, params: { status } }
    expect<unknown>(ThreadListChangedNotificationSchema.parse(message)).toEqual(
      message,
    )
  }
  for (const extra of [
    { threadId: 'root' },
    { title: '私有' },
    { items: [] },
    { throughSeq: 2 },
    { event: {} },
    { status: 'ready' },
  ]) {
    expect(
      ThreadListChangedNotificationSchema.safeParse({
        ...changed,
        params: { ...changed.params, ...extra },
      }).success,
    ).toBe(false)
    expect(
      ThreadListWatchSuccessResponseSchema.safeParse({
        ...response,
        result: { ...response.result, ...extra },
      }).success,
    ).toBe(false)
  }
  expect(
    ThreadListChangedNotificationSchema.safeParse({ ...changed, id: 0 })
      .success,
  ).toBe(false)
})
