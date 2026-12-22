import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createThreadDirectory,
  ThreadDirectoryError,
  type ThreadDirectoryObserver,
  type ThreadDirectoryReader,
  ThreadListPanel,
} from '../src/thread-history'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, element) => {
  root = renderer
  main = element
})
const scope = { profileId: 'a', subjectId: 'user', hostEpoch: 'epoch' }
function row(threadId: string, title = threadId): Thread {
  return {
    threadId,
    title,
    profileId: 'a',
    createdAt: 5,
    updatedAt: 10,
    archived: false,
    driver: 'native-loop',
    agentDefinitionId: 'orchestrator',
    origin: { type: 'root' },
  }
}
const one = row('a', '<img src=x>Report')
const two = row('b', '分析')
const three = row('c', '')
const first = { scope, items: [one, two], nextCursor: 'cursor' }
const second = { scope, items: [three], nextCursor: null }
const archive = { ...row('archived', '已存档'), archived: true }
const snapshot = (thread: Thread, throughSeq = 3): ThreadSnapshot => ({
  thread,
  throughSeq,
  activeTurnId: null,
})
type Locator = ReturnType<ThreadDirectoryReader['recall']>

function setup() {
  let saved: Locator
  const page = mock<ThreadDirectoryReader['page']>(async (params) =>
    params.archived
      ? { scope, items: [archive], nextCursor: null }
      : params.cursor
        ? second
        : first,
  )
  const select = mock<ThreadDirectoryReader['select']>(async (target) => {
    const selected = [one, two, three, archive].find(
      (item) => item.threadId === target.threadId,
    )
    assert(selected)
    return snapshot(selected)
  })
  const remember = mock((value: Locator) => {
    saved = value
  })
  const reader = { page, select, recall: () => saved, remember }
  const source = createThreadDirectory(reader)
  return {
    reader,
    source,
    select,
    page,
    remember,
    mount: (current = source) =>
      act(async () =>
        root.render(
          <StrictMode>
            <ThreadListPanel source={current} />
          </StrictMode>,
        ),
      ),
    unmount: () => act(async () => root.render(null)),
  }
}
function button(label: string) {
  const result = Array.from(main.querySelectorAll('button')).find(
    (node) =>
      node.textContent === label || node.getAttribute('aria-label') === label,
  )
  assert(result, label)
  return result
}
const rows = () =>
  Array.from(main.querySelectorAll<HTMLButtonElement>('li button'))
function item(index: number) {
  const node = rows()[index]
  assert(node)
  return node
}
const click = (label: string) => act(async () => button(label).click())
const choose = (index: number) => act(async () => item(index).click())
const detail = () =>
  main.querySelector('[aria-label="已选原生会话"]')?.textContent
const input = (value: string) =>
  act(async () => {
    const element = main.querySelector('input')
    assert(element)
    element.value = value
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  })

test('首次加载与空列表区分，StrictMode 和多订阅者共用一次读取，重复刷新防重', async () => {
  const p = setup()
  const wait = Promise.withResolvers<typeof first>()
  p.page.mockImplementationOnce(async () => wait.promise)
  await p.mount()
  expect(main.textContent).toContain('正在读取')
  expect(main.textContent).not.toContain('暂无原生会话')
  const release = p.source.subscribe(() => {})
  p.source.refresh()
  expect(p.page).toHaveBeenCalledTimes(1)
  await act(async () => {
    wait.resolve({ ...first, items: [] })
  })
  release()
  release()
  expect(main.textContent).not.toContain('暂无原生会话')
  await click('加载更多')
  expect(rows()).toHaveLength(1)
  p.page.mockResolvedValueOnce({ scope, items: [], nextCursor: null })
  await act(async () => {
    p.source.refresh()
    p.source.refresh()
  })
  expect(main.textContent).toContain('暂无原生会话')
  expect(p.page).toHaveBeenCalledTimes(3)
  expect(p.select).not.toHaveBeenCalled()
  const completed = p.page.mock.calls[0]?.[1]
  assert(completed)
  await act(async () => completed.reconnecting())
  expect(p.source.getSnapshot().reconnecting).toBe(false)
})

