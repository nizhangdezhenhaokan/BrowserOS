import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  ExpertTurnSelection,
  ExpertTurnTarget,
  ExpertTurnView,
} from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { expertTextDigest } from '../../../core/src/runtime/expert-turn'
import { withSqliteFile } from './core-sqlite-harness'
import { startBrowserPresetProvider } from './deepseek-sse'
import { expertSendFixture } from './expert-turn'
import { owner, profileBinding, start } from './native-expert-host'
import { startNativeExpertFixture } from './native-product-experts'

export type Wire = Awaited<ReturnType<ReturnType<typeof start>['connect']>>
const read = 'expert/turn/read'
const submit = 'expert/turn/start'
const text = '  保留这条原文\n包含 "引号" 和 🔔  '
export async function until(
  wire: Wire,
  target: ExpertTurnTarget,
  condition: (view: ExpertTurnView) => boolean,
) {
  const timeout = AbortSignal.timeout(6000)
  for (;;) {
    const view = await wire.result(read, target)
    if (condition(view) || isTerminalTurnStatus(view.status)) return view
    timeout.throwIfAborted()
    await Bun.sleep(12)
  }
}

export type ExpertCase = {
  path: string
  host: ReturnType<typeof start>
  panel: Wire
  other: Wire
  selection: ExpertTurnSelection
  endpoint: Awaited<ReturnType<typeof startNativeExpertFixture>>
  send: ReturnType<typeof expertSendFixture>
  model: Awaited<ReturnType<typeof startBrowserPresetProvider>>
}
export function withExpertTurn(
  composition: 'static' | 'cordis',
  work: (fixture: ExpertCase) => Promise<void>,
  {
    change,
    beforeTaskCredential,
    beforeReadCredential,
    allowRead = false,
    allowCancel = false,
    beforeCancelCredential,
  }: {
    change?: Parameters<typeof startBrowserPresetProvider>[2]
    allowRead?: boolean
    allowCancel?: boolean
    beforeCancelCredential?: () => Promise<void>
    beforeReadCredential?: () => Promise<void>
    beforeTaskCredential?: () => Promise<void>
  } = {},
) {
  return withSqliteFile(async (path) => {
    const send = expertSendFixture(allowRead, allowCancel)
    await using endpoint = await startNativeExpertFixture(
      profileBinding,
      'preset',
      undefined,
      send,
    )
    const model = await startBrowserPresetProvider(path, undefined, change)
    const options = await endpoint.options()
    const host = start(
      path,
      composition,
      {
        ...options,
        async credentialSource(reference, signal) {
          if (reference === 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_FIXTURE')
            await beforeTaskCredential?.()
          if (reference === 'HARNESS_NATIVE_EXPERT_READ_TOKEN_FIXTURE')
            await beforeReadCredential?.()
          if (reference === 'HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_FIXTURE')
            await beforeCancelCredential?.()
          return options.credentialSource(reference, signal)
        },
      },
      model.config,
    )
    try {
      await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
      const panel = await host.connect()
      const other = await host.connect()
      await host.experts.drain()
      const directory = await panel.result('agent/list', {})
      expect(directory.expertTextTasks).toBe(true)
      const [entry] = directory.experts
      assert(entry)
      const { expertId, expertRevision } = entry
      const selection = { expertId, expertRevision }
      await work({ path, host, panel, other, selection, endpoint, send, model })
    } finally {
      await host.close()
      model.server.stop(true)
    }
    expect(owner(path)).toBeNull()
  })
}

export async function newTask(
  panel: Wire,
  selection: ExpertTurnSelection,
  value = text,
) {
  const {
    thread: { threadId },
  } = await panel.result('expert/turn/thread/create', selection)
  const request = {
    ...selection,
    threadId,
    clientRequestId: crypto.randomUUID(),
    text: value,
  }
  const { text: original, ...identity } = request
  const query = { ...identity, textDigest: expertTextDigest(original) }
  const receipt = await panel.result(submit, request)
  const target = {
    ...query,
    turnId: receipt.turnId,
    acceptedSeq: receipt.acceptedSeq,
  }
  return { request, query, receipt, target }
}

export async function approved(
  { panel, selection, send }: ExpertCase,
  mode: 'task' | 'lost' | 'message' = 'task',
) {
  send.mode(mode)
  const { target: original } = await newTask(panel, selection)
  const { pending } = await until(panel, original, (v) => !!v.pending)
  assert(pending)
  await panel.result('expert/turn/approval/respond', {
    ...original,
    approvalId: pending.approvalId,
    invocationId: pending.invocationId,
    decision: 'approve_once',
  })
  const first = await until(panel, original, () => false)
  const target = {
    ...original,
    taskId:
      first.reply?.kind === 'task' ? first.reply.taskId : crypto.randomUUID(),
  }
  return { target, first, original }
}
