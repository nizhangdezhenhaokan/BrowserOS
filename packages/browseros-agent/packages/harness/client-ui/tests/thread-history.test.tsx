import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { EXPERT_TURN_AGENT } from '@browseros/harness-protocol/app/expert-turn'
import type { HistoryReadResult } from '@browseros/harness-protocol/app/history'
import type {
  ItemPayload,
  ThreadItem,
} from '@browseros/harness-protocol/app/item'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type BrowserApprovalPrompt,
  createBrowserTurnApproval,
  createTurnInterrupt,
} from '../src/browser-progress'
import {
  type BindThreadInterrupt,
  createThreadDirectory,
  createThreadHistory,
  ThreadDirectoryError,
  type ThreadHistoryObserver,
  type ThreadHistoryReader,
  ThreadListPanel,
  type ThreadLocator,
  type ThreadTurnRead,
} from '../src/thread-history'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, element) => {
  root = renderer
  main = element
})
const scope = { hostEpoch: 'epoch', profileId: 'profile', subjectId: 'owner' }
const thread: Thread = {
  threadId: 'first',
  profileId: 'profile',
  driver: 'native-loop',
  agentDefinitionId: 'orchestrator',
  createdAt: 1,
  updatedAt: 2,
  title: '对话标题',
  archived: false,
  origin: { type: 'root' },
}
const other = { ...thread, threadId: 'second', title: '另一会话' }
const snapshot: ThreadSnapshot = { thread, throughSeq: 20, activeTurnId: null }
const target = { scope, snapshot, throughSeq: 20 }
const context = {
  profileId: scope.profileId,
  threadId: thread.threadId,
  turnId: 'turn',
}
const entry = (createdSeq: number, payload: ItemPayload): ThreadItem => ({
  ...context,
  createdAt: 1,
  updatedAt: 2,
  itemId: `item-"${createdSeq}`,
  createdSeq,
  lastSeq: createdSeq,
  payload,
})
const first: HistoryReadResult = {
  ...{ profileId: scope.profileId, threadId: thread.threadId },
  throughSeq: 20,
  nextCursor: 'opaque-1',
  items: [
    entry(3, {
      type: 'user_message',
      content: [
        { type: 'text', text: '原始 ' },
        { type: 'text', text: '<img src=x>' },
      ],
    }),
    entry(4, {
      type: 'assistant_message',
      text: '<script>alert(1)</script>',
      status: 'interrupted',
    }),
    entry(6, {
      type: 'tool_call',
      status: 'indeterminate',
      toolName: 'tool',
      invocationId: 'inv',
      argumentsDigest: 'digest',
      argumentsSummary: '公开参数',
      resultSummary: null,
      error: { code: 'unknown', message: '工具未确认' },
      artifactIds: [],
    }),
    {
      ...entry(7, {
        type: 'approval',
        status: 'decided',
        request: {
          ...context,
          approvalId: 'approval',
          invocationId: 'inv',
          toolName: 'tool',
          reason: '已脱敏理由',
          argumentsDigest: 'digest',
          argumentsSummary: '公开参数',
          resourceScopeSummary: '只读范围',
          policyRevision: 'p1',
          requestedAt: 1,
          expiresAt: 4,
        },
        resolution: {
          threadId: 'first',
          turnId: 'turn',
          invocationId: 'inv',
          approvalId: 'approval',
          status: 'recorded',
          decision: 'approve_once',
          decidedSeq: 8,
          decidedAt: 2,
        },
      }),
      lastSeq: 8,
    },
    entry(10, {
      type: 'context_compaction',
      fromSeq: 1,
      throughSeq: 8,
      projectorVersion: 1,
      summary: '公开压缩记录',
    }),
    entry(14, {
      type: 'expert_task_reference',
      remoteTaskBindingId: 'remote-binding',
      expertId: 'original-expert',
      expertRevision: 'version-1',
      label: '原专家引用',
    }),
    entry(15, {
      type: 'artifact_reference',
      artifactId: 'internal-artifact',
      label: '报告 <a href="file:///a">内容</a>',
    }),
  ],
}
const tail: HistoryReadResult = {
  ...first,
  items: [
    entry(19, {
      type: 'assistant_message',
      text: '最后一条',
      status: 'completed',
    }),
  ],
  nextCursor: null,
}
const empty: HistoryReadResult = { ...first, items: [], nextCursor: null }
function setup(observe?: ThreadHistoryReader['observe']) {
  let saved: ThreadLocator | undefined
  const remember = mock((v: ThreadLocator | undefined) => {
    saved = v
  })
  const select = mock(async (loc: ThreadLocator) => ({
    ...snapshot,
    thread: loc.threadId === 'first' ? thread : other,
  }))
  const list = mock(async () => ({
    scope,
    items: [thread, other],
    nextCursor: null,
  }))
  const reader = { page: list, select, recall: () => saved, remember }
  const source = createThreadDirectory(reader)
  const page = mock<ThreadHistoryReader['page']>(
    async ({ snapshot, throughSeq }, cursor) =>
      snapshot.thread.threadId === 'second'
        ? { ...empty, threadId: 'second', throughSeq }
        : { ...(cursor ? tail : first), throughSeq },
  )
  const history = { page, ...(observe && { observe }) }
  const mount = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <ThreadListPanel source={source} history={history} />
        </StrictMode>,
      ),
    )
  const unmount = () => act(async () => root.render(null))
  const choose = async (index: number) => {
    const row = main.querySelectorAll<HTMLButtonElement>('li button')[index]
    assert(row)
    await act(async () => row.click())
  }
  return {
    reader,
    source,
    select,
    list,
    page,
    mount,
    unmount,
    choose,
    async open() {
      await mount()
      await choose(0)
      await click('查看历史对话')
    },
  }
}
function button(text: string) {
  const el = Array.from(main.querySelectorAll('button')).find(
    (e) => e.textContent === text,
  )
  assert(el, `button ${text}: ${main.textContent}`)
  return el
}
const click = (text: string) => act(async () => button(text).click())
const displayed = () => main.querySelector('.thread-history')?.textContent
const records = () => Array.from(main.querySelectorAll<HTMLElement>('article'))

