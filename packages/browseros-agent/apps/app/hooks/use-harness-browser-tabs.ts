import { useEffect, useRef, useState } from 'react'
import type { BrowserTabChoice } from '@/lib/browseros/harness-browser-submit'
import { isRegularHarnessWindow } from '@/lib/browseros/harness-sidebar-progress'

function choiceFor(tab: chrome.tabs.Tab): BrowserTabChoice | undefined {
  const { id, url, title } = tab
  if (
    id === undefined ||
    id < 0 ||
    tab.incognito ||
    tab.discarded ||
    tab.status === 'unloaded' ||
    tab.pendingUrl ||
    tab.status === 'loading' ||
    !url ||
    !/^https?:\/\//i.test(url)
  )
    return
  return Object.freeze({ id, url, title: title || url })
}

export function hasHarnessBrowserSubmission() {
  const api = globalThis.chrome
  return (
    api?.extension?.inIncognitoContext !== true &&
    typeof api?.tabs?.query === 'function' &&
    typeof api?.browserOS?.grantHarnessBrowserSnapshot === 'function' &&
    typeof api?.browserOS?.getHarnessConnection === 'function'
  )
}

export async function canListHarnessBrowserTabs() {
  return hasHarnessBrowserSubmission() && isRegularHarnessWindow()
}

type TabList = {
  choices: BrowserTabChoice[] | null
  selection?: BrowserTabChoice
  listFailed: boolean
}
const empty: TabList = { choices: null, listFailed: false }

/** 选中项与视图同步失效。查询结果只更新候选，不会把同 URL 的新文档选回来。 */
export function watchHarnessBrowserTabs(
  tabs: Pick<
    typeof chrome.tabs,
    'query' | 'onRemoved' | 'onUpdated' | 'onReplaced'
  >,
  publish: (list: TabList) => void,
) {
  let current = empty
  let generation = 0
  let disposed = false
  function update(list: TabList) {
    if (disposed) return
    current = list
    publish(list)
  }
  async function refresh() {
    if (disposed) return
    const request = ++generation
    try {
      const found = await tabs.query({ windowType: 'normal' })
      if (generation !== request) return
      const choices = found.map(choiceFor).filter((tab) => tab !== undefined)
      const { selection } = current
      const valid =
        selection &&
        choices.some(
          ({ id, url }) => id === selection.id && url === selection.url,
        )
      update({
        choices,
        selection: valid ? selection : undefined,
        listFailed: false,
      })
    } catch {
      if (generation === request) update({ choices: [], listFailed: true })
    }
  }
  function invalidate(id: number) {
    update({
      ...current,
      selection: current.selection?.id === id ? undefined : current.selection,
      choices: current.choices?.filter((tab) => tab.id !== id) ?? null,
    })
    void refresh()
  }
  function onUpdated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    if (
      change.url !== undefined ||
      change.status === 'loading' ||
      change.status === 'unloaded' ||
      change.discarded
    )
      invalidate(id)
    else if (
      change.status ||
      change.title !== undefined ||
      change.discarded === false
    )
      void refresh()
  }
  function onReplaced(_newId: number, removedId: number) {
    invalidate(removedId)
  }

  tabs.onRemoved.addListener(invalidate)
  tabs.onUpdated.addListener(onUpdated)
  tabs.onReplaced.addListener(onReplaced)
  void refresh()
  return {
    refresh,
    select(value: string) {
      update({
        ...current,
        selection: current.choices?.find(({ id }) => String(id) === value),
      })
    },
    selectedTab: () => current.selection,
    unwatch() {
      disposed = true
      generation++
      current = empty
      tabs.onRemoved.removeListener(invalidate)
      tabs.onUpdated.removeListener(onUpdated)
      tabs.onReplaced.removeListener(onReplaced)
    },
  }
}

/** 设置页和侧栏共用同一选页规则，初始不选择当前标签页或聊天附件。 */
export function useHarnessBrowserTabs(enabled: boolean) {
  const [allowed, setAllowed] = useState<boolean>()
  const [list, setList] = useState(empty)
  const watcher = useRef<ReturnType<typeof watchHarnessBrowserTabs> | null>(
    null,
  )
  const tabs = globalThis.chrome?.tabs
  useEffect(() => {
    let disposed = false
    void canListHarnessBrowserTabs().then((value) => {
      if (!disposed) setAllowed(value)
    })
    return () => {
      disposed = true
    }
  }, [])
  useEffect(() => {
    setList(empty)
    if (!allowed || !enabled || !tabs) return
    const current = watchHarnessBrowserTabs(tabs, setList)
    watcher.current = current
    return () => {
      current.unwatch()
      watcher.current = null
    }
  }, [allowed, enabled, tabs])

  return {
    ...list,
    allowed,
    refresh: () => watcher.current?.refresh(),
    select: (value: string) => watcher.current?.select(value),
    selectedTab: () => watcher.current?.selectedTab(),
  }
}
