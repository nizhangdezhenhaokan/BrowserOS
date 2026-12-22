/// <reference path="../../../../../apps/app/lib/browseros/chrome-browser-os.d.ts" />

import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import {
  isTerminalTurnStatus,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  type HarnessLifecycleEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
} from '@browseros/harness-protocol/native/client-connection'
import {
  createHarnessBrowserTurnClient,
  grantHarnessBrowserSnapshot,
  prepareHarnessBrowserTurn,
} from '../../../../../apps/app/lib/browseros/harness-browser-turn'
import {
  createBrowserOSHarnessClient,
  requestBrowserOSHarnessConnection,
} from '../../../../../apps/app/lib/browseros/harness-connection'
import {
  chooseHarnessWorkspace,
  createHarnessWorkspaceTaskClient,
  revokeHarnessWorkspace,
} from '../../../../../apps/app/lib/browseros/harness-workspace-task'

import { expertHistoryFixture } from './native-expert-history-fixture'

/** 在 Chromium 安装的扩展页面执行，只返回连接证据。 */
async function runProbe() {
  const grant = await requestBrowserOSHarnessConnection()
  const open = () => {
    const socket = new WebSocket(`ws://127.0.0.1:${grant.port}/harness/ws`, [
      NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
      `${NATIVE_CLIENT_TICKET_PREFIX}${grant.ticket}`,
    ])
    return new Promise<boolean>((resolve) => {
      let accepted = false
      socket.addEventListener(
        'open',
        () => {
          accepted = socket.protocol === NATIVE_CLIENT_WEBSOCKET_PROTOCOL
          socket.close()
        },
        { once: true },
      )
      socket.addEventListener('close', () => resolve(accepted), { once: true })
    })
  }
  const firstAccepted = await open()
  const replayAccepted = await open()
  const client = createBrowserOSHarnessClient()
  try {
    const initial = await client.connect()
    const firstPing = await client.request('health/ping', undefined)
    const resumed = await client.reconnect()
    const secondPing = await client.request('health/ping', undefined)
    const { harnessProductThreads } = globalThis as typeof globalThis & {
      harnessProductThreads?: {
        selectedId: string
        foreignId: string
        directory?: boolean
      }
    }
    const product = harnessProductThreads
      ? await verifyProductReads(client, harnessProductThreads)
      : undefined
    return {
      firstAccepted,
      replayAccepted,
      port: grant.port,
      hostEpoch: grant.hostEpoch,
      initial,
      resumed,
      firstPing,
      secondPing,
      product,
    }
  } finally {
    client.close()
  }
}

/** 读取预置真实线程，并保留访问越界及写入请求的返回码。 */
async function verifyProductReads(
  client: ReturnType<typeof createBrowserOSHarnessClient>,
  {
    selectedId,
    foreignId,
    directory,
  }: { selectedId: string; foreignId: string; directory?: boolean },
) {
  const list = await client.request(
    'thread/list',
    directory ? { limit: 32 } : {},
  )
  const selected = await client.request('thread/read', { threadId: selectedId })
  const lookup = {
    clientRequestId: 'foreign-workspace-admission',
    workspaceId: crypto.randomUUID(),
    path: 'fixture.txt',
  }
  const hiddenWatch = []
  if (directory) {
    for (const threadId of [
      foreignId,
      'internal-browser',
      'internal-query',
      'internal-control',
    ]) {
      hiddenWatch.push(
        await failureCode(
          client.request('history/watch', { threadId, throughSeq: 1 }),
        ),
      )
    }
  }
  return {
    ...(directory && {
      visibility: {
        search: await failureCode(
          client.request('thread/list', { query: '原生' }),
        ),
        internal: await failureCode(
          client.request('thread/list', { includeInternal: true }),
        ),
        child: await failureCode(
          client.request('thread/read', { threadId: 'internal-browser' }),
        ),
        query: await failureCode(
          client.request('thread/read', { threadId: 'internal-query' }),
        ),
        control: await failureCode(
          client.request('thread/read', { threadId: 'internal-control' }),
        ),
        history: await failureCode(
          client.request('history/read', { threadId: selectedId }),
        ),
        hiddenHistory: await Promise.all(
          [
            foreignId,
            'internal-browser',
            'internal-query',
            'internal-control',
          ].map((threadId) =>
            failureCode(
              client.request('history/read', { threadId, throughSeq: 1 }),
            ),
          ),
        ),
        hiddenWatch,
        futureWatch: await failureCode(
          client.request('history/watch', {
            threadId: selectedId,
            throughSeq: selected.throughSeq + 1,
          }),
        ),
        future: await failureCode(
          client.request('history/read', {
            threadId: selectedId,
            throughSeq: selected.throughSeq + 1,
          }),
        ),
        events: await failureCode(
          client.request('events/read', { threadId: selectedId, afterSeq: 0 }),
        ),
        resume: await failureCode(
          client.request('thread/resume', { threadId: selectedId }),
        ),
      },
    }),
    ids: list.items.map(({ threadId }) => threadId),
    nextCursor: list.nextCursor,
    id: selected.thread.threadId,
    title: selected.thread.title,
    foreign: await failureCode(
      client.request('thread/read', { threadId: foreignId }),
    ),
    foreignAdmission: await failureCode(
      client.request('workspace/read/admission', {
        ...lookup,
        threadId: foreignId,
      }),
    ),
    unrelatedAdmission: await failureCode(
      client.request('workspace/read/admission', {
        ...lookup,
        threadId: selectedId,
      }),
    ),
    write: await failureCode(client.request('thread/create', {})),
  }
}