test('选择只核对元数据，显式打开后展示七类公开记录；折叠与展开不触发其他读取或操作', async () => {
  const p = setup()
  await p.mount()
  await p.choose(0)
  expect(p.page).not.toHaveBeenCalled()
  expect(p.reader.recall()?.historyThroughSeq).toBeUndefined()
  await click('查看历史对话')
  expect(p.page).toHaveBeenCalledTimes(1)
  expect(records()).toHaveLength(7)
  expect(displayed()).toContain('原始 <img src=x>')
  expect(displayed()).toContain('<script>alert(1)</script>')
  expect(displayed()).toContain('已中断')
  expect(displayed()).toContain('结果待核对')
  expect(displayed()).toContain('已批准一次')
  expect(displayed()).not.toContain('公开压缩记录')
  const cards = main.querySelectorAll<HTMLElement>('[data-disclosure-row]')
  expect(cards).toHaveLength(5)
  await act(async () => {
    for (const card of cards) card.click()
  })
  for (const text of [
    '工具未确认',
    '已脱敏理由',
    '公开压缩记录',
    '原专家引用',
    'original-expert',
    'version-1',
    '报告 <a',
  ])
    expect(displayed()).toContain(text)
  for (const id of ['remote-binding', 'internal-artifact', 'digest'])
    expect(displayed()).not.toContain(id)
  expect(main.querySelector('input,img,script,iframe,a,form')).toBeNull()
  expect(
    Array.from(main.querySelectorAll('button'), (b) => b.textContent),
  ).toEqual(['返回目录', '刷新', '加载更多记录'])
  expect(p.page).toHaveBeenCalledTimes(1)
  await click('加载更多记录')
  expect(displayed()).toContain('最后一条')
  expect(p.page.mock.calls.map(([t, c]) => [t.throughSeq, c])).toEqual([
    [20, undefined],
    [20, 'opaque-1'],
  ])
  expect(p.reader.recall()).toMatchObject({
    threadId: 'first',
    throughSeq: 20,
    historyThroughSeq: 20,
  })
  const locator = JSON.stringify(p.reader.recall())
  for (const text of ['原始', 'opaque', '对话标题', '最后一条', 'activeTurnId'])
    expect(locator).not.toContain(text)
})

test('仅原专家线程的规范输入展示原版本与未裁剪文本，不解释普通用户的 JSON 或附加字段', async () => {
  const input = {
    expertId: 'research',
    expertRevision: '12345678-abcd-45ab-bccd-123456789012',
    text: '  原问题 <script>  ',
  }
  const original = JSON.stringify(input)
  const extra = JSON.stringify({ ...input, command: 'run' })
  const message = (text: string, n: number) =>
    entry(n, { type: 'user_message', content: [{ type: 'text', text }] })
  const page = {
    ...empty,
    items: [message(original, 1), message(extra, 2)],
  }
  const p = setup()
  p.page.mockResolvedValue(page)
  await p.open()
  expect(records()[0]?.textContent).toContain(original)
  await p.unmount()
  const expert = setup()
  const row = { ...thread, agentDefinitionId: EXPERT_TURN_AGENT }
  expert.list.mockResolvedValue({ scope, items: [row], nextCursor: null })
  expert.select.mockResolvedValue({ ...snapshot, thread: row })
  expert.page.mockResolvedValue(page)
  await expert.open()
  expect(records()[0]?.textContent).toContain(
    `research · 原版本 ${input.expertRevision}`,
  )
  expect(records()[0]?.textContent).toContain(input.text)
  expect(records()[0]?.textContent).not.toContain('expertId')
  expect(records()[1]?.textContent).toContain(extra)
  expect(main.querySelector('script')).toBeNull()
  expect(p.page).toHaveBeenCalledTimes(1)
  expect(expert.page).toHaveBeenCalledTimes(1)
})