test('已加载标题在本地筛选，原文没有可执行语义，翻页按照原游标且只选择当前列表行', async () => {
  const p = setup()
  await p.mount()
  expect(rows()).toHaveLength(2)
  expect(main.querySelector('img')).toBeNull()
  await input(' repORT ')
  expect(rows()).toHaveLength(1)
  expect(item(0).textContent).toContain(one.title)
  await input('分析')
  expect(item(0).textContent).toContain(two.title)
  expect(p.page).toHaveBeenCalledTimes(1)
  await input('')
  await act(async () => {
    p.source.more()
    p.source.more()
  })
  expect(rows()).toHaveLength(3)
  expect(p.page.mock.calls.map(([params]) => params)).toEqual([
    { archived: false },
    { archived: false, scope, cursor: 'cursor' },
  ])
  expect(p.select).not.toHaveBeenCalled()
  const directory = main.querySelector<HTMLElement>('.thread-directory')
  assert(directory)
  directory.scrollTop = 1400
  await choose(2)
  expect(directory.scrollTop).toBe(0)
  expect(item(2).getAttribute('aria-pressed')).toBe('true')
  expect(detail()).toContain('暂无活动任务')
  expect(detail()).not.toContain('完成')
  expect(detail()).toContain('快照版本 3')
  expect(p.reader.recall()).toEqual({
    scope,
    threadId: 'c',
    archived: false,
    createdAt: 5,
    updatedAt: 10,
    throughSeq: 3,
    driver: 'native-loop',
    agentDefinitionId: 'orchestrator',
  })
  await click('已归档')
  expect(rows()).toHaveLength(1)
  expect(p.reader.recall()).toBeUndefined()
  expect(detail()).toBeUndefined()
  const stale = p.select.mock.calls.length
  p.source.choose(one)
  expect(p.select).toHaveBeenCalledTimes(stale)
  await choose(0)
  expect(detail()).toContain('已归档')
  await click('最近')
  expect(detail()).toBeUndefined()
  expect(rows()).toHaveLength(2)
})

test('第二页失败保留已验证行和选择，重试原游标，重复游标、倒序错误和重复身份均停止合并', async () => {
  const p = setup()
  await p.mount()
  await choose(1)
  p.page.mockRejectedValueOnce(new Error('private'))
  await click('加载更多')
  expect(rows()).toHaveLength(2)
  expect(detail()).toContain(two.title)
  expect(main.textContent).not.toContain('private')
  const directory = main.querySelector<HTMLElement>('.thread-directory')
  assert(directory)
  directory.scrollTop = 850
  await click('重试下一页')
  expect(directory.scrollTop).toBe(850)
  expect(p.page.mock.calls[2]?.[0]).toEqual(p.page.mock.calls[1]?.[0])
  expect(rows()).toHaveLength(3)
  for (const invalid of [
    { ...second, nextCursor: 'cursor' },
    { ...second, items: [two] },
    { ...second, items: [{ ...three, updatedAt: 11 }] },
  ]) {
    await click('刷新原生会话')
    p.page.mockResolvedValueOnce(invalid)
    await click('加载更多')
    expect(rows()).toHaveLength(0)
    expect(main.textContent).toContain('不匹配')
    expect(p.reader.recall()).toBeUndefined()
  }
})

test('选择切换撤销等待，早先快照、迟到重连回调和旧分页不得替换新的选中行', async () => {
  const p = setup()
  await p.mount()
  const pending = Promise.withResolvers<ThreadSnapshot>()
  p.select.mockImplementationOnce(async (_, options) => {
    options.reconnecting()
    return pending.promise
  })
  await choose(0)
  expect(main.textContent).toContain('正在重新核对')
  const options = p.select.mock.calls[0]?.[1]
  assert(options)
  p.select.mockResolvedValueOnce({
    ...snapshot(two, 7),
    activeTurnId: 'active',
  })
  await choose(1)
  expect(options.signal.aborted).toBe(true)
  expect(detail()).toContain('有活动任务')
  await act(async () => {
    pending.resolve(snapshot(one, 33))
    options.reconnecting()
  })
  expect(detail()).toContain(two.title)
  expect(detail()).toContain('快照版本 7')
  expect(main.textContent).not.toContain('正在重新核对')
  const more = Promise.withResolvers<typeof second>()
  p.page.mockImplementationOnce(async () => more.promise)
  await click('加载更多')
  await click('已归档')
  await act(async () => {
    more.resolve(second)
  })
  expect(p.page.mock.calls[1]?.[1].signal.aborted).toBe(true)
  expect(rows()).toHaveLength(1)
  expect(item(0).textContent).toContain(archive.title)
})

