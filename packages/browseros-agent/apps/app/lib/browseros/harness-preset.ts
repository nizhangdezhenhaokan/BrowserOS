import type {
  ChatRecord,
  ChatSubmitChannel,
} from '@browseros/harness-client-ui/thread-history'
import { matchesChatReceipt } from '@browseros/harness-protocol/app/chat-turn'
import {
  sameCatalogModel,
  sameChatSelection,
} from '@browseros/harness-protocol/app/preset'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  type ModelDirectoryClient,
  readHarnessModels,
} from './harness-model-list'
import { withShortHarnessConnection } from './harness-short-connection'
import { isRegularHarnessWindow } from './harness-sidebar-progress'

/** 目录同代且组合完整才发布。顺序读只占用一个在途名额。 */
export async function readHarnessPresets(
  client: ModelDirectoryClient,
  signal: AbortSignal,
) {
  const catalog = await readHarnessModels(client, signal)
  const presets = await client.request('preset/list', {}, { signal })
  signal.throwIfAborted()
  if (
    catalog.catalogRevision !== presets.catalogRevision ||
    presets.presets.some(
      (row) =>
        !catalog.models.some((model) =>
          sameCatalogModel(row.selection.model, model),
        ),
    ) ||
    catalog.models.some(
      (model) =>
        !presets.presets.some((row) =>
          sameCatalogModel(row.selection.model, model),
        ),
    )
  )
    throw new Error('原生配置已变化，请重新读取')
  return { ...presets, models: catalog.models }
}

export async function readSettingsPresets(signal: AbortSignal) {
  if (!(await isRegularHarnessWindow())) throw new Error('当前窗口不可用')
  return withShortHarnessConnection(
    signal,
    () => createBrowserOSHarnessClient(),
    readHarnessPresets,
  )
}

async function readApplied(
  client: ModelDirectoryClient,
  { request, receipt }: ChatRecord,
  signal: AbortSignal,
) {
  if (!receipt) throw new Error('等待接纳核对')
  const found = await client.request(
    'chat/turn/admission',
    { ...request, includeConfiguration: true },
    { signal },
  )
  signal.throwIfAborted()
  if (
    !found.receipt ||
    !matchesChatReceipt(request, found.receipt) ||
    found.receipt.turnId !== receipt.turnId ||
    !found.configuration ||
    (request.selection &&
      !sameChatSelection(request.selection, found.configuration))
  )
    throw new Error('无法确认原配置')
  return found.configuration
}

export function bindPresetReads(
  client: ModelDirectoryClient,
  lifetime: AbortSignal,
): Pick<ChatSubmitChannel, 'presets' | 'applied'> {
  const bound = (signal: AbortSignal) =>
    AbortSignal.any([lifetime, signal, AbortSignal.timeout(10_000)])
  return {
    presets: (signal) => readHarnessPresets(client, bound(signal)),
    applied: (record, signal) => readApplied(client, record, bound(signal)),
  }
}