test('重挂只读原窗口第一页，后来的快照不挤进原窗口，显式刷新采用最新核验的水位', async () => {
  const p = setup()
  await p.open()
  await click('加载更多记录')
  await p.unmount()
  p.select.mockResolvedValue({ ...snapshot, throughSeq: 28 })
  await p.mount()
  expect(displayed()).toContain('只读快照 20')
  expect(displayed()).toContain('有更新')
  expect(displayed()).not.toContain('最后一条')
  expect(p.page.mock.calls.at(-1)?.[1]).toBeUndefined()
  expect(p.page.mock.calls.at(-1)?.[0]).toMatchObject({
    throughSeq: 20,
    snapshot: { throughSeq: 28 },
  })
  await click('刷新')
  expect(displayed()).toContain('只读快照 28')
  expect(p.reader.recall()?.historyThroughSeq).toBe(28)
  await click('返回目录')
  expect(p.reader.recall()?.historyThroughSeq).toBeUndefined()
  await p.unmount()
  await p.mount()
  expect(displayed()).toBeUndefined()
  expect(p.page).toHaveBeenCalledTimes(4)
})

test('后页断线更新面板状态，支持原游标重试和加载防重，按读者最后位置恢复滚动', async () => {
  const p = setup()
  await p.open()
  p.page.mockRejectedValueOnce(new Error('private message'))
  await click('加载更多记录')
  expect(displayed()).toContain('未能读取下一页')
  expect(displayed()).not.toContain('private')
  expect(records()).toHaveLength(7)
  const pending = Promise.withResolvers<HistoryReadResult>()
  p.page.mockImplementationOnce(async (_t, _cursor, { reconnecting }) => {
    reconnecting()
    return pending.promise
  })
  const scroller = main.querySelector<HTMLElement>('.history-messages')
  const row = records()[0]
  assert(scroller && row)
  scroller.scrollTop = 50
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 120 }) as DOMRect
  let top = 10
  row.getBoundingClientRect = () => ({ top, bottom: top + 60 }) as DOMRect
  await act(async () => {
    const retry = button('重试下一页')
    retry.click()
    retry.click()
  })
  expect(displayed()).toContain('连接已断开')
  top = -10
  scroller.scrollTop = 70
  scroller.dispatchEvent(new window.Event('scroll'))
  top = 20
  await act(async () => pending.resolve(tail))
  expect(scroller.scrollTop).toBe(100)
  expect(p.page.mock.calls.map(([, cursor]) => cursor)).toEqual([
    undefined,
    'opaque-1',
    'opaque-1',
  ])
  expect(records()).toHaveLength(8)
})

test('首屏暂时失败不伪装成空会话，重试后空页与未完成文本明确区分', async () => {
  const p = setup()
  p.page.mockRejectedValueOnce(new Error('private failure'))
  await p.open()
  expect(displayed()).not.toContain('暂无对话记录')
  p.page.mockResolvedValueOnce(empty)
  await click('重试读取')
  expect(displayed()).toContain('暂无对话记录')
  p.page.mockResolvedValueOnce({
    ...empty,
    items: [
      entry(3, { type: 'assistant_message', status: 'in_progress', text: '' }),
    ],
  })
  await click('刷新')
  expect(displayed()).toContain('快照时尚未完成')
  expect(displayed()).toContain('暂无文本')
  expect(displayed()).not.toContain('暂无对话记录')
})

test('切换会话或退出立即释放视图，原请求及迟到的重连通知不能覆盖新会话', async () => {
  const p = setup()
  await p.open()
  const pending = Promise.withResolvers<HistoryReadResult>()
  p.page.mockReturnValueOnce(pending.promise)
  await click('加载更多记录')
  const options = p.page.mock.calls.at(-1)?.[2]
  assert(options)
  await click('返回目录')
  expect(options.signal.aborted).toBe(true)
  await p.choose(1)
  await click('查看历史对话')
  await act(async () => {
    options.reconnecting()
    pending.resolve(tail)
  })
  expect(displayed()).toContain('另一会话')
  expect(displayed()).not.toContain('原始')
  expect(displayed()).not.toContain('连接已断开')
  expect(displayed()).not.toContain('最后一条')
  expect(p.reader.recall()?.threadId).toBe('second')
  await p.unmount()
  expect(p.source.getSnapshot().history).toBeNull()
})

test('独立正文授权拒绝时撤下内容，元数据仍可返回。重挂不自动重试被拒正文', async () => {
  const p = setup()
  await p.open()
  p.page.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'history'))
  await click('加载更多记录')
  expect(displayed()).toContain('没有读取')
  expect(records()).toHaveLength(0)
  expect(p.reader.recall()?.historyThroughSeq).toBeUndefined()
  await p.unmount()
  await p.mount()
  expect(displayed()).toBeUndefined()
  expect(main.textContent).toContain('会话 ID')
  expect(p.page).toHaveBeenCalledTimes(2)
})

test('重新核对元数据被拒时同时撤下历史、目录和定位', async () => {
  const p = setup()
  await p.open()
  p.page.mockRejectedValueOnce(new ThreadDirectoryError('denied'))
  await click('加载更多记录')
  expect(main.textContent).toContain('没有读取原生会话')
  expect(main.textContent).not.toContain('对话标题')
  expect(p.reader.recall()).toBeUndefined()
  expect(records()).toHaveLength(0)
  expect(p.source.getSnapshot().items).toEqual([])
})

