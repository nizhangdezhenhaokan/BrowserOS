import type { FailureCategory } from '@browseros/harness-protocol/app/diagnostics'

export const failures: Record<FailureCategory, string> = {
  permission: '未获授权',
  capacity: '资源不足',
  deadline: '已到期限',
  execution: '执行失败',
  uncertain: '结果未知',
}