test('反复卸载重挂只按原定位重新核对，不扫描旧分页，身份或权限变化后清空全部元数据', async () => {
  const p = setup()
  await p.mount()
  await click('加载更多')
  await choose(2)
  for (let i = 0; i < 3; i++) {
    await p.unmount()
    expect(p.source.getSnapshot().items).toEqual([])
    p.select.mockResolvedValueOnce(
      snapshot({ ...three, title: '重新核对' }, 8 + i),
    )
    await p.mount(createThreadDirectory(p.reader))
    expect(rows()).toHaveLength(2)
    expect(detail()).toContain('重新核对')
    expect(p.page.mock.calls.at(-1)?.[0]).toEqual({ archived: false, scope })
    expect(p.select.mock.calls.at(-1)?.[0].threadId).toBe('c')
  }
  expect(p.select).toHaveBeenCalledTimes(4)
  for (const reason of ['changed', 'denied', 'stale', 'unsupported'] as const) {
    p.select.mockRejectedValueOnce(new ThreadDirectoryError(reason))
    await choose(1)
    expect(rows()).toHaveLength(0)
    expect(detail()).toBeUndefined()
    expect(p.reader.recall()).toBeUndefined()
    await click('刷新原生会话')
    expect(rows()).toHaveLength(2)
  }
})

test('晚到的旧页无法回填重挂后的列表，卸载期间不保留状态或接管迟到快照', async () => {
  const p = setup()
  const firstPage = Promise.withResolvers<typeof first>()
  p.page.mockImplementationOnce(async () => firstPage.promise)
  await p.mount()
  await p.unmount()
  await p.mount()
  await act(async () => {
    firstPage.resolve({ ...first, items: [row('old')] })
  })
  expect(p.page.mock.calls[0]?.[1].signal.aborted).toBe(true)
  expect(rows()).toHaveLength(2)
  const late = Promise.withResolvers<ThreadSnapshot>()
  p.select.mockImplementationOnce(async () => late.promise)
  await choose(0)
  await p.unmount()
  await act(async () => late.resolve(snapshot(one)))
  expect(p.reader.recall()).toBeUndefined()
  expect(p.source.getSnapshot().selected).toBeNull()
  expect(p.select.mock.calls[0]?.[1].signal.aborted).toBe(true)
})

test('重挂首屏失败后可按原定位刷新，列表核对更新时间及原始身份，避免回退到旧快照', async () => {
  const p = setup()
  await p.mount()
  await choose(0)
  await p.unmount()
  p.page.mockRejectedValueOnce(new Error('offline'))
  await p.mount()
  expect(main.textContent).toContain('暂时无法读取')
  expect(detail()).toBeUndefined()
  expect(p.reader.recall()?.threadId).toBe('a')
  const updated = { ...one, updatedAt: 20, title: '重命名' }
  p.page.mockResolvedValueOnce({ ...first, items: [updated, two] })
  p.select.mockResolvedValueOnce(snapshot(updated, 6))
  await click('刷新原生会话')
  expect(p.select.mock.calls.at(-1)?.[0]).toMatchObject({
    throughSeq: 3,
    updatedAt: 20,
  })
  expect(detail()).toContain('重命名')
  await click('刷新原生会话')
  expect(p.select).toHaveBeenCalledTimes(2)
  expect(p.reader.recall()).toBeUndefined()
  expect(rows()).toHaveLength(0)
  expect(main.textContent).toContain('会话信息不匹配')
})

test('旧 Profile 恢复被拒后不续原页、不自动选择，显式刷新只加载新目录', async () => {
  const p = setup()
  await p.mount()
  await choose(0)
  await input('report')
  p.page.mockRejectedValueOnce(new ThreadDirectoryError('changed'))
  await click('加载更多')
  expect(p.reader.recall()).toBeUndefined()
  expect(main.querySelector('input')?.value).toBe('')
  expect(detail()).toBeUndefined()
  expect(rows()).toHaveLength(0)
  p.page.mockResolvedValueOnce({
    scope: { ...scope, profileId: 'b' },
    items: [{ ...one, profileId: 'b', title: '新目录' }],
    nextCursor: null,
  })
  await click('刷新原生会话')
  expect(p.page.mock.calls.at(-1)?.[0]).toEqual({ archived: false })
  expect(item(0).textContent).toContain('新目录')
  expect(p.select).toHaveBeenCalledTimes(1)
  expect(detail()).toBeUndefined()
})

