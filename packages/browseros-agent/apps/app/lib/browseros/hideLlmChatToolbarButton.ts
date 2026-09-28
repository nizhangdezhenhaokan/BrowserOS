import { getBrowserOSAdapter } from './adapter'
import { BROWSEROS_PREFS } from './prefs'

/**
 * 隐藏原生 Chat 工具栏入口，仅保留 GensideAI Assistant 入口。
 */
export async function hideLlmChatToolbarButton(): Promise<void> {
  try {
    await getBrowserOSAdapter().setPref(BROWSEROS_PREFS.SHOW_LLM_CHAT, false)
  } catch {
    // 非 BrowserOS 环境没有原生偏好设置 API，无需阻断扩展页面加载。
  }
}