test('身份或会话失效时原目录、历史与页内定位同时清空', async () => {
  const p = setup()
  await p.open()
  p.page.mockRejectedValueOnce(new ThreadDirectoryError('changed'))
  await click('加载更多记录')
  expect(main.textContent).toContain('身份已变化')
  expect(main.textContent).not.toContain('对话标题')
  expect(p.reader.recall()).toBeUndefined()
  expect(records()).toHaveLength(0)
  expect(p.source.getSnapshot().selected).toBeNull()
})

test('错线程、错 Profile、边界漂移、跨页重复或乱序、游标环和未知载荷均不能拼接', async () => {
  const last = tail.items[0]
  const initial = first.items[0]
  assert(last && initial)
  const bad = [
    { ...tail, threadId: 'second' },
    { ...tail, profileId: 'foreign' },
    { ...tail, throughSeq: 21 },
    { ...tail, items: [{ ...last, itemId: initial.itemId }] },
    {
      ...tail,
      items: [
        entry(12, {
          type: 'assistant_message',
          status: 'completed',
          text: '错序',
        }),
      ],
    },
    { ...tail, nextCursor: 'opaque-1' },
    { ...empty, nextCursor: 'invalid' },
    {
      ...tail,
      items: [{ ...last, payload: { type: 'private' } }],
    } as unknown as HistoryReadResult,
  ]
  for (const page of bad) {
    const p = setup()
    await p.open()
    p.page.mockResolvedValueOnce(page)
    await click('加载更多记录')
    expect(main.textContent).toContain('不匹配')
    expect(records()).toHaveLength(0)
    expect(p.reader.recall()).toBeUndefined()
    await p.unmount()
  }
})

test('多观察者共享同一页并在最后卸载时撤回等待，过期结果不触发通知', async () => {
  const pending = Promise.withResolvers<HistoryReadResult>()
  const page = mock<ThreadHistoryReader['page']>(async () => pending.promise)
  const source = createThreadHistory(
    { page },
    target,
    mock(() => {}),
  )
  const seen = mock(() => {})
  const one = source.subscribe(seen)
  const two = source.subscribe(() => {})
  await Promise.resolve()
  expect(page).toHaveBeenCalledTimes(1)
  const opts = page.mock.calls[0]?.[2]
  assert(opts)
  one()
  one()
  expect(opts.signal.aborted).toBe(false)
  two()
  expect(opts.signal.aborted).toBe(true)
  const calls = seen.mock.calls.length
  opts.reconnecting()
  pending.resolve(first)
  await Bun.sleep(0)
  expect(seen).toHaveBeenCalledTimes(calls)
  expect(source.getSnapshot().items).toEqual([])
})

function watchPanel(
  watching = true,
  readTurn?: ThreadTurnRead,
  bindInterrupt?: BindThreadInterrupt,
) {
  let listener: ThreadHistoryObserver
  let connected: AbortController
  let latest = snapshot
  const confirm = mock(async () => latest)
  const page = mock<ThreadHistoryReader['page']>(
    async ({ throughSeq }, cursor) => ({
      ...(cursor ? tail : first),
      throughSeq,
    }),
  )
  function ready() {
    connected = new AbortController()
    listener.ready({
      watching,
      signal: connected.signal,
      page,
      confirm,
      ...(readTurn && { readTurn }),
      ...(bindInterrupt && { bindInterrupt }),
    })
  }
  let offline = () => {}
  const observe = mock<NonNullable<ThreadHistoryReader['observe']>>(
    async (_, signal, observer) => {
      listener = observer
      ready()
      await new Promise<void>((resolve, reject) => {
        offline = () => {
          connected.abort()
          observer.reconnecting()
          reject(new Error('已耗尽重连次数'))
        }
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    },
  )
  const panel = setup(observe)
  return {
    ...panel,
    observe,
    read: page,
    confirm,
    ready,
    get listener() {
      return listener
    },
    advance(seq: number) {
      latest = { ...snapshot, throughSeq: seq }
    },
    offline: () => offline(),
    disconnected() {
      connected.abort()
      listener.reconnecting()
    },
    async hint(seq: number) {
      latest = { ...snapshot, throughSeq: seq }
      await act(async () => listener.changed())
    },
  }
}

test('签名订阅与分页共用原连接，提交提示不能移动游标或混入未安装的快照', async () => {
  const p = watchPanel()
  await p.open()
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(displayed()).toContain('自动更新')
  expect(p.page).not.toHaveBeenCalled()
  await p.hint(23)
  expect(displayed()).toContain('有新记录')
  expect(p.reader.recall()?.historyThroughSeq).toBe(20)
  expect(p.read).toHaveBeenCalledTimes(1)
  await click('加载更多记录')
  expect(records()).toHaveLength(8)
  expect(p.read.mock.calls.at(-1)?.[0]).toMatchObject({
    throughSeq: 20,
    snapshot: { throughSeq: 23 },
  })
  expect(p.reader.recall()).toMatchObject({
    throughSeq: 23,
    historyThroughSeq: 20,
  })
  await click('查看更新')
  expect(p.select).toHaveBeenCalledTimes(1)
  expect(p.page).not.toHaveBeenCalled()
  expect(records()).toHaveLength(7)
  expect(displayed()).toContain('只读快照 23')
  expect(p.reader.recall()?.historyThroughSeq).toBe(23)
  expect(p.read.mock.calls.map(([t, c]) => [t.throughSeq, c])).toEqual([
    [20, undefined],
    [20, 'opaque-1'],
    [23, undefined],
  ])
  await p.unmount()
  expect(p.observe.mock.calls[0]?.[1].aborted).toBe(true)
  p.select.mockResolvedValueOnce({ ...snapshot, throughSeq: 23 })
  await p.mount()
  expect(p.observe).toHaveBeenCalledTimes(2)
  expect(displayed()).toContain('只读快照 23')
})

test('末尾跟随从首屏重建，后页未就绪时保留旧正文，突发提示合并复查一次', async () => {
  const p = watchPanel()
  await p.open()
  const scrollport = main.querySelector<HTMLElement>('.history-messages')
  assert(scrollport)
  Object.defineProperties(scrollport, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 300 },
    scrollTop: { value: 0, writable: true },
  })
  await click('加载更多记录')
  const next = Promise.withResolvers<HistoryReadResult>()
  p.read.mockResolvedValueOnce({
    ...first,
    throughSeq: 27,
    items: [
      entry(3, {
        type: 'assistant_message',
        text: '同一 Item 更新',
        status: 'completed',
      }),
    ],
  })
  p.read.mockReturnValueOnce(next.promise)
  await p.hint(27)
  expect(p.read).toHaveBeenCalledTimes(4)
  expect(displayed()).toContain('原始')
  expect(displayed()).not.toContain('同一 Item 更新')
  expect(displayed()).toContain('只读快照 20')
  await act(async () => {
    for (let i = 0; i < 12; i++) p.listener.changed()
    next.resolve({ ...tail, throughSeq: 27 })
  })
  expect(p.confirm).toHaveBeenCalledTimes(4)
  expect(p.read).toHaveBeenCalledTimes(4)
  expect(p.reader.recall()?.historyThroughSeq).toBe(27)
  expect(displayed()).toContain('同一 Item 更新')
  expect(displayed()).not.toContain('原始')
  expect(displayed()).not.toContain('有新记录')
  expect(records()).toHaveLength(2)
})