function watchingDirectory(watching = true) {
  const p = setup()
  let observer: ThreadDirectoryObserver
  let socket: AbortController
  let lifetime: AbortSignal
  const ready = (identity = scope) => {
    socket = new AbortController()
    observer.ready({
      scope: identity,
      watching,
      signal: AbortSignal.any([socket.signal, lifetime]),
      page: p.page,
      select: p.select,
    })
  }
  const observe = mock<NonNullable<ThreadDirectoryReader['observe']>>(
    async (_, signal, current) => {
      observer = current
      lifetime = signal
      ready()
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
    },
  )
  const unrelated = mock(async () => {
    throw new Error('不应另开短连接')
  })
  const source = createThreadDirectory({
    ...p.reader,
    observe,
    page: unrelated,
    select: unrelated,
  })
  return {
    ...p,
    source,
    observe,
    unrelated,
    mount: () => p.mount(source),
    hints: () => observer,
    ping: () => act(async () => observer.changed()),
    signal: () => lifetime,
    disconnect() {
      socket.abort()
      observer.reconnecting()
    },
    ready,
  }
}

test('一个目录连接跟随新会话和原选择的活动状态，不按首行自动换选，最后卸载释放监听', async () => {
  const p = watchingDirectory()
  await p.mount()
  const remove = p.source.subscribe(() => {})
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(main.textContent).toContain('自动更新')
  await choose(1)
  const active = { ...two, updatedAt: 24 }
  p.page.mockResolvedValueOnce({
    ...first,
    items: [{ ...row('new'), updatedAt: 25 }, active],
  })
  p.select.mockResolvedValueOnce({
    ...snapshot(active, 8),
    activeTurnId: 'turn-running',
  })
  await p.ping()
  expect(item(0).title).toBe('new')
  expect(detail()).toContain('有活动任务')
  expect(p.select.mock.calls.at(-1)?.[0]).toMatchObject({
    threadId: 'b',
    updatedAt: 24,
    throughSeq: 3,
  })
  p.page.mockResolvedValueOnce({
    ...first,
    items: [{ ...row('later'), updatedAt: 26 }, one],
  })
  p.select.mockResolvedValueOnce(snapshot(active, 11))
  await p.ping()
  expect(detail()).toContain('暂无活动任务')
  expect(detail()).toContain('快照版本 11')
  expect(p.source.getSnapshot().selected?.thread.threadId).toBe('b')
  expect(p.reader.recall()).toMatchObject({ threadId: 'b', throughSeq: 11 })
  expect(p.unrelated).not.toHaveBeenCalled()
  await p.unmount()
  expect(p.signal().aborted).toBe(false)
  remove()
  expect(p.signal().aborted).toBe(true)
  expect(p.source.getSnapshot().items).toEqual([])
})

test('翻页时的提交废弃旧响应，重建期间的连续提示只补查一次，目录不混用游标', async () => {
  const p = watchingDirectory()
  await p.mount()
  const old = Promise.withResolvers<typeof second>()
  const superseded = Promise.withResolvers<typeof first>()
  p.page.mockImplementationOnce(() => old.promise)
  p.page.mockImplementationOnce(() => superseded.promise)
  await click('加载更多')
  await p.ping()
  await p.ping()
  expect(p.page).toHaveBeenCalledTimes(2)
  await act(async () => old.resolve({ ...second, items: [row('discard')] }))
  expect(p.page).toHaveBeenCalledTimes(3)
  expect(p.source.getSnapshot().items).toEqual(first.items)
  await p.ping()
  await p.ping()
  p.page.mockResolvedValueOnce({
    ...first,
    items: [{ ...row('new'), updatedAt: 21 }, one],
    nextCursor: 'new-cursor',
  })
  await act(async () =>
    superseded.resolve({ ...first, items: [row('obsolete')] }),
  )
  expect(p.page).toHaveBeenCalledTimes(4)
  expect(p.source.getSnapshot().items.map((r) => r.threadId)).toEqual([
    'new',
    'a',
  ])
  await click('加载更多')
  expect(p.page.mock.calls.map(([params]) => params.cursor)).toEqual([
    undefined,
    'cursor',
    undefined,
    undefined,
    'new-cursor',
  ])
  expect(p.source.getSnapshot().items.map((r) => r.threadId)).toEqual([
    'new',
    'a',
    'c',
  ])
})

