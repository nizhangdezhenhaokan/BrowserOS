import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserOSHarnessClient } from '@/lib/browseros/harness-connection'
import { HarnessThreadHistory } from '@/screens/sidepanel/index/HarnessThreadHistory'
import './workspace-socket.probe'

// 签名文档只挂载历史入口，单独统计其请求，避免与其他 Slot 的后台观察混合。
function HistoryProbe() {
  const [opened, setOpened] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpened(true)}>
        打开历史
      </button>
      {opened && (
        <HarnessThreadHistory onOpenChange={setOpened}>
          <p>旧版独立入口</p>
        </HarnessThreadHistory>
      )}
    </>
  )
}
const container = document.createElement('div')
container.id = 'harness-sidebar-progress-probe'
document.body.prepend(container)
const root = createRoot(container)
root.render(
  <StrictMode>
    <HistoryProbe />
  </StrictMode>,
)
// 仅由双面板验收脚本显式调用，写入隔离库中的新根，不启动 Turn。
async function createDirectoryFixtures(count: 1 | 2) {
  // 第二个签名文档也观察目录。显式夹具命令与该文档的核对共用连接，不挤占第三个名额。
  const change = Promise.withResolvers<string>()
  const client = createBrowserOSHarnessClient((notice) => {
    if (notice.method === 'thread/list/changed')
      change.resolve(notice.params.status)
  })
  const timeout = window.setTimeout(() => change.resolve('timeout'), 4000)
  try {
    await client.connect()
    await client.request('thread/list/watch', {})
    const rows = await Promise.all(
      Array.from({ length: count }, () =>
        client.request('workspace/read/thread/create', undefined),
      ),
    )
    if ((await change.promise) !== 'changed')
      throw new Error('第二个签名文档未收到可见根会话变更')
    const page = await client.request('thread/list', {
      archived: false,
      limit: 16,
    })
    return {
      created: rows.map(({ thread }) => thread.threadId),
      visible: page.items.map((thread) => thread.threadId),
    }
  } finally {
    window.clearTimeout(timeout)
    client.close()
  }
}
Object.assign(globalThis, {
  unmountHarnessProgress: () => root.unmount(),
  harnessCreateDirectoryFixtures: createDirectoryFixtures,
  // 仅从真实 DOM 统计活动详情，确认切换原轮次时不会并存旧视图。
  harnessVisibleExecutionRows: () =>
    Array.from(container.querySelectorAll<HTMLElement>('.thread-turn'))
      .filter((node) => node.querySelector('.agent-execution section'))
      .map((node) => node.dataset.turnId),
})

// 只统计生产代码产生和释放的下载 URL，不替换 Blob、点击或保存行为。
const downloads = new Set<string>()
const createUrl = URL.createObjectURL.bind(URL)
const revokeUrl = URL.revokeObjectURL.bind(URL)
URL.createObjectURL = (source) => {
  const url = createUrl(source)
  downloads.add(url)
  return url
}
URL.revokeObjectURL = (url) => {
  revokeUrl(url)
  downloads.delete(url)
}
Object.assign(globalThis, { harnessOutstandingUrls: () => downloads.size })
