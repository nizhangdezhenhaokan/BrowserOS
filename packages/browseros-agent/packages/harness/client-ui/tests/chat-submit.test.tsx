import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  CHAT_TURN_AGENT,
  type ChatTurnStartParams,
} from '@browseros/harness-protocol/app/chat-turn'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type ChatRecord,
  type ChatSubmitChannel,
  type ChatSubmitResult,
  createChatSubmit,
  createThreadDirectory,
  createThreadHistory,
  type ThreadDirectoryObserver,
  type ThreadHistoryObserver,
  type ThreadHistoryReader,
  ThreadListPanel,
} from '../src/thread-history'
import { ChatSubmitPanel } from '../src/views/ChatSubmitPanel'
import { PresetSettingsPanel } from '../src/views/PresetPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const threadId = 'chat'
const scope = { hostEpoch: 'one', profileId: 'p', subjectId: 'signed' }
const snapshot: ThreadSnapshot = {
  thread: {
    threadId,
    agentDefinitionId: CHAT_TURN_AGENT,
    driver: 'native-loop',
    origin: { type: 'root' },
    title: '',
    profileId: 'p',
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  },
  activeTurnId: null,
  throughSeq: 1,
}
const text = '  @active 只发送文字\n!echo  '
type Submit = Omit<ChatTurnStartParams, 'threadId'>
function entry(params: Submit, accepted: boolean): ChatRecord {
  const { clientRequestId, expectedThroughSeq } = params
  return {
    request: {
      threadId,
      expectedThroughSeq,
      clientRequestId,
      textDigest: '1'.repeat(64),
    },
    receipt: accepted
      ? {
          threadId,
          turnId: 'turn',
          status: 'created',
          acceptedSeq: expectedThroughSeq + 1,
        }
      : null,
  }
}
function panel() {
  let saved: ChatRecord | null = null
  const listeners = new Set<Parameters<ChatSubmitChannel['watch']>[0]>()
  const push = (record: ChatRecord | null) => {
    saved = record
    for (const notify of listeners) notify(saved)
  }
  const submit = mock(
    async (params: Submit): Promise<ChatSubmitResult> => entry(params, true),
  )
  const verify = mock(async (): Promise<ChatSubmitResult> => 'not-found')
  const dismiss = mock(async (): Promise<ChatSubmitResult> => {
    push(null)
    return 'dismissed'
  })
  const channel: ChatSubmitChannel = {
    id: 'current',
    submit,
    verify,
    dismiss,
    watch(notify) {
      listeners.add(notify)
      notify(saved)
      return () => listeners.delete(notify)
    },
  }
  const changed = mock(() => {})
  const source = createChatSubmit(threadId, changed)
  source.sync(channel, 1, null)
  return { source, channel, changed, push, listeners, submit, verify, dismiss }
}
function action(label: string) {
  const button = [...main.querySelectorAll('button')].find(
    (node) => node.textContent === label,
  )
  assert(button, `未找到按钮 ${label} ${main.textContent}`)
  return button
}
function type(value: string) {
  const field = main.querySelector('textarea')
  assert(field)
  field.value = value
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
  return field
}
function enter(
  field: HTMLTextAreaElement,
  modifiers: Record<string, unknown> = {},
) {
  const event = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Enter', ...modifiers },
  )
  field.dispatchEvent(event)
}
test('显式发送保留文本，防止输入法确认、换行、连按和双击误发；终态仅由原会话核对', async () => {
  const { source, submit, changed, channel } = panel()
  const gate = Promise.withResolvers<ChatSubmitResult>()
  submit.mockImplementation(async () => gate.promise)
  await act(async () =>
    root.render(
      <StrictMode>
        <ChatSubmitPanel source={source} />
      </StrictMode>,
    ),
  )
  expect(action('发送').disabled).toBe(true)
  await act(async () => {
    type('好'.repeat(1366))
  })
  expect(main.textContent).toContain('4096')
  expect(action('发送').disabled).toBe(true)
  await act(async () => {
    const field = type(text)
    // React 在无 DOM 的 Bun 导入阶段选择输入兼容分支，LinkeDOM 需显式派发聚焦。
    Object.assign(field, { attachEvent() {}, detachEvent() {} })
    field.dispatchEvent(new window.Event('focusin', { bubbles: true }))
    for (const modifiers of [
      { shiftKey: true },
      { isComposing: true },
      { repeat: true },
    ])
      enter(field, modifiers)
  })
  expect(submit).not.toHaveBeenCalled()
  expect(action('发送').disabled).toBe(false)
  await act(async () => {
    const field = main.querySelector('textarea')
    assert(field)
    enter(field)
    enter(field)
    action('发送').click()
  })
  expect(submit).toHaveBeenCalledTimes(1)
  const params = submit.mock.calls[0]?.[0]
  assert(params)
  expect(params).toEqual({
    clientRequestId: expect.any(String),
    text,
    expectedThroughSeq: 1,
  })
  expect(source.getSnapshot().draft).toBe(text)
  await act(async () => {
    gate.resolve(entry(params, true))
    await gate.promise
  })
  expect(source.getSnapshot()).toMatchObject({ draft: '', block: 'updated' })
  expect(changed).toHaveBeenCalledTimes(1)
  expect(main.textContent).not.toContain('已完成')
  await act(async () => {
    source.sync(channel, 10, null)
    source.edit('下一条')
  })
  expect(action('发送').disabled).toBe(false)
  await act(async () => {
    const field = main.querySelector('textarea')
    assert(field)
    // 无 DOM 的 React 分支能通过 229 开始组合，完整 compositionend 在签名 Chromium 验收。
    enter(field, { keyCode: 229 })
    enter(field)
  })
  expect(submit).toHaveBeenCalledTimes(1)
  await act(async () => source.reset())
})
test('本地锁失效后先明确重读登记，保留原文且不再自动提交', async () => {
  const p = panel()
  p.submit.mockImplementation(async () => 'unavailable')
  p.source.edit(text)
  await p.source.submit()
  expect(p.source.getSnapshot()).toMatchObject({
    ready: false,
    notice: 'unavailable',
    draft: text,
  })
  await p.source.submit()
  expect(p.listeners.size).toBe(0)
  await act(async () => root.render(<ChatSubmitPanel source={p.source} />))
  await act(async () => action('重读登记').click())
  expect(p.source.getSnapshot()).toMatchObject({
    ready: true,
    notice: null,
    draft: text,
  })
  expect(action('发送').disabled).toBe(false)
  expect(p.submit).toHaveBeenCalledTimes(1)
  expect(p.listeners.size).toBe(1)
  await act(async () => p.source.reset())
})