test('上滚阅读保留锚点，回到底部后跟随；在途上滚放弃自动换窗', async () => {
  const p = watchPanel()
  p.read.mockResolvedValueOnce(tail)
  await p.open()
  const el = main.querySelector<HTMLElement>('.history-messages')
  assert(el)
  Object.defineProperties(el, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 400 },
    scrollTop: { value: 300, writable: true },
  })
  const scroll = (top: number) => {
    el.scrollTop = top
    el.dispatchEvent(new window.Event('scroll'))
  }
  scroll(180)
  scroll(50)
  await p.hint(25)
  expect(p.read).toHaveBeenCalledTimes(1)
  expect(el.scrollTop).toBe(50)
  expect(displayed()).toContain('有新记录')
  scroll(300)
  const later = Promise.withResolvers<HistoryReadResult>()
  p.read.mockReturnValueOnce(later.promise)
  await p.hint(26)
  scroll(120)
  await act(async () => later.resolve({ ...empty, throughSeq: 26 }))
  expect(el.scrollTop).toBe(120)
  expect(displayed()).toContain('最后一条')
  scroll(300)
  p.read.mockResolvedValueOnce({ ...empty, throughSeq: 28 })
  await p.hint(28)
  expect(el.scrollTop).toBe(400)
  expect(displayed()).toContain('只读快照 28')
  expect(displayed()).not.toContain('最后一条')
})

test('自动回读预算不足不截短旧窗口，失败不前推已安装的水位', async () => {
  const p = watchPanel()
  p.read.mockResolvedValueOnce(tail)
  await p.open()
  p.read.mockResolvedValueOnce({ ...first, throughSeq: 30 })
  p.read.mockResolvedValueOnce({
    ...tail,
    throughSeq: 30,
    nextCursor: 'too-far',
  })
  await p.hint(30)
  expect(p.read).toHaveBeenCalledTimes(3)
  expect(p.reader.recall()?.historyThroughSeq).toBe(20)
  expect(displayed()).toContain('最后一条')
  expect(records()).toHaveLength(1)
  p.read.mockRejectedValueOnce(new Error('hidden'))
  await p.hint(31)
  expect(displayed()).toContain('未能核对')
  expect(displayed()).not.toContain('hidden')
  expect(displayed()).toContain('只读快照 20')
  await click('查看更新')
  expect(p.reader.recall()?.historyThroughSeq).toBe(31)
})

