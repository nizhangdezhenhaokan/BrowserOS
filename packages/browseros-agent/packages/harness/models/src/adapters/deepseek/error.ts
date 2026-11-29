import type { ModelFailure } from '@browseros/harness-core-api/ports/model'

/** 只从本地错误表生成摘要，屏蔽响应正文、端点和凭据。 */
const messages = {
  'deepseek-authority': '模型凭据或调用权限已撤销',
  'deepseek-http': '模型服务拒绝请求',
  'deepseek-rate-limit': '模型服务限制请求速率',
  'deepseek-unavailable': '模型服务暂时不可用',
  'deepseek-transport': '模型连接或数据流失败',
  'deepseek-timeout': '等待模型响应超时',
  'deepseek-truncated': '模型响应提前结束',
  'deepseek-malformed': '模型响应格式不符合预期',
  'deepseek-capacity': '模型请求或响应超过容量',
  'deepseek-finish': '模型服务未正常完成本次生成',
} as const

export class DeepSeekFailure extends Error {
  readonly failure: ModelFailure

  constructor(code: keyof typeof messages, retryAfterMs: number | null = null) {
    super(messages[code])
    this.failure = { code, message: messages[code], retryAfterMs }
  }
}