test('接纳未确认时卸载只释放监听，重挂不重发；仅核对无记录才允许显式移除', async () => {
  const p = panel()
  p.submit.mockImplementation(async (params) => {
    p.push(entry(params, false))
    return 'pending'
  })
  p.source.edit(text)
  await p.source.submit()
  expect(p.source.getSnapshot().draft).toBe(text)
  p.source.reset()
  expect(p.listeners.size).toBe(0)
  p.source.sync(p.channel, 1, null)
  const pending = p.source.getSnapshot().pending
  assert(pending)
  expect(p.source.getSnapshot().draft).toBe('')
  await p.source.dismiss(pending.clientRequestId)
  await p.source.submit()
  expect(p.dismiss).not.toHaveBeenCalled()
  expect(p.verify).not.toHaveBeenCalled()
  await act(async () => root.render(<ChatSubmitPanel source={p.source} />))
  await act(async () => action('核对原请求').click())
  expect(p.verify).toHaveBeenCalledTimes(1)
  await act(async () => action('移除登记').click())
  expect(action('确认移除').disabled).toBe(true)
  await act(async () => action('取消').click())
  expect(action('移除登记').dataset.dismissOrder).toBe('chat')
  expect(p.dismiss).not.toHaveBeenCalled()
  await act(async () => {
    await p.source.dismiss('stale')
  })
  expect(p.dismiss).not.toHaveBeenCalled()
  await act(async () => {
    await p.source.dismiss(pending.clientRequestId)
  })
  expect(p.source.getSnapshot().pending).toBeNull()
  expect(p.dismiss).toHaveBeenCalledTimes(1)
  expect(p.submit).toHaveBeenCalledTimes(1)
  await act(async () => p.source.reset())
})
test('核对未查到时只允许处理原登记；迟到的空响应和重连不能解锁新的移除', async () => {
  const p = panel()
  const request = {
    text,
    clientRequestId: crypto.randomUUID(),
    expectedThroughSeq: 1,
  }
  const second = { ...request, clientRequestId: crypto.randomUUID() }
  p.push(entry(request, false))
  const gate = Promise.withResolvers<ChatSubmitResult>()
  p.verify.mockImplementationOnce(async () => gate.promise)
  const checking = p.source.verify()
  p.push(entry(second, false))
  gate.resolve('not-found')
  await checking
  expect(p.source.getSnapshot().notice).toBe('pending')
  await p.source.dismiss(second.clientRequestId)
  expect(p.dismiss).not.toHaveBeenCalled()
  await p.source.verify()
  expect(p.source.getSnapshot().notice).toBe('not-found')
  p.source.sync(undefined, 1, 'offline')
  p.source.sync({ ...p.channel }, 1, null)
  expect(p.source.getSnapshot().notice).toBe('pending')
  await p.source.dismiss(second.clientRequestId)
  expect(p.dismiss).not.toHaveBeenCalled()
  p.source.reset()
})