test('多页目录从新首页独立重建，后页未完成时不发布，阅读中保留列表和滚动锚点', async () => {
  const p = watchingDirectory()
  await p.mount()
  await click('加载更多')
  await choose(1)
  const list = main.querySelector<HTMLElement>('.thread-directory')
  assert(list)
  const tail = Promise.withResolvers<typeof second>()
  p.page.mockResolvedValueOnce({
    ...first,
    items: [{ ...row('new'), updatedAt: 30 }, one],
    nextCursor: 'fresh',
  })
  p.page.mockImplementationOnce(() => tail.promise)
  await p.ping()
  expect(p.page.mock.calls.at(-1)?.[0].cursor).toBe('fresh')
  expect(rows()).toHaveLength(3)
  list.scrollTop = 360
  list.dispatchEvent(new window.Event('scroll'))
  await act(async () => tail.resolve({ ...second, items: [two, three] }))
  expect(rows()).toHaveLength(3)
  expect(main.textContent).toContain('会话列表有更新')
  expect(list.scrollTop).toBe(360)
  expect(p.source.getSnapshot().selected?.thread.threadId).toBe('b')
  await click('查看更新')
  expect(rows()).toHaveLength(4)
  expect(item(0).title).toBe('new')
  expect(item(2).getAttribute('aria-pressed')).toBe('true')
  expect(list.scrollTop).toBe(360)
  expect(main.textContent).not.toContain('会话列表有更新')
  expect(p.page).toHaveBeenCalledTimes(4)
})

test('换票先重读首页，不复用失联的续页，旧连接迟到响应不得替换当前目录', async () => {
  const p = watchingDirectory()
  await p.mount()
  await choose(0)
  const old = Promise.withResolvers<typeof second>()
  p.page.mockImplementationOnce(() => old.promise)
  await click('加载更多')
  await act(async () => p.disconnect())
  expect(main.textContent).toContain('连接已断开')
  expect(p.page.mock.calls[1]?.[1].signal.aborted).toBe(true)
  p.page.mockResolvedValueOnce({ ...first, nextCursor: 'fresh' })
  await act(async () => p.ready())
  expect(p.page.mock.calls.map(([params]) => params.cursor)).toEqual([
    undefined,
    'cursor',
    undefined,
    'fresh',
  ])
  expect(rows()).toHaveLength(3)
  expect(detail()).toContain('快照版本 3')
  await act(async () => old.resolve({ ...second, items: [row('wrong')] }))
  expect(rows()).toHaveLength(3)
  expect(item(2).closest('li')?.getAttribute('data-chat-anchor-key')).toBe('c')
  expect(p.source.getSnapshot().items.at(-1)?.threadId).toBe('c')
  expect(p.unrelated).not.toHaveBeenCalled()
})

test('切换归档保留连接，旧轮次不能回填，撤权时清除目录、定位和在途通知', async () => {
  const p = watchingDirectory()
  await p.mount()
  const late = Promise.withResolvers<typeof first>()
  p.page.mockImplementationOnce(() => late.promise)
  await p.ping()
  await click('已归档')
  await choose(0)
  expect(p.observe).toHaveBeenCalledTimes(1)
  await act(async () => late.resolve(first))
  expect(rows()).toHaveLength(1)
  expect(detail()).toContain('已归档')
  const prior = p.hints()
  await act(async () => prior.unavailable())
  expect(rows()).toHaveLength(0)
  expect(detail()).toBeUndefined()
  expect(p.reader.recall()).toBeUndefined()
  expect(p.signal().aborted).toBe(true)
  await click('刷新原生会话')
  expect(p.observe).toHaveBeenCalledTimes(2)
  const count = p.page.mock.calls.length
  await act(async () => {
    prior.changed()
    prior.reconnecting()
    prior.unavailable()
  })
  expect(p.page).toHaveBeenCalledTimes(count)
  expect(rows()).toHaveLength(2)
})

test('后台核对失败时保留原行但不允许继续旧游标，重连身份变化立即撤下目录', async () => {
  const p = watchingDirectory()
  await p.mount()
  await choose(1)
  p.page.mockRejectedValueOnce(new Error('private'))
  await p.ping()
  expect(main.textContent).toContain('已保留原列表')
  expect(main.textContent).not.toContain('private')
  p.source.more()
  expect(p.page).toHaveBeenCalledTimes(2)
  await choose(1)
  expect(p.page.mock.calls.at(-1)?.[0].cursor).toBeUndefined()
  expect(p.page).toHaveBeenCalledTimes(3)
  expect(detail()).toContain('分析')
  await act(async () => {
    p.disconnect()
    p.ready({ ...scope, subjectId: 'other' })
  })
  expect(p.reader.recall()).toBeUndefined()
  expect(rows()).toHaveLength(0)
  expect(main.textContent).toContain('身份已变化')
})