test('重连先复核原会话，续原窗口同一页，过期交付及已卸载监听不能替换新视图', async () => {
  const p = watchPanel()
  await p.open()
  const late = Promise.withResolvers<HistoryReadResult>()
  p.read.mockReturnValueOnce(late.promise)
  await click('加载更多记录')
  const pending = p.read.mock.calls.at(-1)
  await act(async () => p.disconnected())
  expect(pending?.[2].signal.aborted).toBe(true)
  expect(displayed()).toContain('连接已断开')
  p.advance(28)
  await act(async () => p.ready())
  expect(p.read.mock.calls.at(-1)?.[1]).toBe('opaque-1')
  expect(p.read.mock.calls.at(-1)?.[0].throughSeq).toBe(20)
  await act(async () => late.resolve({ ...empty, throughSeq: 99 }))
  expect(records()).toHaveLength(8)
  const obsolete = p.listener
  await p.unmount()
  await p.mount()
  await act(async () => {
    obsolete.unavailable()
    obsolete.changed()
  })
  expect(displayed()).toContain('原始')
  expect(p.read).toHaveBeenCalledTimes(4)
})

test('观察失效立即清理定位、目录和全部正文，断开正在重建的旧代', async () => {
  const p = watchPanel()
  p.read.mockResolvedValueOnce(tail)
  await p.open()
  const late = Promise.withResolvers<HistoryReadResult>()
  p.read.mockReturnValueOnce(late.promise)
  await p.hint(22)
  await act(async () => p.listener.unavailable())
  expect(p.observe.mock.calls[0]?.[1].aborted).toBe(true)
  expect(p.read.mock.calls.at(-1)?.[2].signal.aborted).toBe(true)
  expect(p.reader.recall()).toBeUndefined()
  expect(records()).toHaveLength(0)
  await act(async () => late.resolve({ ...tail, throughSeq: 22 }))
  expect(main.textContent).not.toContain('最后一条')
  expect(p.source.getSnapshot().items).toEqual([])
})

test('不支持观察的旧 Host 只手动刷新，不为正文另开连接', async () => {
  const p = watchPanel(false)
  await p.open()
  await p.hint(25)
  expect(displayed()).toContain('手动刷新')
  expect(p.confirm).toHaveBeenCalledTimes(1)
  await click('刷新')
  expect(displayed()).toContain('只读快照 25')
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(p.page).not.toHaveBeenCalled()
})

test('重连耗尽后只点一次查看更新便打开最新窗口，不续旧页也不另取短连接', async () => {
  const p = watchPanel()
  await p.open()
  await p.hint(26)
  await act(async () => p.offline())
  expect(displayed()).toContain('自动更新已暂停')
  expect(p.reader.recall()?.historyThroughSeq).toBe(20)
  p.advance(29)
  await click('查看更新')
  expect(displayed()).toContain('只读快照 29')
  expect(displayed()).not.toContain('自动更新已暂停')
  expect(p.reader.recall()?.historyThroughSeq).toBe(29)
  expect(p.read.mock.calls.map(([t, c]) => [t.throughSeq, c])).toEqual([
    [20, undefined],
    [29, undefined],
  ])
  expect(p.observe).toHaveBeenCalledTimes(2)
  expect(p.page).not.toHaveBeenCalled()
})

test('旧 Host 重连后重新核验原水位正文，只有元数据权限时撤下原内容', async () => {
  const p = watchPanel(false)
  await p.open()
  await click('加载更多记录')
  expect(records()).toHaveLength(8)
  await act(async () => p.disconnected())
  p.advance(32)
  const check = Promise.withResolvers<HistoryReadResult>()
  p.read.mockReturnValueOnce(check.promise)
  await act(async () => p.ready())
  expect(records()).toHaveLength(0)
  expect(p.read.mock.calls.at(-1)?.[0]).toMatchObject({
    throughSeq: 20,
    snapshot: { throughSeq: 32 },
  })
  expect(p.read.mock.calls.at(-1)?.[1]).toBeUndefined()
  await act(async () =>
    check.reject(new ThreadDirectoryError('denied', 'history')),
  )
  expect(records()).toHaveLength(0)
  expect(displayed()).toContain('没有读取')
  expect(p.reader.recall()?.historyThroughSeq).toBeUndefined()
  expect(p.source.getSnapshot().selected?.thread.threadId).toBe('first')
})

test('同轮公开 Item 共用展开；当前终态和撤权不改动固定旧页、续页游标或正文授权', async () => {
  const result = {
    threadId: 'first',
    turnId: 'turn',
    throughSeq: 22,
    acceptedSeq: 2,
    status: 'completed',
    createdAt: 1,
    startedAt: 2,
    completedAt: 3,
  } as const
  const read = mock<ThreadTurnRead>(async () => result)
  const p = watchPanel(true, read)
  await p.open()
  expect(read).not.toHaveBeenCalled()
  const locate = () =>
    main.querySelector<HTMLElement>(
      'article .thread-turn [data-disclosure-row]',
    )
  const row = locate()
  assert(row)
  expect(main.querySelectorAll('.thread-turn')).toHaveLength(1)
  await act(async () => row.click())
  expect(read.mock.calls[0]?.[0]).toEqual({
    threadId: 'first',
    turnId: 'turn',
    throughSeq: 20,
  })
  expect(displayed()).toContain('当前核验水位 22')
  expect(displayed()).toContain('只读快照 20')
  expect(p.read).toHaveBeenCalledTimes(1)
  await p.hint(22)
  expect(displayed()).toContain('有新记录')
  await click('加载更多记录')
  expect(p.read.mock.calls.at(-1)?.[0].throughSeq).toBe(20)
  expect(p.read.mock.calls.at(-1)?.[1]).toBe('opaque-1')
  expect(main.querySelectorAll('.thread-turn')).toHaveLength(1)
  expect(locate()?.getAttribute('aria-expanded')).toBe('true')
  expect(displayed()).toContain('最后一条')
  read.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'turn'))
  await click('刷新执行状态')
  expect(displayed()).toContain('无执行状态读取权限')
  expect(displayed()).not.toContain('当前核验水位')
  expect(displayed()).toContain('只读快照 20')
  expect(displayed()).toContain('最后一条')
  expect(p.reader.recall()?.historyThroughSeq).toBe(20)
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(p.page).not.toHaveBeenCalled()
})

