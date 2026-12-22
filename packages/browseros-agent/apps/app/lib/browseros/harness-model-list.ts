import type { ModelListResult } from '@browseros/harness-protocol/app/model'
import type { createBrowserOSHarnessClient } from './harness-connection'

export type ModelDirectoryClient = Pick<
  ReturnType<typeof createBrowserOSHarnessClient>,
  'request'
>

/** 只借用本面板的签名连接。Profile 和主体由兑换票据确定，调用方不能指定。 */
export async function readHarnessModels(
  client: ModelDirectoryClient,
  signal: AbortSignal,
): Promise<ModelListResult> {
  signal.throwIfAborted()
  const models = await client.request('model/list', {}, { signal })
  signal.throwIfAborted()
  return models
}
