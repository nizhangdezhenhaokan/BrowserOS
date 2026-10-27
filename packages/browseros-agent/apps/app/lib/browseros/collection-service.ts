export const COLLECTION_QUEUE_NAMES = [
  '财务报账审核',
  '最晚付款日审核',
  '预算处项目评审',
  '商旅报销审核',
] as const

export const COLLECTION_SERVICE_STATES = {
  unavailable: '当前版本不支持',
  starting: '正在启动',
  ready: '运行正常',
  unhealthy: '健康检查异常',
  retrying: '等待重启',
  port_conflict: '端口冲突',
  failed: '启动失败',
  stopping: '正在关闭',
} as const

type CollectionServiceState = keyof typeof COLLECTION_SERVICE_STATES

export interface CollectionServiceStatus {
  state: CollectionServiceState
  error?: string
  pid?: number
  restarts?: number
  maxRestarts?: number
  logDirectory?: string
  queues: Record<string, boolean>
}

export function parseCollectionServiceStatus(
  value: unknown,
): CollectionServiceStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { state: 'unavailable', queues: {} }
  }
  const data = value as Record<string, unknown>
  const state =
    typeof data.state === 'string' &&
    Object.hasOwn(COLLECTION_SERVICE_STATES, data.state)
      ? (data.state as CollectionServiceState)
      : 'unavailable'
  const rawQueues =
    data.queues && typeof data.queues === 'object' ? data.queues : {}
  const queues = Object.fromEntries(
    COLLECTION_QUEUE_NAMES.map((name) => [
      name,
      (rawQueues as Record<string, unknown>)[name] === true,
    ]),
  )
  return {
    // Never display ready if the native snapshot lacks any named queue.
    state:
      state === 'ready' && COLLECTION_QUEUE_NAMES.some((name) => !queues[name])
        ? 'unhealthy'
        : state,
    error: typeof data.error === 'string' ? data.error : undefined,
    pid: typeof data.pid === 'number' ? data.pid : undefined,
    restarts: typeof data.restarts === 'number' ? data.restarts : undefined,
    maxRestarts:
      typeof data.max_restarts === 'number' ? data.max_restarts : undefined,
    logDirectory:
      typeof data.log_directory === 'string' ? data.log_directory : undefined,
    queues,
  }
}