function controlledHistory(withApproval = false) {
  const original: ThreadTurnView = {
    threadId: thread.threadId,
    turnId: 'turn',
    acceptedSeq: 2,
    throughSeq: 20,
    status: 'running',
    createdAt: 1,
    startedAt: 2,
    completedAt: null,
  }
  const read = mock<ThreadTurnRead>(async () => original)
  const stopped = mock((_id: string) => {})
  const respond = mock<BrowserApprovalPrompt['respond']>(async (decision) => ({
    status: 'recorded',
    receipt: { decision, decidedSeq: 22 },
  }))
  const bind = mock<BindThreadInterrupt>(({ turn, signal, recheck }) => {
    const controls = createTurnInterrupt()
    const approval = createBrowserTurnApproval()
    const { turnId } = turn
    if (withApproval && turn.status === 'running') {
      approval.present(
        {
          key: 'browser-approval',
          turnId,
          reason: '读取原文档',
          argumentsSummary: '仅此次网页摘要',
          resourceScopeSummary: '原标签页',
          expiresAt: Date.now() + 60_000,
          respond,
        },
        signal,
        () => {},
      )
      signal.addEventListener('abort', () => approval.reset(), { once: true })
    }
    if (turn.status === 'running')
      controls.present(
        {
          key: turnId,
          turnId,
          checkedAttemptId: undefined,
          async stop() {
            const current = await recheck(signal)
            if (current.status !== 'running') return 'unavailable'
            stopped(current.turnId)
            return 'accepted'
          },
        },
        signal,
      )
    signal.addEventListener('abort', () => controls.reset(), { once: true })
    return {
      source: controls.source,
      ...(withApproval && { approval: approval.source }),
      update(next) {
        if (next?.status !== 'running') controls.reset()
      },
    }
  })
  const panel = watchPanel(true, read, bind)
  panel.confirm.mockResolvedValue({ ...snapshot, activeTurnId: 'turn' })
  async function expand() {
    const row = main.querySelector<HTMLElement>(
      'article .thread-turn [data-disclosure-row]',
    )
    assert(row)
    await act(async () => row.click())
  }
  return {
    ...panel,
    original,
    run: panel.read,
    bind,
    readTurn: read,
    stopped,
    respond,
    expand,
  }
}

test('Shell 停止只在原轮末项展开一次，旧水位续页和滚动位置不被核对推进', async () => {
  const p = controlledHistory()
  await p.open()
  expect(p.bind).not.toHaveBeenCalled()
  await p.expand()
  expect(main.querySelectorAll('.thread-turn .turn-interrupt')).toHaveLength(1)
  expect(p.bind).toHaveBeenCalledTimes(1)
  const scroller = main.querySelector<HTMLElement>('.history-messages')
  assert(scroller)
  scroller.scrollTop = 36
  const prior = button('取消本次摘要')
  const descriptions = prior
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => main.ownerDocument.getElementById(id)?.textContent)
  expect(descriptions).toEqual(['网页摘要', '执行 ID turn'])
  expect(main.querySelector('.turn-interrupt small')).toBeNull()
  await act(async () => {
    prior.click()
    prior.click()
  })
  expect(p.stopped.mock.calls).toEqual([['turn']])
  expect(p.readTurn).toHaveBeenCalledTimes(2)
  expect(p.run).toHaveBeenCalledTimes(1)
  expect(scroller.scrollTop).toBe(36)
  expect(displayed()).toContain('运行中')
  p.confirm.mockResolvedValue({ ...snapshot, throughSeq: 24 })
  p.readTurn.mockResolvedValue({
    ...p.original,
    throughSeq: 24,
    status: 'cancelled',
    completedAt: 31,
  })
  await p.hint(24)
  expect(displayed()).toContain('已取消')
  expect(displayed()).toContain('只读快照 20')
  expect(displayed()).toContain('有新记录')
  expect(scroller.scrollTop).toBe(36)
  await click('加载更多记录')
  expect(p.run.mock.calls.at(-1)?.[0].throughSeq).toBe(20)
  expect(p.run.mock.calls.at(-1)?.[1]).toBe('opaque-1')
  expect(displayed()).toContain('最后一条')
  expect(main.querySelectorAll('.thread-turn')).toHaveLength(1)
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(p.reader.recall()?.historyThroughSeq).toBe(20)
  expect(p.stopped).toHaveBeenCalledTimes(1)
})