test.each(['已交付', '已合并'])(
  '原发送回执晚于另一页的后继登记时保留后继核对入口，原接纳通知%s',
  async (delivery) => {
    const p = panel()
    const gate = Promise.withResolvers<ChatSubmitResult>()
    p.submit.mockImplementationOnce(async (params) => {
      p.push(entry(params, false))
      return gate.promise
    })
    p.source.edit(text)
    const sending = p.source.submit()
    const original = p.submit.mock.calls[0]?.[0]
    assert(original)
    // 本地登记已先确认接纳。另一面板等原执行结束，按新历史水位发送。
    if (delivery === '已交付') p.push(entry(original, true))
    p.source.sync(p.channel, 9, null)
    const next = entry(
      {
        text: '下一轮',
        clientRequestId: crypto.randomUUID(),
        expectedThroughSeq: 9,
      },
      false,
    )
    p.push(next)
    gate.resolve(entry(original, true))
    await sending
    expect(p.source.getSnapshot()).toMatchObject({
      busy: null,
      draft: '',
      pending: next.request,
      notice: 'pending',
    })
    expect(p.changed).not.toHaveBeenCalled()
    await p.source.verify()
    expect(p.verify).toHaveBeenCalledWith(next.request)
    p.source.reset()
  },
)

test('原发送迟到的拒绝不覆盖其他页的待核对提示，保留本页草稿', async () => {
  const p = panel()
  const gate = Promise.withResolvers<ChatSubmitResult>()
  p.submit.mockImplementationOnce(() => gate.promise)
  p.source.edit(text)
  const sending = p.source.submit()
  const next = entry(
    {
      text: '其他页',
      clientRequestId: crypto.randomUUID(),
      expectedThroughSeq: 1,
    },
    false,
  )
  p.push(next)
  gate.resolve('denied')
  await sending
  expect(p.source.getSnapshot()).toMatchObject({
    busy: null,
    draft: text,
    pending: next.request,
    notice: 'pending',
  })
  p.source.reset()
})

test('两页共享回执只清理原输入，迟到操作隔离于新请求与身份', async () => {
  const p = panel()
  const second = createChatSubmit(threadId, () => {})
  second.sync(p.channel, 1, null)
  second.edit('另一页草稿')
  const gate = Promise.withResolvers<ChatSubmitResult>()
  p.submit.mockImplementation(async (params) => {
    p.push(entry(params, false))
    return gate.promise
  })
  p.source.edit(text)
  const pending = p.source.submit()
  const params = p.submit.mock.calls[0]?.[0]
  assert(params)
  expect(second.getSnapshot().pending).toEqual(entry(params, false).request)
  p.source.sync(undefined, 1, 'offline')
  p.source.sync({ ...p.channel }, 1, null)
  p.push(entry(params, true))
  expect(p.source.getSnapshot().draft).toBe('')
  expect(second.getSnapshot().draft).toBe('另一页草稿')
  p.source.edit('新草稿')
  gate.resolve(entry(params, true))
  await pending
  expect(p.source.getSnapshot().draft).toBe('新草稿')
  expect(p.changed).not.toHaveBeenCalled()
  p.source.sync({ ...p.channel, id: 'new-profile' }, 1, null)
  expect(p.source.getSnapshot().draft).toBe('')
  p.source.reset()
  second.reset()
  expect(p.listeners.size).toBe(0)
})
test('收到明确拒绝保留草稿，活动、非末页、切换版本或断线时禁发', async () => {
  const p = panel()
  p.source.edit(text)
  for (const reason of [
    'active',
    'offline',
    'updated',
    'more',
    'loading',
  ] as const) {
    p.source.sync(p.channel, 1, reason)
    await p.source.submit()
  }
  expect(p.submit).not.toHaveBeenCalled()
  p.source.sync(p.channel, 7, null)
  p.submit.mockImplementation(async () => 'denied')
  await p.source.submit()
  expect(p.submit.mock.calls[0]?.[0].expectedThroughSeq).toBe(7)
  expect(p.source.getSnapshot()).toMatchObject({
    draft: text,
    notice: 'denied',
    pending: null,
  })
  p.source.reset()
})

