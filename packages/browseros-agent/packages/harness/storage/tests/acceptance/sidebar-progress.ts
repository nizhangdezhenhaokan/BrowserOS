import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentDiscoveryStateSchema } from '@browseros/harness-protocol/app/agent'
import type {
  ApprovalRespondParams,
  ApprovalRespondResult,
  ApprovalTarget,
} from '@browseros/harness-protocol/app/approval'
import {
  BrowserTurnApprovalReadResultSchema,
  BrowserTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import {
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  WORKSPACE_READ_PREVIEW_BYTES,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { waitForValue } from '../fixtures/tool-task'
import {
  type BrowserRpc,
  openLiveDelegation,
  readDelegation,
  verifyBrowserConnections,
  verifyBrowserDelegation,
  verifyDelegationRecovery,
  watchDelegation,
} from './sidebar-browser-delegation'
import {
  type ConfigRecovery,
  switchStartupConfig,
  verifyConfigRecovery,
} from './sidebar-expert-config-change'
import {
  type SignedDiscoveryProbe,
  verifyExpertRefresh,
  verifyStartupExpertSetting,
} from './sidebar-expert-refresh'
import { verifyStartupRegistration } from './sidebar-expert-registration'
import {
  type RemovalRecovery,
  removeDisabledRegistration,
  verifyRemovalRecovery,
} from './sidebar-expert-unregistration'

type Inspect = (script: string) => Promise<unknown>
type MountedDiscoveryProbe = SignedDiscoveryProbe & { inspectPeer: Inspect }
type InspectSidebar = (
  script: string,
  userGesture?: boolean,
) => Promise<unknown>
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const calls = 'globalThis.harnessWorkspaceCardCalls'

/** 同一原生侧栏内挂载进度与快捷操作贡献，包含 Bun 单独输出的 CSS Modules。 */
export async function mountSignedProgress(
  inspect: Inspect,
  entry:
    | 'workspace-progress'
    | 'thread-history'
    | 'task-center'
    | 'service-catalog' = 'workspace-progress',
) {
  const bundle = await Bun.build({
    entrypoints: [
      join(
        import.meta.dir,
        `../../../../../apps/app/tests/acceptance/${entry}.probe.tsx`,
      ),
    ],
    format: 'iife',
    target: 'browser',
  })
  const script = bundle.outputs.find((item) => item.kind === 'entry-point')
  const css = bundle.outputs.find((item) => item.path.endsWith('.css'))
  assert(bundle.success && script && css)
  await inspect(`(() => {
    const style = document.createElement('style')
    style.textContent = ${JSON.stringify(await css.text())}
    document.head.append(style)
  })();\n${await script.text()}\n;void 0`)
  assert.equal(await inspect('document.hidden'), false)
}

export function progressControls(inspect: Inspect, row?: string) {
  const until = (expression: string) =>
    waitForValue(async () => (await inspect(expression)) === true || undefined)
  const target = row ? `${root}?.querySelector('${row}')` : root
  // 根任务进度、正文和委派分别核对，不能用子任务终态匹配根状态。
  const content =
    row === '.browser-turn-progress'
      ? `Array.from(${target}?.children ?? []).filter(e=>!e.matches('.browser-turn-delegation,.agent-execution')).map(e=>e.textContent).join('')`
      : `(${target}?.textContent ?? '')`
  const text = (label: string) =>
    until(`${content} === ${JSON.stringify(label)}`)
  const click = (label: string, repeat = true) =>
    inspect(`(() => {
    const button = Array.from(${root}.querySelectorAll('button'))
      .find(item => item.textContent === ${JSON.stringify(label)})
    if (!button) throw new Error(${JSON.stringify(`未找到侧栏按钮 ${label}`)})
    button.click()
    if (${repeat}) button.click()
  })()`)
  async function hold(label: string, method: string) {
    await inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${method}'); void 0`,
    )
    await click(label)
    await until(`globalThis.harnessWorkspaceCardHasHeldResponse('${method}')`)
  }
  async function release(method: string) {
    assert.equal(
      await inspect(
        `globalThis.harnessWorkspaceCardReleaseResponse('${method}')`,
      ),
      true,
    )
  }
  return { until, text, click, hold, release }
}

export type StartupExpertRecovery = RemovalRecovery | ConfigRecovery
export type StartupExpertMode =
  | 'switch'
  | 'restore'
  | 'foreign'
  | StartupExpertRecovery

/** 每轮只恢复原请求，实际配置、启停修订和持久回执来自该代 Host。 */
export async function verifyStartupProfileDirectory(
  inspect: Inspect,
  mode: StartupExpertMode,
) {
  await mountSignedProgress(inspect)
  if (typeof mode === 'object') {
    if ('configRequest' in mode) {
      await verifyConfigRecovery(inspect, progressControls, mode)
      await verifyStartupExpertSetting(inspect, progressControls, 'disable')
    } else {
      await verifyRemovalRecovery(inspect, progressControls, mode)
    }
  } else {
    if (mode !== 'foreign')
      await verifyStartupRegistration(inspect, progressControls, mode)
    if (mode !== 'restore')
      await openAgentShortcut(inspect, '网页摘要', undefined, mode === 'switch')
    if (mode === 'switch') await switchStartupConfig(inspect, progressControls)
    if (mode === 'restore') {
      await verifyStartupExpertSetting(inspect, progressControls, 'restore')
      await removeDisabledRegistration(inspect, progressControls)
    }
  }
  assert.deepEqual(await inspect('globalThis.harnessSidebarGrants'), [])
  assert.deepEqual(await inspect(calls), [])
}

const directoryMethods = (withDiscovery: boolean) => [
  'initialize',
  'initialized',
  'agent/discovery/watch',
  ...(withDiscovery ? [] : ['agent/list/watch']),
  'agent/list',
]

/** 在真实 HTTPS Card 返回前断开、重连、隐藏并重挂。只放行原请求，禁止手动刷新。 */
async function verifyDiscovery(inspect: Inspect, probe: MountedDiscoveryProbe) {
  const { until } = progressControls(inspect)
  const readDirectory = directoryMethods(true)
  const directory = `${root}?.querySelector('.harness-agent-list')`
  const row = `${directory}?.querySelector('[data-disclosure-row]')`
  const builtin = `${directory}?.querySelector('[aria-label="网页摘要"]')`
  const expert = `${directory}?.querySelector('[aria-label="A2A 专家"] button')`
  const pending = async (count: number) => {
    await until(`${directory}?.textContent.includes('正在发现专家') &&
      ${calls}.filter(f=>f.method==='agent/list').length === ${count} &&
      globalThis.harnessWorkspaceSocketCount() === 1`)
    assert.equal(await inspect(`!!${expert}`), false)
  }
  await until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  await inspect(`${row}.click()`)
  await pending(1)
  await inspect(`${builtin}.click()`)
  await until(`${builtin}?.getAttribute('aria-pressed') === 'true'`)
  await inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await pending(2)
  assert.equal(await inspect(`${builtin}.getAttribute('aria-pressed')`), 'true')
  await inspect("window.dispatchEvent(new Event('pagehide'))")
  await until(`!${directory} && globalThis.harnessWorkspaceSocketCount() === 0`)
  await inspect("window.dispatchEvent(new Event('pageshow'))")
  await until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  await inspect(`${row}.click()`)
  await pending(3)
  assert.equal(
    await inspect(`${builtin}.getAttribute('aria-pressed')`),
    'false',
  )
  await inspect(`${builtin}.click()`)
  await until(`${builtin}?.getAttribute('aria-pressed') === 'true'`)
  assert.deepEqual(await inspect('globalThis.harnessAgentHints'), [])
  probe.releaseStartup()
  await until(
    `${expert}?.textContent === 'Expert first' && globalThis.harnessWorkspaceSocketCount() === 0`,
  )
  assert.equal(await inspect(`${builtin}.getAttribute('aria-pressed')`), 'true')
  const startup = AgentDiscoveryStateSchema.parse(
    await inspect('globalThis.harnessAgentHints[0]'),
  )
  assert.deepEqual(await inspect('globalThis.harnessAgentHints.splice(0)'), [
    {
      status: 'ready',
      catalogRevision: 1,
      discoveryId: startup.discoveryId,
      previousDiscoveryId: null,
    },
  ])
  assert.deepEqual(await inspect(`${calls}.splice(0).map(f=>f.method)`), [
    ...readDirectory,
    ...readDirectory,
    ...readDirectory,
    'agent/list',
  ])
  if (probe.catalog) {
    // 扩展标签页和原生侧栏是两个独立文档，各自挂载真实贡献与原生 Client。
    await mountSignedProgress(probe.inspectPeer)
    try {
      await verifyExpertRefresh(
        inspect,
        probe.inspectPeer,
        progressControls,
        probe.catalog,
        startup.discoveryId,
      )
    } finally {
      await probe.inspectPeer('globalThis.unmountHarnessProgress()')
    }
  }
  await inspect(`${row}.click()`)
  console.log(
    'Signed discovery PASS: pending, disconnect, remount, one publication and automatic authorized read',
  )
}

/** 只通过目录和现有页脚组件导航。先逐帧验证独立读取，再进入原授权与提交验收。 */
async function openAgentShortcut(
  inspect: Inspect,
  label: '网页摘要' | '工作区读取',
  workspaceRoot?: string,
  publishedExpert = false,
  registered = false,
) {
  const { until, release } = progressControls(inspect)
  const directory = `${root}?.querySelector('.harness-agent-list')`
  const row = `${directory}?.querySelector('[data-disclosure-row]')`
  const choices = `${directory}?.querySelectorAll('[aria-pressed]')`
  const choice = `${directory}?.querySelector('[aria-pressed][aria-label="${label}"]')`
  const open = `${directory}?.querySelector('.agent-list-detail button:not([role="tab"])')`
  const ready = () => until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  const idle = () => until('globalThis.harnessWorkspaceSocketCount() === 0')
  const method = 'agent/list'
  const readDirectory = directoryMethods(publishedExpert)
  await ready()
  assert.deepEqual(await inspect(calls), [])
  if (workspaceRoot) {
    await inspect('globalThis.harnessWatchWorkspaceGrant()')
    await inspect('globalThis.harnessWatchWorkspaceGrant()')
    await inspect(`${row}.click()`)
    await until(`${directory}.textContent.includes('暂时无法读取目录')`)
    await until('globalThis.harnessWorkspaceSocketCount() === 2')
    const held = ['initialize', 'initialized', 'workspace/read/grant/watch']
    assert.deepEqual(await inspect(`${calls}.splice(0).map(f=>f.method)`), [
      ...held,
      ...held,
    ])
    await inspect(`${row}.click()`)
    await inspect('globalThis.harnessWorkspaceCardDisconnect()')
    await idle()
    await ready()
    console.log(
      'Signed agent/list capacity PASS: both occupied connections retained',
    )
  }
  await inspect(
    `globalThis.harnessWorkspaceCardHoldNextResponse('${method}'); ${row}.click()`,
  )
  await until(`globalThis.harnessWorkspaceCardHasHeldResponse('${method}')`)
  await inspect('globalThis.changeHarnessConversation()')
  await idle()
  await ready()
  await release(method)
  assert.equal(await inspect(`${choices}.length`), 0)
  await inspect(`${row}.click()`)
  await until(`${choice}?.getAttribute('aria-pressed') === 'false'`)
  await idle()
  const refresh = () =>
    inspect(
      `${directory}.querySelector('[aria-label="刷新智能体与专家目录"]').click()`,
    )
  const reads = workspaceRoot || publishedExpert ? 4 : 3
  const expert = `${directory}.querySelector('[aria-label="A2A 专家"] button')`
  if (publishedExpert) {
    await until(`${expert}?.textContent === 'Expert first'`)
    await inspect(`${expert}.click()`)
    const details = `${directory}.querySelector('.agent-list-detail')`
    await until(`${details}?.textContent.includes('Read reports')`)
    const description = await inspect(`${details}.textContent`)
    assert.equal(
      description,
      'Expert firstA2A 专家 ID · fixture-expert概览技能详情Read reports技能 · ReadJSONRPC · 非流式响应',
    )
    assert.equal(await inspect(`!!${open}`), false)
    await refresh()
    await until(`${expert}?.getAttribute('aria-pressed') === 'true'`)
    await idle()
    assert.equal(await inspect(`${details}.textContent`), description)
    console.log(
      'Signed agent/list product PASS: HTTPS expert, read-only detail and selection preserved',
    )
  }
  if (workspaceRoot) {
    await until(`${expert}?.textContent === '工作区读取'`)
    await inspect(`${expert}.click()`)
    await until(
      `${directory}.textContent.includes('只展示 <em>能力说明</em>') && ${directory}.textContent.includes('读取报告')`,
    )
    assert.equal(
      await inspect(`!!(${open} || ${directory}.querySelector('em'))`),
      false,
    )
    assert.equal(
      await inspect(`${choice}.getAttribute('aria-pressed')`),
      'false',
    )
    await unlink(join(workspaceRoot, '..', 'sidebar-expert.gate'))
    await refresh()
    await until(
      `${directory}.textContent.includes('请重新选择') && !${expert} && !${directory}.textContent.includes('能力说明')`,
    )
    await idle()
    console.log(
      'Signed agent/list expert PASS: same name and ID, literal text, access withdrawn',
    )
  }
  const browser = label === '网页摘要'
  assert.deepEqual(
    await inspect(`Array.from(${choices}, node=>node.textContent)`),
    [
      ...(browser ? ['网页摘要'] : []),
      '工作区读取',
      ...(publishedExpert ? ['Expert first'] : []),
      ...(registered ? ['Expert successor'] : []),
    ],
  )
  assert.equal(await inspect(`getComputedStyle(${choice}).height`), '24px')
  await inspect(`${choice}.click()`)
  await until(`${open}?.textContent === '打开${label}'`)
  await refresh()
  await until(
    `${calls}.filter(f=>f.method==='${method}').length === ${reads} && ${choice}?.getAttribute('aria-pressed') === 'true'`,
  )
  await idle()
  assert.deepEqual(await inspect('globalThis.harnessSidebarGrants'), [])
  const frames = await inspect(`${calls}.splice(0)`)
  assert(Array.isArray(frames))
  assert.deepEqual(
    frames.map((f) => f.method),
    Array(reads).fill(readDirectory).flat(),
  )
  assert.deepEqual(
    frames.filter((f) => f.method.startsWith('agent/')).map((f) => f.params),
    Array.from({ length: reads * (readDirectory.length - 2) }, () => ({})),
  )
  await inspect(`window.dispatchEvent(new Event('pagehide'))`)
  await until(`!${directory}`)
  await inspect(`window.dispatchEvent(new Event('pageshow'))`)
  await ready()
  assert.deepEqual(await inspect(calls), [])
  await inspect(`${row}.click()`)
  await until(`${choice}?.getAttribute('aria-pressed') === 'false'`)
  await idle()
  assert.equal(await inspect(`!!${open}`), false)
  if (publishedExpert)
    assert.equal(
      await inspect(`${expert}?.getAttribute('aria-pressed')`),
      'false',
    )
  assert.deepEqual(
    await inspect(`${calls}.splice(0).map(f=>f.method)`),
    readDirectory,
  )
  await inspect(`${choice}.click()`)
  await until(`${open}?.textContent === '打开${label}'`)
  await inspect(`${open}.click()`)
  await ready()
  await until(
    `document.activeElement?.textContent === '${label}' && document.activeElement.getAttribute('aria-expanded') === 'true'`,
  )
  console.log(
    `Signed agent/list PASS (${label}): remount, refresh, hide and restore, no grant, shortcut focus`,
  )
}

type WorkspaceReceipt = {
  hostEpoch: string
  profileId: string
  subjectId: string
  workspaceId: string
  receipt: TurnStartResult
}

/** 从实际签名侧栏提交。只截留指定帧，授权、读文件及接纳查询仍由原链路处理。 */
export async function verifyWorkspaceSidebarSubmission(
  inspect: InspectSidebar,
  workspace: { mode: string; root: string; filename: string; contents: string },
  identity: Pick<WorkspaceReceipt, 'hostEpoch' | 'profileId' | 'subjectId'>,
  readGrant: () => Promise<unknown>,
) {
  await mountSignedProgress(inspect)
  const { until, click, release } = progressControls(inspect)
  const row = `${root}?.querySelector('.workspace-read-submit')`
  const field = `${row}?.querySelector('.workspace-read-input input')`
  const button = (label: string) =>
    `Array.from(${row}?.querySelectorAll('button') ?? []).find(b=>b.textContent === ${JSON.stringify(label)})`
  const ready = (label: string) =>
    until(`(${button(label)})?.disabled === false`)
  const contains = (text: string) =>
    until(`${row}?.textContent.includes(${JSON.stringify(text)})`)
  const socketsClosed = () =>
    until('globalThis.harnessWorkspaceSocketCount() === 0')
  const stored = (name: string) =>
    `chrome.storage.session.get('harness.workspace.${name}').then(items=>items['harness.workspace.${name}'] ?? null)`
  const pending = stored('pending-admission')
  const recent = stored('recent-receipt')
  const frames = (method: string) =>
    inspect(
      `${calls}.filter(f=>f.method==='${method}').map(f=>f.params ?? null)`,
    )
  const { mode, filename, contents } = workspace
  const picker = mode === 'sidebar-picker'
  const dropped = mode === 'seeded-sidebar-submit-request'
  const dismiss = mode === 'seeded-sidebar-submit-dismiss'
  const lost = mode === 'seeded-sidebar-submit-receipt' || dismiss
  const late = mode === 'seeded-sidebar-submit-late'
  const start = 'workspace/read/start'
  const lookup = 'workspace/read/admission'
  const toggle = '工作区读取'
  const opened = () => until(`${field}?.disabled === false`)
  const entry = '查看上次工作区读取'
  const progress = `${root}?.querySelector('.workspace-task-progress')`
  const closed = () =>
    until(`(${button(toggle)})?.getAttribute('aria-expanded') === 'false'`)
  async function openAndVerifyGrant() {
    await closed()
    assert.equal(await inspect(`${calls}.length`), 0)
    if (mode === 'seeded-sidebar-submit')
      await openAgentShortcut(inspect, '工作区读取', workspace.root)
    else await click(toggle, false)
    // 无手势的脚本点击不能打开选择器、获得授权或破坏已有授权。
    const choose = picker ? '选择工作区' : '更换工作区'
    await ready(choose)
    await click(choose, false)
    await contains('无法选择工作区')
    assert.deepEqual(await frames(start), [])
    if (picker) {
      assert.equal(await readGrant(), null)
      console.log(
        `Select the test directory in the sidebar Chromium picker: ${workspace.root}`,
      )
      await inspect(`(${button(choose)}).click()`, true)
      const deadline = AbortSignal.timeout(180_000)
      while (!(await inspect(`!!${field}`))) {
        deadline.throwIfAborted()
        await Bun.sleep(100)
      }
    }
    await opened()
    return readGrant()
  }
  try {
    const workspaceId = await openAndVerifyGrant()
    assert(typeof workspaceId === 'string')
    const enterPath = () =>
      inspect(`(() => {
      const input = ${field}
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(filename)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await enterPath()
    await ready('提交读取')
    if (lost || dropped)
      await inspect(
        `globalThis.harnessWorkspaceCardInterruptStart('${lost ? 'receipt' : 'request'}')`,
      )
    else
      await inspect(
        `globalThis.harnessWorkspaceCardHoldNextResponse('${start}');void 0`,
      )
    await click('提交读取')
    if (lost || dropped) await contains('接纳未确认')
    else
      await until(`globalThis.harnessWorkspaceCardHasHeldResponse('${start}')`)
    const request = WorkspaceReadStartParamsSchema.parse(
      await inspect(`${calls}.find(f=>f.method==='${start}')?.params`),
    )
    assert.equal(request.workspaceId, workspaceId)
    assert.equal(request.path, filename)
    assert.deepEqual(await frames(start), [request])
    const registration = { ...identity, request, admissionOrder: 1 }
    assert.deepEqual(await inspect(pending), {
      entries: [registration],
      lastAdmissionOrder: 1,
    })
    assert.equal(await inspect(recent), null)
    const original = dropped
      ? null
      : TurnStartResultSchema.parse(
          await inspect(
            lost
              ? 'globalThis.harnessWorkspaceCardEvidence.receipt'
              : `globalThis.harnessWorkspaceCardHeldResult('${start}')`,
          ),
        )
    if (dismiss) {
      assert(original)
      const before = await inspect(calls)
      await confirmAdmissionDismissal(inspect, row, 'workspace', 'current')
      await ready('重新查询授权')
      assert.deepEqual(await inspect(calls), before)
      assert.deepEqual(await inspect(pending), {
        entries: [],
        lastAdmissionOrder: 1,
      })
      assert.equal(await inspect(recent), null)
      await click('重新查询授权', false)
      await opened()
      assert.equal(await inspect(`${field}.value`), '')
      assert.equal(await inspect(`(${button('提交读取')}).disabled`), true)
      await inspect('globalThis.changeHarnessConversation()')
      await closed()
      await socketsClosed()
      await click(toggle, false)
      await opened()
      assert.equal(await inspect(`${field}.value`), '')
      assert.equal(
        await inspect(`${row}.querySelector('[data-dismiss-order]')`),
        null,
      )
      await enterPath()
      await ready('提交读取')
      assert.equal(await readGrant(), workspaceId)
      assert.equal(await inspect(recent), null)
      assert.deepEqual(await frames('workspace/read/thread/create'), [null])
      assert.deepEqual(await frames(start), [request])
      assert.deepEqual(await frames(lookup), [])
      assert.deepEqual(await frames('turn/read'), [])
      assert.deepEqual(await frames('turn/interrupt'), [])
      await inspect('globalThis.unmountHarnessProgress()')
      await socketsClosed()
      console.log(
        'Signed workspace footer PASS (dismiss): grant retained, empty input after remount, no replay',
      )
      return original
    }
    if (dropped || late) {
      await inspect('globalThis.changeHarnessConversation()')
      await closed()
      await socketsClosed()
      if (late) await release(start)
      await click(toggle, false)
      await opened()
      await ready('核对上次未确认的读取')
      assert.equal(await inspect(recent), null)
      assert.deepEqual(await frames(lookup), [])
      assert.deepEqual(await frames(start), [request])
      await click('核对上次未确认的读取')
      if (dropped) {
        await ready('重试原请求')
        assert.equal(await inspect(`${field}.value`), filename)
        assert.equal(await inspect(`${field}.disabled`), true)
        assert.deepEqual(await frames(start), [request])
        await click('重试原请求')
      }
    } else if (lost) {
      await ready('核对原回执')
      await click('核对原回执')
    } else await release(start)
    await contains('已接纳')
    await closed()
    await until(`${progress}?.textContent === '${entry}'`)
    await socketsClosed()
    const saved = (await inspect(recent)) as WorkspaceReceipt
    const receipt = TurnStartResultSchema.parse(saved.receipt)
    if (original) assert.deepEqual(receipt, original)
    assert.equal(receipt.threadId, request.threadId)
    assert.deepEqual(saved, {
      ...identity,
      workspaceId,
      receipt,
      admissionOrder: 1,
    })
    assert.equal(await inspect(pending), null)
    assert.deepEqual(await frames('workspace/read/thread/create'), [null])
    assert.deepEqual(
      await frames(lookup),
      dropped || lost || late ? [request] : [],
    )
    assert.deepEqual(
      await frames(start),
      dropped ? [request, request] : [request],
    )
    const target = { threadId: receipt.threadId, turnId: receipt.turnId }
    assert.deepEqual(await frames('turn/read'), lost || late ? [target] : [])
    await click(entry, false)
    await until(`${progress}?.dataset.state === 'completed'`)
    await click('查看结果', false)
    const preview = `${progress}?.querySelector('.workspace-read-preview')`
    await until(`${preview}?.textContent.includes(${JSON.stringify(contents)})`)
    assert.deepEqual(await frames('workspace/read/result'), [target])
    // 在新入口撤销原授权。旧正文必须立即退出，不再交付或重发读取。
    await click(toggle, false)
    await ready('撤销授权')
    await inspect(`(${button('撤销授权')}).click()`, true)
    await until(
      `!${field} && !${preview}?.textContent.includes(${JSON.stringify(contents)})`,
    )
    assert.equal(await readGrant(), null)
    assert.deepEqual(await frames('turn/interrupt'), [])
    assert.deepEqual(
      await frames(start),
      dropped ? [request, request] : [request],
    )
    await inspect('globalThis.unmountHarnessProgress()')
    await socketsClosed()
    console.log(
      `Signed workspace footer PASS (${mode}): original request, one admission, result and revocation, sockets released`,
    )
    return receipt
  } catch (cause) {
    const state = await inspect(
      `({methods:${calls}.map(f=>f.method), buttons:Array.from(${row}?.querySelectorAll('button') ?? [],b=>[b.textContent,b.disabled]),sockets:globalThis.harnessWorkspaceSocketCount()})`,
    )
    throw new Error(
      `Workspace sidebar submission (${mode}): ${JSON.stringify(state)}`,
      { cause },
    )
  }
}

/** 设置页和 Shell 针对同一真实 running 快照，只有显式点击可以发送取消。 */
export async function verifyWorkspaceShellInterrupt(
  inspect: Inspect,
  settings: Inspect,
  mode: string,
  saved: WorkspaceReceipt,
  contents: string,
  releaseDispatch: () => Promise<void>,
  revoke: () => Promise<void>,
) {
  const { threadId, turnId } = saved.receipt
  const { until, click, hold, release } = progressControls(inspect)
  const controls = `${root}.querySelector('.workspace-task-interrupt')`
  const progress = `${root}.querySelector('.workspace-task-progress')`
  const cancel = '取消本次读取'
  const check = '核对原任务状态'
  const method = 'turn/interrupt'
  const turn = { threadId, turnId }
  const key = 'harness.workspace.pending-interrupt'
  const stored = `chrome.storage.session.get('${key}').then(value => value['${key}']?.entries ?? [])`
  const count = (name: string) =>
    `${calls}.filter(frame => frame.method === '${name}').length`
  const interrupts = () =>
    inspect(
      `${calls}.filter(frame => frame.method === '${method}').map(frame => frame.params)`,
    )
  const status = (name: string) =>
    until(`${progress}?.dataset.state === '${name}'`)
  const socketsClosed = () =>
    until('globalThis.harnessWorkspaceSocketCount() === 0')
  const card = "document.querySelector('#harness-workspace-card-probe')"
  const peerStatus = (label: string) =>
    waitForValue(
      async () =>
        (await settings(
          `${card}.textContent.includes(${JSON.stringify(label)})`,
        )) === true || undefined,
    )
  const releaseEvents = 'globalThis.harnessWorkspaceCardReleaseThreadEvents()'
  const revoked = mode === 'seeded-sidebar-cancel-revoked'
  const lost = revoked || mode === 'seeded-sidebar-cancel-receipt'
  const dropped = mode === 'seeded-sidebar-cancel-request'
  const completed = mode === 'seeded-sidebar-cancel-completed'
  const race = mode === 'seeded-sidebar-cancel'
  await inspect('globalThis.showHarnessContributions(false)')
  await until(`!${progress} && ${controls}?.textContent.includes('${cancel}')`)
  await inspect('globalThis.showHarnessContributions(true)')
  await status('running')
  assert.equal(await inspect(count('turn/read')), 1)
  await inspect('globalThis.harnessWorkspaceCardHoldThreadEvents()')
  if (completed) {
    await releaseDispatch()
    await peerStatus('已完成')
    await click(cancel)
    await status('completed')
    await socketsClosed()
    await click('查看结果')
    await until(
      `${progress}?.querySelector('.workspace-read-preview div')?.textContent === ${JSON.stringify(contents)}`,
    )
    await click('隐藏结果', false)
  } else {
    // 不让同页或另一页的真实状态事件抢先结清待核对项。
    await settings('globalThis.harnessWorkspaceCardHoldThreadEvents()')
    if (race) {
      const lock = JSON.stringify(`session:${key}`)
      await settings(`new Promise((ready, reject) => {
        navigator.locks.request(${lock}, () => new Promise(release => {
          globalThis.releaseCancelLock = release
          ready()
        })).catch(reject)
      })`)
      try {
        await inspect(
          "globalThis.harnessWorkspaceCardHoldNextResponse('turn/interrupt')",
        )
        await click(cancel)
        const queued = (n: number) =>
          until(
            `navigator.locks.query().then(locks => locks.pending.filter(x => x.name === ${lock}).length === ${n})`,
          )
        await queued(1)
        await settings(
          `Array.from(${card}.querySelectorAll('button')).find(b => b.textContent === '${cancel}' && !b.disabled).click()`,
        )
        await queued(2)
        assert.deepEqual(await interrupts(), [])
      } finally {
        await settings('globalThis.releaseCancelLock()')
      }
      await until(
        "globalThis.harnessWorkspaceCardHasHeldResponse('turn/interrupt')",
      )
      await peerStatus(check)
    } else if (lost) {
      await hold(cancel, method)
    } else {
      assert(dropped)
      await inspect('globalThis.harnessWorkspaceCardDropNextInterrupt()')
      await click(cancel)
      await until('globalThis.harnessWorkspaceCardEvidence.droppedInterrupt')
    }
    const entries = (await inspect(stored)) as { attemptId: string }[]
    const attemptId = entries[0]?.attemptId
    assert(attemptId)
    assert.deepEqual(entries, [{ attemptId, target: saved }])
    assert.deepEqual(await interrupts(), [turn])
    assert.equal(await settings(count(method)), 0)
    if (race) {
      await release(method)
    } else {
      await inspect('globalThis.changeHarnessConversation()')
      await socketsClosed()
      await until(
        `${controls}?.textContent.includes('${check}') && ${controls}?.textContent.includes(${JSON.stringify(turnId)})`,
      )
      assert.equal(await inspect(count('turn/read')), 1)
      assert.deepEqual(await inspect(stored), entries)
      if (lost) {
        // 撤权不能让侧栏重取正文，也不能阻止查看原执行是否退出。
        if (revoked) await revoke()
        await release(method)
      }
      await inspect(releaseEvents)
      await click(check)
      if (dropped) {
        await until(`${controls}?.textContent.includes('再次取消本次读取')`)
        await status('running')
        assert.deepEqual(await inspect(stored), entries)
        assert.deepEqual(await interrupts(), [turn])
        await click('再次取消本次读取')
      }
    }
    await status('cancelling')
    await until(`!${controls}`)
    assert.equal(await inspect('globalThis.harnessWorkspaceSocketCount()'), 1)
    await releaseDispatch()
    await inspect(releaseEvents)
    // 第二次派发授权被撤回时，Host 结算为中断，不能用取消回执替代执行终态。
    await until(`${progress}?.dataset.state !== 'cancelling'`)
    assert.equal(
      await inspect(`${progress}?.dataset.state`),
      revoked ? 'interrupted' : 'cancelled',
    )
    await settings(releaseEvents)
    await peerStatus(revoked ? '已中断' : '已取消')
  }
  await socketsClosed()
  assert.equal(await settings(count(method)), 0)
  assert.deepEqual(await interrupts(), dropped ? [turn, turn] : [turn])
  assert.equal(await inspect(count('workspace/read/start')), 0)
  assert.equal(
    await inspect(count('workspace/read/grant/current')),
    completed ? 1 : 0,
  )
  assert.equal(await inspect(count('workspace/read/result')), completed ? 1 : 0)
  assert.equal(
    await inspect(count('thread/subscribe')),
    lost || dropped ? 2 : 1,
  )
  assert.equal(
    await inspect(count('thread/unsubscribe')),
    lost || dropped ? 2 : 1,
  )
  assert.deepEqual(await inspect(stored), [])
  assert.deepEqual(
    await inspect(
      `${calls}.filter(frame => frame.method === 'turn/read' && (frame.params.turnId !== ${JSON.stringify(turnId)} || frame.params.threadId !== ${JSON.stringify(threadId)}))`,
    ),
    [],
  )
  await inspect('globalThis.unmountHarnessProgress()')
  console.log(
    `Signed workspace Shell interrupt PASS (${mode}), original target, no automatic resend, exact release`,
  )
}

/** 状态观察已结束。另核对每次展开的握手、原目标、授权监听及释放。 */
export async function verifyWorkspacePreview(
  inspect: Inspect,
  saved: WorkspaceReceipt,
  contents: string,
  revoke: () => Promise<void>,
  revokeWhilePending: boolean,
) {
  const { until, text, click, hold, release } = progressControls(
    inspect,
    '.workspace-task-progress',
  )
  const panel = `${root}.querySelector('.workspace-read-preview')`
  const key = 'harness.workspace.recent-receipt'
  const storage = `chrome.storage.session.get('${key}').then(value => value['${key}'])`
  const completed = '工作区读取 · 已完成查看结果收起'
  const failure =
    '工作区读取 · 已完成重试读取暂时无法预览，请在设置页检查工作区授权和连接。收起'
  const result = 'workspace/read/result'
  const handshake = ['initialize', 'initialized']
  const grant = [
    ...handshake,
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
  ]
  const expected: string[] = []
  const { threadId, turnId } = saved.receipt
  const bytes = Buffer.from(contents)
  const body = new TextDecoder().decode(
    bytes.subarray(0, WORKSPACE_READ_PREVIEW_BYTES),
    { stream: true },
  )
  const omitted = bytes.length - Buffer.byteLength(body)

  async function verify(sockets: number) {
    await until(`globalThis.harnessWorkspaceSocketCount() === ${sockets}`)
    assert.deepEqual(
      await inspect(`${calls}.map(call => call.method)`),
      expected,
    )
    const targets = await inspect(
      `${calls}.filter(call => ['turn/read','${result}'].includes(call.method)).map(call => call.params)`,
    )
    assert.deepEqual(
      targets,
      expected
        .filter((method) => method === 'turn/read' || method === result)
        .map(() => ({ threadId, turnId })),
    )
    assert.deepEqual(await inspect(storage), { ...saved, admissionOrder: 1 })
  }
  async function show(label: string) {
    await click(label)
    expected.push(...grant, result)
    await until(`Boolean(${panel}.querySelector('small'))`)
    const heading = contents ? '结果预览' : '空文件'
    assert.equal(
      await inspect(`${panel}.querySelector('small').textContent`),
      omitted ? `${heading} · 已省略 ${omitted} 字节` : heading,
    )
    const node = `${panel}.querySelector('div')`
    assert.equal(await inspect(`${node}?.textContent ?? ''`), body)
    if (contents) {
      assert.equal(await inspect(`${node}.childElementCount`), 0)
      assert.equal(
        await inspect(`getComputedStyle(${node}).whiteSpace`),
        'pre-wrap',
      )
    }
    await verify(1)
  }
  await verify(0)
  await show('查看结果')
  await click('隐藏结果', false)
  await text(completed)
  assert.equal(
    await inspect(`${panel}.hidden && ${panel}.textContent === ''`),
    true,
  )
  await verify(0)
  await show('查看结果')
  await inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await text(failure)
  await verify(0)
  if (revokeWhilePending) {
    // 暂扣真实单帧结果，切换会话后再放行，随后在新视图中测试跨页撤权。
    await hold('重试读取', result)
    expected.push(...grant, result)
    await inspect('globalThis.changeHarnessConversation()')
    await text('查看上次工作区读取')
    await verify(0)
    await release(result)
    await text('查看上次工作区读取')
    await click('查看上次工作区读取')
    expected.push(...handshake, 'turn/read')
    await text(completed)
    await verify(0)
    await hold('查看结果', result)
    expected.push(...grant, result)
    await text('工作区读取 · 已完成读取中…正在读取结果…收起')
    await verify(1)
  } else {
    await show('重试读取')
  }
  await revoke()
  await text(failure)
  await verify(0)
  if (revokeWhilePending) await release(result)
  await text(failure)
  // 撤权后重试只能复核授权，不能再查询原文件正文。
  await click('重试读取')
  expected.push(...grant)
  await until(`${calls}.length >= ${expected.length}`)
  await text(failure)
  await verify(0)
  console.log(
    `Signed workspace preview PASS (${bytes.length} bytes, omitted ${omitted}, revoked ${revokeWhilePending ? 'in flight' : 'while visible'}), all sockets released`,
  )
}

/** 两类任务共用同一确认区。在原页实测勾选、撤回、重新确认和重复点击。 */
export async function confirmAdmissionDismissal(
  inspect: Inspect,
  row: string,
  kind: 'workspace' | 'browser',
  order?: string,
) {
  const { until } = progressControls(inspect)
  const key = `harness.${kind}.pending-admission`
  const read = `chrome.storage.session.get('${key}').then(v => v['${key}'] ?? null)`
  const pending = await inspect(read)
  assert(pending)
  const checkbox = `${row}.querySelector('.admission-dismiss-confirmation input')`
  const button = (label: string) =>
    `Array.from(${row}.querySelectorAll('button')).find(b => b.textContent === '${label}')`
  const remove = order
    ? `${row}.querySelector('[data-dismiss-order="${order}"]')`
    : button('移除待核对记录')
  const confirm = button('确认移除')
  async function begin() {
    await until(`${remove}?.disabled === false`)
    await inspect(`${remove}.click()`)
    await until(
      `${checkbox}?.checked === false && ${confirm}?.disabled === true`,
    )
    await inspect(`${confirm}.click(); ${checkbox}.click()`)
    await until(`${checkbox}?.checked && ${confirm}?.disabled === false`)
    assert.deepEqual(await inspect(read), pending)
  }
  await begin()
  await inspect(`${button('取消')}.click()`)
  await until(`${remove}?.disabled === false`)
  assert.deepEqual(await inspect(read), pending)
  await begin()
  await inspect(`(() => { const b = ${confirm}; b.click(); b.click() })()`)
  await until(`!${checkbox} && !${remove}`)
  return read
}

export async function verifyBrowserAdmissionDismissal(
  inspect: Inspect,
  row: string,
  target: number,
) {
  const { until } = progressControls(inspect)
  const read = await confirmAdmissionDismissal(inspect, row, 'browser')
  const field = `${row}.querySelector('select')`
  const submit = `Array.from(${row}.querySelectorAll('button')).find(b => b.textContent === '授权并提交网页摘要')`
  await until(
    `${field}?.value === '' && !${field}.disabled && ${submit}?.disabled`,
  )
  assert.equal(await inspect(read), null)
  await until(
    `Array.from(${field}.options).some(option => option.value === '${target}')`,
  )
  await inspect(`(() => {
    const field = ${field}
    field.value = '${target}'
    field.dispatchEvent(new Event('change', {bubbles:true}))
  })()`)
  await until(`${submit}?.disabled === false`)
}

type LostBrowserStart = false | 'request' | 'receipt' | 'dismiss'

/** 同一侧栏真实选择后台 Tab，按住接纳回执时检查权限与连接边界。 */
async function submitFromSidebar(
  inspect: InspectSidebar,
  target: number,
  closed: number,
  drop: LostBrowserStart,
  publishedExpert: boolean,
  discoveryProbe?: MountedDiscoveryProbe,
) {
  const { until, click, release } = progressControls(inspect)
  const row = `${root}.querySelector('.browser-turn-submit')`
  const field = `${row}.querySelector('select')`
  const submit = `Array.from(${row}.querySelectorAll('button')).find(b => b.textContent === '授权并提交网页摘要' || b.textContent === '正在提交…')`
  const status = `${row}.querySelector('[role=status]')`
  const grants = 'globalThis.harnessSidebarGrants'
  const method = 'browser/turn/start'
  async function select(id: number) {
    await until(
      `Array.from(${field}?.options ?? []).some(option => option.value === '${id}')`,
    )
    await inspect(`(() => {
      const select = ${field}
      select.value = '${id}'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await until(`${submit}?.disabled === false`)
  }
  await until(`${root}.querySelectorAll('.browser-turn-submit').length === 1`)
  if (discoveryProbe) await verifyDiscovery(inspect, discoveryProbe)
  if (!drop)
    await openAgentShortcut(
      inspect,
      '网页摘要',
      undefined,
      publishedExpert,
      !!discoveryProbe?.catalog,
    )
  else await click('网页摘要', false)
  await until(`${field}?.value === '' && ${submit}?.disabled === true`)
  await select(closed)
  await inspect(`chrome.tabs.remove(${closed})`)
  await until(`${field}?.value === '' && ${submit}?.disabled === true`)
  assert.equal(
    await inspect(`chrome.tabs.get(${target}).then(tab => tab.active)`),
    false,
  )
  await select(target)
  assert.deepEqual(await inspect(grants), [])
  assert.deepEqual(await inspect(calls), [])
  if (drop) {
    // 无用户手势的脚本点击必须在创建 Thread 前被原生拒绝。
    await inspect(`${submit}.click()`)
    await until(`${status}.textContent === '提交未成功'`)
    assert.deepEqual(await inspect(grants), [{ tabId: target }])
    assert.deepEqual(await inspect(calls), [])
    await select(target)
  }
  if (drop === 'request')
    await inspect("globalThis.harnessWorkspaceCardInterruptStart('request')")
  else
    await inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${method}')`,
    )
  await inspect(
    `(() => {
    const button = ${submit}
    button.click()
    button.click()
  })()`,
    true,
  )
  // 每个阶段单独观察。超时时只报告阶段、方法和控件状态，不记录票据或原文。
  try {
    await until(`${grants}.some(request => !!request.grantId)`)
    await until(
      `${calls}.some(call => call.method === 'browser/turn/thread/create')`,
    )
    await until(`${calls}.some(call => call.method === '${method}')`)
    if (drop !== 'request')
      await until(`globalThis.harnessWorkspaceCardHasHeldResponse('${method}')`)
  } catch (cause) {
    const state = await inspect(`({
      granted: ${grants}.filter(request => request.grantId).length,
      methods: ${calls}.map(frame => frame.method),
      status: ${status}?.textContent,
    })`)
    throw new Error(`侧栏提交未收到原接纳回执 ${JSON.stringify(state)}`, {
      cause,
    })
  }
  let receipt: TurnStartResult | undefined
  if (drop !== 'request') {
    assert.equal(await inspect(`${submit}.disabled && ${field}.disabled`), true)
    receipt = TurnStartResultSchema.parse(
      await inspect(`globalThis.harnessWorkspaceCardHeldResult('${method}')`),
    )
    if (drop) await inspect('globalThis.harnessWorkspaceCardDisconnect()')
    else await release(method)
  }
  await until(
    `${status}.textContent.startsWith('${drop ? '接纳未确认' : '已接纳'}')`,
  )
  await until('globalThis.harnessWorkspaceSocketCount() === 0')
  if (drop) {
    await click('网页摘要', false)
    await click('网页摘要', false)
    await until(`${row}.textContent.includes('不会自动重发') && !${submit}`)
    if (drop !== 'dismiss') {
      await inspect('globalThis.changeHarnessConversation()')
      await until(`${row} && !${field} && !${status}.textContent`)
    }
    if (receipt) await release(method)
  } else {
    assert(receipt)
    await until(
      `${status}.title.includes('${receipt.turnId}') && ${status}.textContent.includes('可在上方查看进度') && !${field}`,
    )
  }
  // 逐一核实本次短连接的全部帧，再独立观察进度和审批阶段。
  const frames = await inspect(`${calls}.splice(0)`)
  assert(Array.isArray(frames))
  assert.deepEqual(
    frames.map((frame) => frame.method),
    ['initialize', 'initialized', 'browser/turn/thread/create', method],
  )
  const original = BrowserTurnStartParamsSchema.parse(frames[3].params)
  if (receipt) assert.equal(original.threadId, receipt.threadId)
  assert.deepEqual(original.input, [
    { type: 'text', text: '请根据当前页面的快照总结内容' },
  ])
  const granted = { tabId: target, grantId: original.grantId }
  assert.deepEqual(
    await inspect(grants),
    drop ? [{ tabId: target }, granted] : [granted],
  )
  return { receipt, original }
}

/** 从原生授权独立计算核对参数，逐帧比对签名页和会话登记。 */
function browserAdmissionProbe(
  inspect: InspectSidebar,
  identity: { hostEpoch: string; profileId: string; subjectId: string },
) {
  const { until, click, hold, release } = progressControls(inspect)
  const key = 'harness.browser.pending-admission'
  const read = `chrome.storage.session.get('${key}').then(v => v['${key}'] ?? null)`
  const row = `${root}.querySelector('.browser-turn-submit')`
  const status = `${row}.querySelector('[role=status]')`
  const label = '核对原回执'
  const method = 'browser/turn/admission'

  async function open() {
    await click('网页摘要', false)
    await until(`${row}.textContent.includes('${label}')`)
    await until('globalThis.harnessWorkspaceSocketCount() === 0')
    const frames = await inspect(`${calls}.splice(0).map(f => f.method)`)
    assert.deepEqual(frames, ['initialize', 'initialized'])
  }
  async function cleared() {
    await until(`!${row}.textContent.includes('${label}')`)
    assert.equal(await inspect(read), null)
    assert.deepEqual(await inspect(calls), [])
  }
  async function recover(
    original: ReturnType<typeof BrowserTurnStartParamsSchema.parse>,
    receipt: TurnStartResult | undefined,
  ) {
    const { threadId, clientRequestId, grantId, input } = original
    const request = {
      threadId,
      clientRequestId,
      browserGrantFingerprint: createHash('sha256')
        .update('browseros-browser-grant:v1\n')
        .update(grantId)
        .digest('hex'),
    }
    const registry = { entries: [{ ...identity, request, admissionOrder: 1 }] }
    assert.deepEqual(await inspect(read), registry)
    const grants = await inspect('globalThis.harnessSidebarGrants')
    const lookup = { method, params: { ...request, input } }
    await open()
    // 暂扣核对响应并换对话，旧代不得读取审批或结清原登记。
    await hold(label, method)
    await inspect('globalThis.changeHarnessConversation()')
    await until(
      `${row} && !${row}.textContent.includes('${label}') && globalThis.harnessWorkspaceSocketCount() === 0`,
    )
    await release(method)
    assert.deepEqual(await inspect(read), registry)
    assert.deepEqual(await inspect(`${calls}.splice(0).slice(2)`), [lookup])
    await open()
    await click(label)
    if (receipt) {
      await until(
        `${status}.title.includes('${receipt.turnId}') && ${status}.textContent.includes('可在上方查看进度')`,
      )
      assert.equal(await inspect(read), null)
    } else {
      await until(`${row}.textContent.includes('当前未查到原接纳回执')`)
      assert.deepEqual(await inspect(read), registry)
    }
    await until('globalThis.harnessWorkspaceSocketCount() === 0')
    assert.deepEqual(await inspect(`${calls}.splice(0).slice(2)`), [
      lookup,
      ...(receipt
        ? [
            {
              method: 'browser/turn/approval/read',
              params: { threadId, turnId: receipt.turnId },
            },
          ]
        : []),
    ])
    assert.deepEqual(await inspect('globalThis.harnessSidebarGrants'), grants)
  }
  async function dismiss(target: number) {
    const grants = await inspect('globalThis.harnessSidebarGrants')
    await verifyBrowserAdmissionDismissal(inspect, row, target)
    await cleared()
    await inspect('globalThis.changeHarnessConversation()')
    await until(`${row} && !${row}.querySelector('select')`)
    await click('网页摘要', false)
    await until(`${row}.querySelector('select')?.value === ''`)
    await cleared()
    assert.deepEqual(await inspect('globalThis.harnessSidebarGrants'), grants)
  }

  async function holdForPeerDismissal() {
    await open()
    await hold(label, method)
    await until(
      `${row}.querySelector('[data-dismiss-order]')?.disabled === true`,
    )
    return async () => {
      await until('globalThis.harnessWorkspaceSocketCount() === 0')
      await release(method)
      assert.deepEqual(await inspect(`${calls}.splice(0).map(f => f.method)`), [
        'initialize',
        'initialized',
        method,
      ])
      await cleared()
    }
  }
  return { open, cleared, recover, dismiss, holdForPeerDismissal }
}

/** 两个提交入口都经由同一进度行和独立的 Shell 审批面板查证。 */
export async function startBrowserProgressProbe(
  inspect: InspectSidebar,
  identity: { hostEpoch: string; profileId: string; subjectId: string },
) {
  await mountSignedProgress(inspect)
  const key = 'harness.browser.recent-receipt'
  const entry = '查看上次网页摘要'
  const pending = '网页摘要 · 等待审批刷新收起'
  const completed = '网页摘要 · 任务已结束查看摘要收起'
  const statusMethod = 'browser/turn/approval/read'
  const resultMethod = 'browser/turn/result/read'
  const storage = `chrome.storage.session.get('${key}').then(value => value['${key}'] ?? null)`
  const { until, text, click, hold, release } = progressControls(
    inspect,
    '.browser-turn-progress',
  )
  const expected: BrowserRpc[][] = []
  let original: TurnStartResult
  let live: Awaited<ReturnType<typeof openLiveDelegation>> | undefined
  function share(...methods: BrowserRpc[]) {
    const group = expected.at(-1)
    assert(group && group[0] === watchDelegation)
    group.push(...methods)
  }
  function verify(sockets = 0) {
    return verifyBrowserConnections(inspect, original, expected, sockets)
  }
  async function follow() {
    live = await openLiveDelegation(inspect)
    share(readDelegation)
    // 在委派观察尚在线时核对原配置，同一握手内只多一次精确只读请求。
    await inspect('toggleBrowserExecution()')
    const detail = `${root}.querySelector('.browser-turn-progress .agent-execution section')`
    await until(`${detail}?.textContent.includes('orchestrator')`)
    const method = 'agent/execution/read'
    const rows = await inspect(
      `harnessWorkspaceCardCalls.filter(c=>c.method==='${method}')`,
    )
    assert(Array.isArray(rows) && rows.length === 1)
    const { threadId, turnId, acceptedSeq } = original
    const { throughSeq } = rows[0].params
    assert(Number.isSafeInteger(throughSeq) && throughSeq >= acceptedSeq)
    share({ method, params: { threadId, turnId, acceptedSeq, throughSeq } })
    await inspect('toggleBrowserExecution()')
    await until(`!${detail}`)
    await verify(1)
  }
  async function finishWatch(outcome: 'approved' | 'rejected' | 'failed') {
    if (!live) return
    const reads = await live(outcome)
    share(...Array(reads).fill(readDelegation))
    live = undefined
  }
  async function verifyOpen(sockets: number) {
    expected.push([watchDelegation, statusMethod])
    await verify(sockets)
  }
  async function verifyRead(method: string) {
    expected.push([method])
    await verify()
  }
  async function verifySummary(summary: string | null, remount: boolean) {
    const panel = `${root}.querySelector('.browser-turn-summary')`
    if (remount) {
      // 暂扣真实正文，在途切换对话不保留正文或连接。新视图必须由用户重新进入。
      await hold('查看摘要', resultMethod)
      await text('网页摘要 · 任务已结束读取中…正在读取摘要…收起')
      await inspect('globalThis.changeHarnessConversation()')
      await text(entry)
      await verifyRead(resultMethod)
      await release(resultMethod)
      await text(entry)
      await click(entry)
      await text(completed)
      await verifyOpen(0)

      // 结果断线不影响已确认的终态，手动重试只能重查原结果。
      await hold('查看摘要', resultMethod)
      await inspect('globalThis.harnessWorkspaceCardDisconnect()')
      const failure =
        '网页摘要 · 任务已结束重试读取暂时无法读取原网页摘要。收起'
      await text(failure)
      await verifyRead(resultMethod)
      await release(resultMethod)
      await text(failure)
    }
    await click(remount ? '重试读取' : '查看摘要')
    await text(
      `网页摘要 · 任务已结束隐藏摘要${summary ?? '本次任务暂无网页摘要。'}收起`,
    )
    await verifyRead(resultMethod)
    assert.equal(await inspect(`${panel}.hidden`), false)
    if (summary !== null) {
      const content = `${panel}.firstElementChild`
      assert.equal(await inspect(`${content}?.textContent`), summary)
      assert.equal(await inspect(`${content}.childElementCount`), 0)
      assert.equal(
        await inspect(`getComputedStyle(${content}).whiteSpace`),
        'pre-wrap',
      )
    } else {
      assert.equal(await inspect(`${panel}.childElementCount`), 0)
    }
    await click('隐藏摘要', false)
    await text(completed)
    assert.equal(
      await inspect(`${panel}.hidden && ${panel}.textContent === ''`),
      true,
    )
    await verify()
  }
  const panel = `${root}.querySelector('.browser-turn-approval')`
  const attempts =
    "chrome.storage.session.get('harness.browser.approval-attempts').then(v => v['harness.browser.approval-attempts'] ?? [])"
  const respondMethod = 'approval/respond'
  const receiptMethod = 'browser/turn/approval/receipt/read'
  const hasText = (value: string) =>
    until(`${panel}?.textContent.includes(${JSON.stringify(value)})`)
  async function detachProgress() {
    // 只卸载进度贡献，Shell 仍应拥有原委派。重挂后不重新取票或查询。
    await inspect('globalThis.showHarnessContributions(false)')
    await until(`!${root}.querySelector('.browser-turn-progress')`)
    await hasText('批准一次')
    await hasText('拒绝')
    await inspect('globalThis.showHarnessContributions(true)')
    await text(pending)
    await verify(1)
  }
  async function remountWithAttempt() {
    await inspect('globalThis.changeHarnessConversation()')
    await text(entry)
    await hasText('核对审批回执')
    assert.equal(
      await inspect(`${panel}.textContent.includes('批准一次')`),
      false,
    )
    await verify()
  }
  async function answer(
    receipt: TurnStartResult,
    request: ApprovalRespondParams,
    mode: 'sent' | 'drop' | 'unsent',
    compete?: () => Promise<void>,
  ) {
    const label = request.decision === 'approve_once' ? '批准一次' : '拒绝'
    const { threadId, turnId } = receipt
    if (mode === 'sent') {
      await detachProgress()
      await follow()
    }
    if (mode === 'unsent') await inspect('globalThis.harnessDropNextApproval()')
    else
      await inspect(
        `globalThis.harnessWorkspaceCardHoldNextResponse('${respondMethod}')`,
      )
    // 两个动作共享同一同步锁。测试用户连点同一按钮并改点相反决定。
    await inspect(`(() => {
      const buttons=Array.from(${panel}.querySelectorAll('.browser-approval-actions button'))
      const first=buttons.find(b => b.textContent === '${label}')
      first.click()
      first.click()
      buttons.find(b => b !== first).click()
    })()`)
    share(
      { method: statusMethod, params: { threadId, turnId } },
      { method: respondMethod, params: request },
    )
    if (mode === 'unsent') {
      await hasText('审批结果未确认')
    } else {
      await until(
        `globalThis.harnessWorkspaceCardHasHeldResponse('${respondMethod}')`,
      )
      if (compete) await compete()
    }
    const entries = await inspect(attempts)
    assert(Array.isArray(entries) && entries.length === 1)
    const { approvalId, invocationId } = request
    assert.match(entries[0].attemptId, /^[a-f0-9-]{36}$/)
    assert.deepEqual(entries[0], {
      ...identity,
      threadId,
      turnId,
      acceptedSeq: receipt.acceptedSeq,
      approvalId,
      invocationId,
      attemptId: entries[0].attemptId,
    })
    if (mode === 'sent') return release(respondMethod)
    if (mode === 'drop') {
      // 真实 Host 已落库。一条链路先断线，另一条直接在等待时换对话。
      if (request.decision === 'approve_once') {
        await inspect('globalThis.harnessWorkspaceCardDisconnect()')
        await hasText('审批结果未确认')
      }
      await remountWithAttempt()
      await release(respondMethod)
    } else await remountWithAttempt()
    assert.deepEqual(await inspect(attempts), entries)
  }
  async function verifyDecision(
    target: ApprovalTarget,
    recorded: ApprovalRespondResult | null,
    lost: boolean,
  ) {
    const label =
      recorded?.decision === 'approve_once' ? '已记录批准' : '原审批已记录拒绝'
    const expectedText = recorded
      ? `${label}（审批记录序号 ${recorded.decidedSeq}）`
      : '当前尚未查到持久决定'
    if (lost) {
      await hasText(target.turnId)
      await click('核对审批回执')
      expected.push([{ method: receiptMethod, params: target }])
      await hasText(expectedText)
      if (!recorded) {
        await remountWithAttempt()
        await click('核对审批回执')
        expected.push([{ method: receiptMethod, params: target }])
      }
    }
    await hasText(expectedText)
    if (!lost)
      await finishWatch(
        recorded?.decision === 'approve_once' ? 'approved' : 'rejected',
      )
    await verify()
    assert.equal(
      await inspect(`${panel}.textContent.includes('批准一次')`),
      false,
    )
    assert.equal(
      await inspect(`${panel}.textContent.includes('核对审批回执')`),
      !recorded,
    )
    const remaining = await inspect(attempts)
    assert(Array.isArray(remaining))
    assert.equal(remaining.length, recorded ? 0 : 1)
  }
  async function unmount() {
    await inspect('globalThis.unmountHarnessProgress()')
    await text('')
    await verify()
  }
  async function verifyAutomatic(automatic: number) {
    assert(automatic >= 1)
    assert.equal(
      await inspect(`${root}.querySelector('.browser-turn-interrupt')`),
      null,
    )
    assert.equal(
      await inspect(`!!${panel}?.querySelector('.browser-approval-actions')`),
      false,
    )
    console.log(
      `Signed Browser root follow PASS, ${automatic} automatic reads, no manual refresh`,
    )
  }
  async function heldStatus() {
    const result = BrowserTurnApprovalReadResultSchema.parse(
      await inspect(
        `globalThis.harnessWorkspaceCardHeldResult('${statusMethod}')`,
      ),
    )
    assert.equal(result.snapshot.turn.threadId, original.threadId)
    assert.equal(result.snapshot.turn.turnId, original.turnId)
    assert.equal(result.snapshot.turn.acceptedSeq, original.acceptedSeq)
    return result
  }
  async function verifyApprovalDuringRead(propose: () => Promise<void>) {
    // 首个快照没有审批。等待真实委派提议提交后再放行旧快照，不让用户刷新。
    const before = await heldStatus()
    assert.equal(before.pendingApproval, null)
    await propose()
    await until('globalThis.harnessDelegationHints.includes("watching")')
    await inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${statusMethod}')`,
    )
    await release(statusMethod)
    await until(
      `globalThis.harnessWorkspaceCardHasHeldResponse('${statusMethod}')`,
    )
    await until(
      `${root}.querySelector('.browser-turn-progress')?.dataset.mode === 'watching'`,
    )
    assert.equal(await inspect(panel), null)
    const next = await heldStatus()
    assert(next.snapshot.throughSeq > before.snapshot.throughSeq)
    assert(next.pendingApproval)
    console.log(
      'Signed Browser root PASS (approval during initial read, collapsed details)',
    )
    return next
  }
  async function verifyEmpty() {
    await text('')
    assert.equal(await inspect(panel), null)
    assert.equal(await inspect(storage), null)
    assert.deepEqual(await inspect(calls), [])
  }
  await verifyEmpty()
  return {
    inspect,
    verifyEmpty,
    unmount,
    admission: browserAdmissionProbe(inspect, identity),
    submit: (
      target: number,
      closed: number,
      drop: LostBrowserStart,
      publishedExpert = false,
      discoveryProbe?: MountedDiscoveryProbe,
    ) =>
      submitFromSidebar(
        inspect,
        target,
        closed,
        drop,
        publishedExpert,
        discoveryProbe,
      ),
    answer,
    follow,
    verifyDecision,
    async verifyStale() {
      await click('批准一次')
      await hasText('原审批已处理或已失效')
      share(statusMethod)
      await verify(1)
      assert.deepEqual(await inspect(attempts), [])
    },
    async verifyPending(
      receipt: TurnStartResult,
      remount: boolean,
      propose?: () => Promise<void>,
    ) {
      original = receipt
      await text(entry)
      assert.deepEqual(await inspect(storage), {
        ...identity,
        receipt,
        admissionOrder: 1,
      })
      assert.deepEqual(await inspect(calls), [])
      if (remount) {
        // 暂扣真实响应并切换对话。原连接必须退出，迟到的待批提示不能进入新视图。
        await hold(entry, statusMethod)
        await text('网页摘要 · 查询中收起')
        await inspect('globalThis.changeHarnessConversation()')
        await text(entry)
        await verifyOpen(0)
        await release(statusMethod)
        await text(entry)
      }
      await hold(entry, statusMethod)
      const initial = propose
        ? await verifyApprovalDuringRead(propose)
        : await heldStatus()
      assert(initial.pendingApproval)
      await release(statusMethod)
      await text(pending)
      for (const value of [
        '确认本次 Browser 委派',
        '委派一次浏览器任务',
        '读取当前已授予的 Tab',
        '有效期至',
        receipt.turnId,
        '批准一次',
        '拒绝',
      ])
        await hasText(value)
      assert.equal(
        await inspect(
          `${root}.querySelector('.browser-turn-progress').contains(${panel})`,
        ),
        false,
      )
      await verifyOpen(1)
      await until(
        `${root}.querySelector('.browser-turn-progress')?.dataset.mode === 'watching'`,
      )
      const dot = `${root}.querySelector('[data-state="running"] [data-state="warning"]')`
      assert.equal(await inspect(`${dot}?.getAttribute('aria-hidden')`), 'true')
      assert.notEqual(
        await inspect(`getComputedStyle(${dot}, '::after').content`),
        'none',
      )
      if (remount) {
        const { threadId, turnId, acceptedSeq } = receipt
        const params = { threadId, turnId, acceptedSeq }
        await verifyDelegationRecovery(inspect, params)
        share(readDelegation, readDelegation)
        expected.push([
          watchDelegation,
          statusMethod,
          readDelegation,
          readDelegation,
        ])
        await verify(1)
        await hasText('批准一次')
        await hasText('拒绝')
        await click('收起')
        await text(entry)
        await verify()
        await click(entry)
        await text(pending)
        await verifyOpen(1)
      }
      return initial.pendingApproval
    },
    async verifyRoot(
      receipt: TurnStartResult,
      summary: string | null | undefined,
      { remount = false, reopen = false, snapshotFailed = false } = {},
    ) {
      // 只有重新进入或单纯的 Tab 撤权（没有线程提交）需要点击。实际结算必须自动到达。
      const outcome = snapshotFailed
        ? 'failed'
        : summary === null
          ? 'rejected'
          : 'approved'
      await finishWatch(outcome)
      if (reopen) {
        await click(entry)
        expected.push([watchDelegation, statusMethod])
      } else if (summary === undefined) {
        await click('刷新')
        share(statusMethod)
      }
      await text(
        summary === undefined ? '网页摘要 · 运行中刷新收起' : completed,
      )
      const automatic = await verify(summary === undefined ? 1 : 0)
      if (!reopen && summary !== undefined) await verifyAutomatic(automatic)
      assert.equal(
        await inspect(`${root}.querySelector('[data-state="warning"]')`),
        null,
      )
      if (summary !== undefined) {
        await verifySummary(summary, remount)
        await verifyBrowserDelegation(
          inspect,
          receipt,
          outcome,
          () => verifyRead(readDelegation),
          remount,
        )
      }
      assert.deepEqual(await inspect(storage), {
        ...identity,
        receipt,
        admissionOrder: 1,
      })
      await unmount()
      const description =
        summary === undefined
          ? 'grant revoked'
          : summary === null
            ? 'no eligible summary'
            : 'original root summary'
      console.log(
        `Signed Browser sidebar PASS (${description}), connections: ${expected.length}, all sockets released`,
      )
    },
  }
}

/** Modal 的 Portal 可以向 React 父组件冒泡。Esc 只退出确认，原详情和触发按钮必须保留。 */
export async function verifyRiskEscape(
  inspect: Inspect,
  dialog: string,
  trigger: string,
  method: string,
) {
  const { until } = progressControls(inspect)
  const count = `harnessWorkspaceCardCalls.filter(x=>x.method===${JSON.stringify(method)}).length`
  const prior = await inspect(count)
  await until(
    `${dialog}?.hasAttribute('data-harness-risk') && ${dialog}.contains(document.activeElement)`,
  )
  await inspect(
    `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`,
  )
  await until(`!${dialog} && document.activeElement===${trigger}`)
  assert.equal(await inspect(count), prior)
}