test('收起、断线、重挂和状态撤权释放旧操作，过期按钮与迟到预检不能触发停止', async () => {
  const p = controlledHistory()
  await p.open()
  await p.expand()
  const first = button('取消本次摘要')
  await p.expand()
  expect(p.bind.mock.calls[0]?.[0].signal.aborted).toBe(true)
  await p.expand()
  const late = Promise.withResolvers<ThreadTurnView>()
  p.readTurn.mockReturnValueOnce(late.promise)
  await click('取消本次摘要')
  await act(async () => {
    p.disconnected()
    late.resolve(p.original)
  })
  expect(p.bind.mock.calls[1]?.[0].signal.aborted).toBe(true)
  expect(main.querySelector('.turn-interrupt')).toBeNull()
  await act(async () => p.ready())
  expect(button('取消本次摘要')).not.toBe(first)
  for (let i = 0; i < 4; i++) {
    await p.unmount()
    expect(p.bind.mock.calls.at(-1)?.[0].signal.aborted).toBe(true)
    await p.mount()
    expect(main.querySelectorAll('.turn-interrupt')).toHaveLength(1)
  }
  p.readTurn.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'turn'))
  await click('刷新执行状态')
  expect(main.querySelector('.turn-interrupt')).toBeNull()
  expect(p.bind.mock.calls.at(-1)?.[0].signal.aborted).toBe(true)
  expect(displayed()).toContain('无执行状态读取权限')
  expect(displayed()).toContain('只读快照 20')
  await act(async () => first.click())
  expect(p.stopped).not.toHaveBeenCalled()
})

test.each(['批准一次', '拒绝'] as const)(
  '历史正文只有原执行的展开行允许%s，回执不替换固定窗口或执行状态',
  async (label) => {
    const p = controlledHistory(true)
    await p.open()
    expect(main.querySelector('.browser-turn-approval')).toBeNull()
    await p.expand()
    expect(
      main.querySelectorAll('.thread-turn .browser-turn-approval'),
    ).toHaveLength(1)
    const scroller = main.querySelector<HTMLElement>('.history-messages')
    assert(scroller)
    scroller.scrollTop = 37
    const chosen = button(label)
    const opposite = button(label === '拒绝' ? '批准一次' : '拒绝')
    const details = chosen
      .getAttribute('aria-describedby')
      ?.split(' ')
      .map((id) => main.ownerDocument.getElementById(id)?.textContent)
    expect(details?.[0]).toContain('原标签页')
    expect(details?.[1]).toBe('执行 ID turn')
    await act(async () => {
      chosen.click()
      opposite.click()
      chosen.click()
    })
    expect(p.respond).toHaveBeenCalledTimes(1)
    expect(p.respond.mock.calls[0]?.[0]).toBe(
      label === '拒绝' ? 'reject' : 'approve_once',
    )
    expect(p.stopped).not.toHaveBeenCalled()
    expect(displayed()).toContain('审批记录序号 22')
    expect(displayed()).toContain('运行中')
    expect(main.querySelector('.browser-approval-actions')).toBeNull()
    expect(p.run).toHaveBeenCalledTimes(1)
    p.confirm.mockResolvedValue({ ...snapshot, throughSeq: 24 })
    p.readTurn.mockResolvedValue({
      ...p.original,
      throughSeq: 24,
      status: 'completed',
      completedAt: 30,
    })
    await p.hint(24)
    expect(displayed()).toContain('已完成')
    expect(displayed()).toContain('只读快照 20')
    expect(displayed()).toContain('有新记录')
    expect(scroller.scrollTop).toBe(37)
    await click('加载更多记录')
    expect(p.run.mock.calls.at(-1)?.[0].throughSeq).toBe(20)
    expect(p.run.mock.calls.at(-1)?.[1]).toBe('opaque-1')
    expect(p.reader.recall()?.historyThroughSeq).toBe(20)
    expect(p.observe).toHaveBeenCalledTimes(1)
    expect(p.respond).toHaveBeenCalledTimes(1)
  },
)

test('断线、重复重挂和执行状态撤权清除原审批详情，卸载不答复也不停止', async () => {
  const p = controlledHistory(true)
  await p.open()
  await p.expand()
  const prior = button('批准一次')
  await act(async () => p.disconnected())
  expect(main.querySelector('.browser-turn-approval')).toBeNull()
  await act(async () => p.ready())
  expect(button('批准一次')).not.toBe(prior)
  for (let i = 0; i < 4; i++) {
    await p.unmount()
    expect(p.bind.mock.calls.at(-1)?.[0].signal.aborted).toBe(true)
    await p.mount()
    expect(main.querySelectorAll('.browser-approval-actions')).toHaveLength(1)
  }
  p.readTurn.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'turn'))
  await click('刷新执行状态')
  expect(main.querySelector('.browser-turn-approval')).toBeNull()
  expect(displayed()).not.toContain('原标签页')
  expect(displayed()).toContain('无执行状态读取权限')
  await act(async () => prior.click())
  expect(p.respond).not.toHaveBeenCalled()
  expect(p.stopped).not.toHaveBeenCalled()
})