async function failureCode(operation: Promise<unknown>) {
  try {
    await operation
    return null
  } catch (error) {
    if (error instanceof Error && 'data' in error)
      return (error.data as { code?: string } | undefined)?.code ?? null
    throw error
  }
}

/** 用同一条签名连接验收先订阅线程、再监听授予的实际交付。 */
export async function verifyWorkspaceSubscriptionBudget({
  selectedId,
  foreignId,
  filename,
}: {
  selectedId: string
  foreignId: string
  filename: string
}) {
  const notifications: HarnessServerNotification[] = []
  const applied: HarnessLifecycleEvent[] = []
  const client = createBrowserOSHarnessClient((notification) => {
    notifications.push(notification)
  })
  const consumer = {
    applyEvent(event: HarnessLifecycleEvent) {
      applied.push(event)
    },
  }
  const deadline = AbortSignal.timeout(8_000)
  async function waitUntil(ready: () => boolean) {
    while (!ready()) {
      deadline.throwIfAborted()
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  try {
    const initial = await client.connect()
    const { workspaceId } = await client.request(
      'workspace/read/grant/current',
      undefined,
    )
    if (!workspaceId) throw new Error('验收授予未就绪')
    const first = await client.request(
      'workspace/read/thread/create',
      undefined,
    )
    const second = await client.request(
      'workspace/read/thread/create',
      undefined,
    )
    const { threadId } = first.thread
    const secondId = second.thread.threadId
    const denied = {
      ordinary: await failureCode(
        client.request('thread/subscribe', {
          threadId: selectedId,
          afterSeq: 0,
        }),
      ),
      foreign: await failureCode(
        client.request('thread/subscribe', {
          threadId: foreignId,
          afterSeq: 0,
        }),
      ),
      eventsRead: await failureCode(
        client.request('events/read', { threadId, afterSeq: 0 }),
      ),
    }
    const primary = await client.subscribeThread(
      { threadId, afterSeq: first.throughSeq },
      consumer,
    )
    const binding = primary.binding
    if (!binding) throw new Error('原线程未订阅')
    const extra = { threadId: secondId, afterSeq: 0 }
    const beforeWatch = await failureCode(
      client.request('thread/subscribe', extra),
    )
    const watching = await client.request(
      'workspace/read/grant/watch',
      undefined,
    )
    const overBudget = await failureCode(
      client.request('thread/subscribe', extra),
    )
    const receipt = await client.request('workspace/read/start', {
      threadId,
      workspaceId,
      clientRequestId: crypto.randomUUID(),
      path: filename,
    })
    await waitUntil(() =>
      applied.some(
        (event) =>
          event.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED &&
          event.turnId === receipt.turnId,
      ),
    )
    const target = { threadId, turnId: receipt.turnId }
    const preview = await client.request('workspace/read/result', target)
    const revoked = await revokeHarnessWorkspace(workspaceId)
    await waitUntil(() =>
      notifications.some(
        ({ method }) => method === 'workspace/read/grant/changed',
      ),
    )
    const bindingAfterRevoke = primary.binding
    const afterRevoke = await client.request(
      'workspace/read/grant/current',
      undefined,
    )
    const previewDenied = await failureCode(
      client.request('workspace/read/result', target),
    )
    const settled = await client.request('turn/read', target)
    await primary.unsubscribe()
    const successor = await client.subscribeThread(extra, consumer)
    await waitUntil(() =>
      applied.some(
        (event) =>
          event.type === HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED &&
          event.threadId === secondId,
      ),
    )
    return {
      transport: initial.capabilities.transport,
      primaryBoundary: first.throughSeq,
      binding,
      bindingAfterRevoke,
      successor: successor.binding,
      denied,
      beforeWatch,
      watching,
      overBudget,
      receipt,
      preview,
      revoked,
      afterRevoke,
      previewDenied,
      settled,
      notifications,
    }
  } finally {
    client.close()
  }
}

/** 以卡片原回执只读观察实际结算和预览。 */
async function readWorkspaceProbe(
  receipt: TurnStartResult,
  includePreview = true,
) {
  const client = createHarnessWorkspaceTaskClient()
  try {
    const deadline = AbortSignal.timeout(8_000)
    await client.reconnect()
    while (true) {
      const snapshot = await client.read(receipt, deadline)
      if (isTerminalTurnStatus(snapshot.turn.status)) {
        if (!includePreview) return snapshot
        // 正式扩展 Client 查询原结果，换取连接票后再读同一份预览。
        const preview = await client.readResult(receipt)
        await client.reconnect()
        const repeatedPreview = await client.readResult(receipt)
        return { snapshot, preview, repeatedPreview }
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  } finally {
    client.close()
  }
}

/** 卡片撤权后，用测试脚本持有的原凭据核对原任务和结果。 */
async function verifyWorkspaceAfterRevoke(
  original: Parameters<
    ReturnType<typeof createHarnessWorkspaceTaskClient>['readAdmission']
  >[0],
  receipt: TurnStartResult,
) {
  const client = createHarnessWorkspaceTaskClient()
  try {
    const workspaceId = await client.readCurrentGrant(
      AbortSignal.timeout(8_000),
    )
    const preview = await failureCode(client.readResult(receipt))
    const restored = await client.readAdmission(
      original,
      AbortSignal.timeout(8_000),
    )
    if (!restored) throw new Error('撤权后缺少原接纳回执')
    return {
      workspaceId,
      preview,
      turnId: restored.saved.receipt.turnId,
      status: restored.status,
      admission: restored.saved.receipt,
    }
  } finally {
    client.close()
  }
}

/** 无界面验收从真实签名连接读取夹具已安装的授权。 */
async function readWorkspaceGrantProbe() {
  const client = createHarnessWorkspaceTaskClient()
  try {
    return await client.readCurrentGrant(AbortSignal.timeout(8_000))
  } finally {
    client.close()
  }
}

/** 在真实签名页用同一原授予和请求键提交，第二次只返回原回执。 */
async function submitBrowserTurnProbe(tabId: number) {
  const grant = await grantHarnessBrowserSnapshot(tabId)
  const client = createHarnessBrowserTurnClient()
  try {
    await client.connect()
    const { thread } = await client.createThread()
    const request = prepareHarnessBrowserTurn({
      threadId: thread.threadId,
      grantId: grant.grantId,
      input: [{ type: 'text', text: '请根据当前页面的快照总结内容' }],
    })
    const receipt = await client.start(request)
    const repeated = await client.start(request)
    return { receipt, repeated, clientRequestId: request.clientRequestId }
  } finally {
    client.close()
  }
}

/** 测试控制页独立发起一次明确取消，历史视图的两条连接始终只有读请求。 */
async function interruptBrowserTurnProbe(
  receipt: Awaited<ReturnType<typeof submitBrowserTurnProbe>>['receipt'],
) {
  const client = createHarnessBrowserTurnClient()
  try {
    await client.connect()
    return await client.interrupt(receipt, AbortSignal.timeout(5000))
  } finally {
    client.close()
  }
}

/** 新 Host 用真实签名 RPC 核对旧代授予，原请求不得被接纳。 */
async function verifyPreviousSnapshotGrant(grantId: string) {
  const client = createHarnessBrowserTurnClient()
  try {
    await client.connect()
    const { thread } = await client.createThread()
    return await failureCode(
      client.start(
        prepareHarnessBrowserTurn({
          threadId: thread.threadId,
          grantId,
          input: [{ type: 'text', text: '核对重启前授予' }],
        }),
      ),
    )
  } finally {
    client.close()
  }
}

/** 只在临时 Profile 建立一次真实读取。故意不写最近回执，随后关闭发起连接。 */
async function submitWorkspaceHistoryFixture(path: string) {
  const client = createBrowserOSHarnessClient()
  try {
    await client.connect()
    const { workspaceId } = await client.request(
      'workspace/read/grant/current',
      undefined,
    )
    if (!workspaceId) throw new Error('原生授予未就绪')
    const {
      thread: { threadId },
    } = await client.request('workspace/read/thread/create', undefined)
    const receipt = await client.request('workspace/read/start', {
      threadId,
      workspaceId,
      clientRequestId: crypto.randomUUID(),
      path,
    })
    return { workspaceId, receipt }
  } finally {
    client.close()
  }
}

Object.assign(globalThis, {
  expertHistoryFixture,
  submitWorkspaceHistoryFixture,
  harnessExtensionProbe: runProbe(),
  harnessSubmitBrowserTurnProbe: submitBrowserTurnProbe,
  harnessInterruptBrowserTurnProbe: interruptBrowserTurnProbe,
  harnessVerifyPreviousSnapshotGrant: verifyPreviousSnapshotGrant,
  harnessChooseWorkspaceProbe: chooseHarnessWorkspace,
  harnessReadWorkspaceGrantProbe: readWorkspaceGrantProbe,
  harnessReadWorkspaceProbe: readWorkspaceProbe,
  harnessWorkspaceSubscriptionBudgetProbe: verifyWorkspaceSubscriptionBudget,
  harnessWorkspaceRevokeProbe: revokeHarnessWorkspace,
  harnessWorkspaceAfterRevokeProbe: verifyWorkspaceAfterRevoke,
})