test('旧 Host 无目录观察能力只手动刷新，来回打开历史时交还连接并重新核对原选择', async () => {
  const p = watchingDirectory(false)
  await p.mount()
  expect(main.textContent).toContain('手动刷新')
  await p.ping()
  expect(p.page).toHaveBeenCalledTimes(1)
  await choose(0)
  for (let i = 0; i < 3; i++) {
    const previous = p.signal()
    await act(async () => p.source.openHistory())
    expect(previous.aborted).toBe(true)
    expect(p.source.getSnapshot().history?.snapshot.thread.threadId).toBe('a')
    await act(async () => p.source.closeHistory())
    expect(p.source.getSnapshot().selected?.thread.threadId).toBe('a')
    expect(p.signal()).not.toBe(previous)
  }
  expect(p.observe).toHaveBeenCalledTimes(4)
  expect(p.page).toHaveBeenCalledTimes(4)
  expect(p.unrelated).not.toHaveBeenCalled()
})

test('深目录的后台核对最多读取八页，原窗口保留至用户确认，后续翻页只能用新游标', async () => {
  const p = watchingDirectory()
  let revision = 'original'
  p.page.mockImplementation(async ({ cursor }) => {
    const index = cursor ? Number(cursor.split('/')[1]) : 0
    if (cursor) assert(cursor.startsWith(`${revision}/`))
    return {
      scope,
      items: [row(`row${index}`, revision)],
      nextCursor: `${revision}/${index + 1}`,
    }
  })
  await p.mount()
  for (let i = 0; i < 8; i++) await click('加载更多')
  expect(rows()).toHaveLength(9)
  revision = 'new'
  await p.ping()
  expect(p.page).toHaveBeenCalledTimes(17)
  expect(rows()).toHaveLength(9)
  expect(item(0).title).toBe('original')
  expect(main.textContent).not.toContain('加载更多')
  await click('查看更新')
  expect(rows()).toHaveLength(8)
  expect(item(0).title).toBe('new')
  await click('加载更多')
  expect(p.page.mock.calls.at(-1)?.[0].cursor).toBe('new/8')
  expect(rows()).toHaveLength(9)
  expect(item(8).title).toBe('new')
})

test('相同毫秒按 SQLite BINARY 核对非 BMP 会话 ID，主体切换后旧页即使返回也不可安装', async () => {
  const p = watchingDirectory()
  p.page.mockResolvedValueOnce({ ...first, items: [row('\ue000')] })
  p.page.mockResolvedValueOnce({ ...second, items: [row('😀')] })
  await p.mount()
  await click('加载更多')
  expect(rows()).toHaveLength(2)
  const late = Promise.withResolvers<typeof first>()
  p.page.mockImplementationOnce(() => late.promise)
  await p.ping()
  await act(async () => {
    p.disconnect()
    p.ready({ ...scope, profileId: 'new-profile' })
  })
  await act(async () => late.resolve(first))
  expect(rows()).toHaveLength(0)
  expect(p.reader.recall()).toBeUndefined()
  expect(p.signal().aborted).toBe(true)
  expect(main.textContent).toContain('身份已变化')
})

test('手动刷新合并重复点击，从首页核对已读的两页，保留原选择和窗口直到整轮通过', async () => {
  const p = watchingDirectory()
  await p.mount()
  await click('加载更多')
  await choose(2)
  const delayed = Promise.withResolvers<typeof second>()
  p.page.mockResolvedValueOnce({
    ...first,
    items: [{ ...row('new'), updatedAt: 25 }, one],
    nextCursor: 'new-cursor',
  })
  p.page.mockImplementationOnce(() => delayed.promise)
  await act(async () => {
    p.source.refresh()
    p.source.refresh()
  })
  expect(p.page.mock.calls.map(([params]) => params.cursor)).toEqual([
    undefined,
    'cursor',
    undefined,
    'new-cursor',
  ])
  expect(button('刷新原生会话').disabled).toBe(true)
  expect(item(0).title).toBe(one.title)
  expect(item(2).getAttribute('aria-pressed')).toBe('true')
  await act(async () => delayed.resolve({ ...second, items: [two, three] }))
  expect(button('刷新原生会话').disabled).toBe(false)
  expect(item(0).title).toBe('new')
  expect(rows()).toHaveLength(4)
  expect(item(3).getAttribute('aria-pressed')).toBe('true')
  expect(p.reader.recall()?.threadId).toBe('c')
  expect(p.observe).toHaveBeenCalledTimes(1)
  expect(p.unrelated).not.toHaveBeenCalled()
})
