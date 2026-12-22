import type {
  PluginMutation,
  PluginReceipt,
} from '@browseros/harness-protocol/app/plugins'

/** 配置只写一次。按原请求回读及按配置恢复均由同一份回执提供。 */
export interface PluginSettingsReader {
  latest(configRevision: string): Promise<readonly PluginReceipt[]>
  receipt(clientRequestId: string): Promise<PluginReceipt | null>
}
export interface PluginSettingsWriter {
  apply(command: PluginMutation): Promise<PluginReceipt | null>
}
