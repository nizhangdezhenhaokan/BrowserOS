import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'

/** 只有旧 Host 或显式未启用此能力可降级。授权、目标、证据错误均须保留。 */
export function unsupportedHarnessCapability(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return false
  const details = HarnessErrorDataSchema.safeParse(error.data)
  return (
    error.code === JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND ||
    (details.success &&
      details.data.code === HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED)
  )
}

/** 提取 DeepSeek Connection 的抖动退避。离开当前视图时立即解除等待。 */
export function waitForHarnessReconnect(
  attempt: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  const cap = Math.min(10_000, 500 * 2 ** Math.max(0, attempt - 1))
  const ms = cap / 2 + Math.random() * (cap / 2)
  return new Promise((resolve) => {
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}
