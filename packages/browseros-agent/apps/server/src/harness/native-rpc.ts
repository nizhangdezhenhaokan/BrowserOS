import { BrowserSnapshotUncertainError } from '@browseros/harness-browser/api'
import {
  NATIVE_BROWSER_CANCEL,
  NATIVE_BROWSER_SNAPSHOT,
  type NativeBrowserExit,
  NativeBrowserExitSchema,
  type NativeBrowserInvocation,
  type NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import type {
  JsonRpcMessage,
  JsonRpcResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

type Snapshot = ReturnType<typeof NativeBrowserSnapshotSchema.parse>
const EXIT_WAIT_MS = 8_000

/** 沿用 DeepSeek 的先登记后发送和统一拒绝清理；本连接仅持有一个原 AX 请求。 */
export function createNativeRpc(send: (message: JsonRpcMessage) => void) {
  type Waiter = {
    readonly request: Snapshot
    readonly markEntered: () => void
    readonly finish: (exit: NativeBrowserExit) => void
    readonly fail: (reason: unknown) => void
    entered: boolean
  }
  let pending: Waiter | undefined
  let stopped = false
  const id = (request: NativeBrowserInvocation) =>
    `host:${request.invocationId}`
  const matches = (
    request: NativeBrowserInvocation,
    evidence: NativeBrowserInvocation,
  ) =>
    request.invocationId === evidence.invocationId &&
    request.grantId === evidence.grantId

  function snapshot(
    request: Snapshot,
    signal: AbortSignal,
    markEntered: () => void,
  ) {
    signal.throwIfAborted()
    if (stopped || pending)
      throw new Error('Native Browser Gateway unavailable')
    return new Promise<NativeBrowserExit>((resolve, reject) => {
      const lose = (reason: unknown) =>
        fail(
          new BrowserSnapshotUncertainError('Native-browser exit unconfirmed', {
            cause: reason,
          }),
        )
      const exitTimer = setTimeout(() => {
        // 超时后封闭本代派发。原 AX 调用仍归 Chromium 管理。
        stopped = true
        lose(new Error('Native-browser exit timed out'))
      }, EXIT_WAIT_MS)
      const detach = () => {
        pending = undefined
        clearTimeout(exitTimer)
        signal.removeEventListener('abort', cancel)
      }
      const fail = (reason: unknown) => {
        detach()
        reject(reason)
      }
      const cancel = () => {
        try {
          send({
            jsonrpc: JSON_RPC_VERSION,
            method: NATIVE_BROWSER_CANCEL,
            params: {
              grantId: request.grantId,
              invocationId: request.invocationId,
            },
          })
        } catch (reason) {
          stopped = true
          lose(reason)
        }
      }
      pending = {
        request,
        entered: false,
        markEntered,
        fail: lose,
        finish(exit) {
          detach()
          resolve(exit)
        },
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        send({
          jsonrpc: JSON_RPC_VERSION,
          id: id(request),
          method: NATIVE_BROWSER_SNAPSHOT,
          params: request,
        })
      } catch (reason) {
        // 发送入口同步拒绝代表帧尚未入单写入者队列。
        fail(reason)
      }
    })
  }

  return {
    snapshot,
    enter(evidence: NativeBrowserInvocation) {
      if (stopped) return
      if (!pending || pending.entered || !matches(pending.request, evidence))
        throw new Error('Unpaired Native Browser entry')
      pending.entered = true
      pending.markEntered()
    },
    receive(response: JsonRpcResponse) {
      if (stopped) return
      const exit = NativeBrowserExitSchema.safeParse(response.result)
      if (
        !pending ||
        response.id !== id(pending.request) ||
        !exit.success ||
        !matches(pending.request, exit.data) ||
        pending.entered !== (exit.data.status === 'exited')
      )
        throw new Error('Unpaired Native Browser exit')
      pending.finish(exit.data)
    },
    close(reason: unknown) {
      stopped = true
      pending?.fail(reason)
    },
  }
}
