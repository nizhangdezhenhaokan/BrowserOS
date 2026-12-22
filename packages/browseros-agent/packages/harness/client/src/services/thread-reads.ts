import {
  EVENTS_READ_METHOD,
  type EventsReadParams,
  EventsReadParamsSchema,
  type EventsReadResult,
} from '@browseros/harness-protocol/app/event-stream'
import {
  HISTORY_READ_METHOD,
  type HistoryReadParams,
  HistoryReadParamsSchema,
  type HistoryReadResult,
} from '@browseros/harness-protocol/app/history'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import {
  THREAD_READ_METHOD,
  type ThreadReadParams,
  ThreadReadParamsSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  TURN_READ_METHOD,
  type TurnReadParams,
  TurnReadParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import type { createRpcRequests } from '../rpc/requests'

interface ReadConnection {
  readonly initialization: InitializeResult
  readonly rpc: Pick<ReturnType<typeof createRpcRequests>, 'request'>
  readonly signal: AbortSignal
}

interface ReadOptions {
  /** 结束本次读取的本地等待。 */
  readonly signal?: AbortSignal
}

type HistoryWindowParams = Omit<HistoryReadParams, 'cursor'> & {
  readonly cursor?: never
}

function checkThreadScope(
  actual: { readonly profileId: string; readonly threadId: string },
  profileId: string,
  threadId: string,
) {
  if (actual.profileId !== profileId || actual.threadId !== threadId)
    throw new Error('Harness 读取结果与已认证的 Profile 或目标 Thread 不匹配')
}

function checkPage(
  page: Pick<HistoryReadResult, 'profileId' | 'threadId' | 'throughSeq'>,
  request: Pick<HistoryReadParams, 'threadId' | 'throughSeq' | 'limit'>,
  profileId: string,
  size: number,
) {
  checkThreadScope(page, profileId, request.threadId)
  if (
    request.throughSeq !== undefined &&
    page.throughSeq !== request.throughSeq
  )
    throw new Error('Harness 分页结果偏离固定 throughSeq')
  if (request.limit !== undefined && size > request.limit)
    throw new Error('Harness 分页结果超出请求的页大小')
}

/** 复用连接上的 RPC 和协议校验，只补跨请求的目标与窗口校验。 */
export function createThreadReads(readyConnection: () => ReadConnection) {
  function beginRead(options?: ReadOptions) {
    const { rpc, initialization, signal: lifetime } = readyConnection()
    const signal = options?.signal
      ? AbortSignal.any([lifetime, options.signal])
      : lifetime
    signal.throwIfAborted()
    // 一次读取始终绑定原连接，新连接不接手仍在翻页的请求。
    return { rpc, profileId: initialization.session.profileId, signal }
  }

  async function readThread(input: ThreadReadParams, options?: ReadOptions) {
    const { rpc, profileId, signal } = beginRead(options)
    const params = ThreadReadParamsSchema.parse(input)
    const result = await rpc.request(THREAD_READ_METHOD, params, { signal })
    signal.throwIfAborted()
    checkThreadScope(result.thread, profileId, params.threadId)
    return result
  }

  async function readTurn(input: TurnReadParams, options?: ReadOptions) {
    const { rpc, signal } = beginRead(options)
    const params = TurnReadParamsSchema.parse(input)
    const result = await rpc.request(TURN_READ_METHOD, params, { signal })
    signal.throwIfAborted()
    // Turn DTO 只公开所属 Thread 和 Turn 身份。
    if (
      result.turn.threadId !== params.threadId ||
      result.turn.turnId !== params.turnId
    )
      throw new Error('Harness 读取结果与目标 Thread 或 Turn 不匹配')
    return result
  }

  async function historyPage(
    { rpc, profileId, signal }: ReturnType<typeof beginRead>,
    params: HistoryReadParams,
  ) {
    const page = await rpc.request(HISTORY_READ_METHOD, params, { signal })
    signal.throwIfAborted()
    checkPage(page, params, profileId, page.items.length)
    if (page.nextCursor !== null && page.nextCursor === params.cursor)
      throw new Error('Harness 历史分页游标重复')
    return page
  }

  /** 按需读取一页。跨页发布由消费方核对原窗口、顺序和游标，不触发自动翻页。 */
  async function readHistoryPage(
    input: HistoryReadParams,
    options?: ReadOptions,
  ): Promise<HistoryReadResult> {
    return historyPage(beginRead(options), HistoryReadParamsSchema.parse(input))
  }

  async function readHistory(
    input: HistoryWindowParams,
    options?: ReadOptions,
  ): Promise<HistoryReadResult & { nextCursor: null }> {
    const connection = beginRead(options)
    let params = HistoryReadParamsSchema.parse(input)
    if (params.cursor !== undefined)
      throw new Error('Harness 完整历史读取从固定窗口的第一页开始')

    const items: HistoryReadResult['items'] = []
    const itemIds = new Set<string>()
    const cursors = new Set<string>()
    let lastCreatedSeq = 0
    while (true) {
      const page = await historyPage(connection, params)
      connection.signal.throwIfAborted()
      for (const item of page.items) {
        if (item.createdSeq <= lastCreatedSeq || itemIds.has(item.itemId))
          throw new Error('Harness 历史跨页 Item 重复或创建顺序错误')
        itemIds.add(item.itemId)
        lastCreatedSeq = item.createdSeq
        items.push(item)
      }
      // 读完之前不向调用方发布部分 Item 视图。
      if (page.nextCursor === null) return { ...page, items, nextCursor: null }
      if (cursors.has(page.nextCursor))
        throw new Error('Harness 历史分页游标重复')
      cursors.add(page.nextCursor)
      params = {
        ...params,
        throughSeq: page.throughSeq,
        cursor: page.nextCursor,
      }
    }
  }

  async function readEvents(
    input: EventsReadParams,
    options?: ReadOptions,
  ): Promise<EventsReadResult & { nextAfterSeq: null }> {
    const { rpc, profileId, signal } = beginRead(options)
    let params = EventsReadParamsSchema.parse(input)
    const { afterSeq } = params
    const events: EventsReadResult['events'] = []
    const eventIds = new Set<string>()
    while (true) {
      const page = await rpc.request(EVENTS_READ_METHOD, params, { signal })
      signal.throwIfAborted()
      checkPage(page, params, profileId, page.events.length)
      if (page.afterSeq !== params.afterSeq)
        throw new Error('Harness 事件分页起点与请求不匹配')
      for (const event of page.events) {
        if (eventIds.has(event.eventId))
          throw new Error('Harness 事件在同一读取窗口内重复出现')
        eventIds.add(event.eventId)
        events.push(event)
      }
      if (page.nextAfterSeq === null)
        return { ...page, afterSeq, events, nextAfterSeq: null }
      // 页内顺序及续读游标进展由原 RPC 响应 Schema 校验。
      params = {
        ...params,
        throughSeq: page.throughSeq,
        afterSeq: page.nextAfterSeq,
      }
    }
  }

  return { readThread, readTurn, readHistoryPage, readHistory, readEvents }
}