function watchHistory(channel: ChatSubmitChannel) {
  let observer: ThreadHistoryObserver | undefined
  const confirm = mock(async () => snapshot)
  const page = mock(async () => ({
    threadId,
    profileId: scope.profileId,
    throughSeq: 1,
    items: [],
    nextCursor: null,
  }))
  const reader: ThreadHistoryReader = {
    page,
    async observe(_target, signal, listener) {
      observer = listener
      listener.ready({ watching: true, signal, page, confirm, chat: channel })
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve()),
      )
    },
  }
  return { reader, confirm, change: () => observer?.changed() }
}
test('目录新建只有一次，先释放目录连接再核权，空会话和旧会话都不会自动执行', async () => {
  const p = panel()
  p.source.reset()
  const page = async () => ({ scope, items: [], nextCursor: null })
  const select = async () => snapshot
  const createChat = mock(async () => snapshot)
  let active = 0
  const directory = createThreadDirectory({
    page,
    select,
    recall: () => undefined,
    remember: () => {},
    async observe(_scope, signal, observer: ThreadDirectoryObserver) {
      active++
      observer.ready({
        watching: true,
        signal,
        scope,
        page,
        select,
        createChat,
      })
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => {
          active--
          resolve()
        }),
      )
    },
  })
  const { reader } = watchHistory(p.channel)
  await act(async () =>
    root.render(
      <StrictMode>
        <ThreadListPanel source={directory} history={reader} />
      </StrictMode>,
    ),
  )
  expect(createChat).not.toHaveBeenCalled()
  expect(active).toBe(1)
  await act(async () => {
    action('新建原生对话').click()
    directory.createChat()
  })
  expect(createChat).toHaveBeenCalledTimes(1)
  expect(active).toBe(0)
  expect(main.querySelector('textarea')).toBeTruthy()
  expect(p.listeners.size).toBe(1)
  expect(p.submit).not.toHaveBeenCalled()
  await act(async () => action('返回目录').click())
  expect(p.listeners.size).toBe(0)
  expect(active).toBe(1)
  expect(p.submit).not.toHaveBeenCalled()
})
test('历史新水位不改写旧快照，未查看更新时不能在旧版上续发', async () => {
  const p = panel()
  p.source.reset()
  const history = watchHistory(p.channel)
  const source = createThreadHistory(
    history.reader,
    { snapshot, scope, throughSeq: 1 },
    () => {},
  )
  const release = source.subscribe(() => {})
  await Bun.sleep(1)
  const chat = source.chat
  assert(chat)
  chat.edit(text)
  source.follow(false)
  history.confirm.mockImplementation(async () => ({
    ...snapshot,
    throughSeq: 9,
  }))
  history.change()
  await Bun.sleep(1)
  expect(source.getSnapshot()).toMatchObject({
    throughSeq: 1,
    latest: { throughSeq: 9 },
  })
  expect(chat.getSnapshot().block).toBe('updated')
  await chat.submit()
  expect(p.submit).not.toHaveBeenCalled()
  release()
  expect(p.listeners.size).toBe(0)
  expect(chat.getSnapshot().draft).toBe('')
})

const modelChoice = {
  providerId: 'alternate',
  providerRevision: 'one',
  modelId: 'local',
}
const chosen = {
  agentDefinitionId: CHAT_TURN_AGENT,
  agentRevision: 'one',
  presetId: 'alternate',
  revision: '1',
  model: modelChoice,
} as const
const published = {
  catalogRevision: 1,
  presetRevision: 2,
  presets: [{ selection: chosen, isDefault: false }],
  models: [
    {
      ...modelChoice,
      displayName: '测试路由',
      capabilities: {
        contextWindowTokens: 12000,
        maxOutputTokens: 128,
        toolCalls: false,
        reasoning: false,
      },
    },
  ],
}
test('原生配置选择仅下一轮生效，已接纳版本独立读取且不覆盖其他面板暂存', async () => {
  const { source, channel, submit, push, listeners } = panel()
  const presets = mock(async () => published)
  const applied = mock(async () => chosen)
  const next = { ...channel, presets, applied }
  source.sync(next, 1, null)
  await act(async () => {
    root.render(
      <StrictMode>
        <ChatSubmitPanel source={source} />
      </StrictMode>,
    )
  })
  expect(presets).toHaveBeenCalledTimes(0)
  await act(async () => source.preset.toggle())
  await act(async () => action('本轮使用').click())
  const esc = new window.Event('keydown', { bubbles: true, cancelable: true })
  Object.assign(esc, { key: 'Escape' })
  await act(async () => {
    action('刷新配置').dispatchEvent(esc)
  })
  expect(esc.defaultPrevented).toBe(true)
  expect(source.preset.getSnapshot().open).toBe(false)
  expect(source.preset.getSnapshot().staged).toEqual(chosen)
  await act(async () => source.preset.toggle())
  expect(submit).toHaveBeenCalledTimes(0)
  expect(source.preset.getSnapshot().staged).toEqual(chosen)
  await act(async () => {
    push(entry({ text, expectedThroughSeq: 1, clientRequestId: 'peer' }, true))
    source.sync(next, 5, null)
  })
  expect(main.textContent).toContain('最近接纳')
  expect(source.preset.getSnapshot().staged).toEqual(chosen)
  await act(async () => {
    type(text)
  })
  await act(async () => action('发送').click())
  expect(submit.mock.calls[0]?.[0].selection).toEqual(chosen)
  expect(source.preset.getSnapshot().staged).toBeUndefined()
  await act(async () => {
    source.reset()
  })
  expect(listeners.size).toBe(0)
})
test('旧 Host、重连和授权换版不能把已选配置退回默认派发，过期目录不覆盖新主体', async () => {
  const { source, channel, submit } = panel()
  const { preset } = source
  source.sync({ ...channel, presets: async () => published }, 1, null)
  await preset.refresh()
  preset.choose(chosen)
  source.edit(text)
  source.sync(undefined, 1, null)
  const stale = Promise.withResolvers<typeof published>()
  source.sync({ ...channel, presets: () => stale.promise }, 1, null)
  source.sync(channel, 1, null)
  expect(preset.getSnapshot().blocked).toBe(true)
  await source.submit()
  expect(submit).toHaveBeenCalledTimes(0)
  source.sync(
    {
      ...channel,
      presets: async () => ({ ...published, presets: [], models: [] }),
    },
    1,
    null,
  )
  await Promise.resolve()
  expect(preset.getSnapshot().blocked).toBe(true)
  await source.submit()
  expect(submit).toHaveBeenCalledTimes(0)
  source.sync({ ...channel, id: 'other' }, 1, null)
  stale.resolve(published)
  await Promise.resolve()
  expect(preset.getSnapshot().directory).toBeNull()
  expect(preset.getSnapshot().staged).toBeUndefined()
  expect(source.getSnapshot().draft).toBe('')
  source.reset()
})

test('设置页收起或隐藏立即中止原目录，重挂只响应新的明确读取', async () => {
  const pending = Promise.withResolvers<typeof published>()
  const read = mock(async (_signal: AbortSignal) => pending.promise)
  await act(async () =>
    root.render(
      <StrictMode>
        <PresetSettingsPanel read={read} />
      </StrictMode>,
    ),
  )
  const toggle = () =>
    act(async () => {
      const button = main.querySelector<HTMLElement>('[data-disclosure-row]')
      if (!button) throw new Error('缺少原生配置目录')
      button.click()
    })
  expect(read).not.toHaveBeenCalled()
  await toggle()
  await toggle()
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  await toggle()
  await act(async () => {
    window.dispatchEvent(new window.Event('pagehide'))
  })
  expect(read.mock.calls[1]?.[0].aborted).toBe(true)
  await act(async () => {
    pending.resolve(published)
    window.dispatchEvent(new window.Event('pageshow'))
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(main.textContent).not.toContain('测试路由')
  await toggle()
  expect(read).toHaveBeenCalledTimes(3)
  expect(main.textContent).toContain('测试路由')
  expect(main.textContent).not.toContain('本轮使用')
})
