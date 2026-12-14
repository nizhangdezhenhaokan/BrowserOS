import { type FC, useEffect, useState } from 'react'
import { getBrowserOSAdapter } from '@/lib/browseros/adapter'
import {
  COLLECTION_QUEUE_NAMES,
  COLLECTION_SERVICE_STATES,
  type CollectionServiceStatus,
  parseCollectionServiceStatus,
} from '@/lib/browseros/collection-service'
import { BROWSEROS_PREFS } from '@/lib/browseros/prefs'

export const CollectionServiceCard: FC = () => {
  const [status, setStatus] = useState<CollectionServiceStatus | null>(null)

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      let next: CollectionServiceStatus
      try {
        const pref = await getBrowserOSAdapter().getPref(
          BROWSEROS_PREFS.COLLECTION_SERVICE_STATUS,
        )
        next = parseCollectionServiceStatus(pref?.value)
      } catch {
        next = { state: 'unavailable', queues: {} }
      }
      if (!disposed) {
        setStatus(next)
        timer = setTimeout(poll, 2000)
      }
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [])

  return (
    <div className="rounded-xl border border-border bg-card p-6 shadow-sm">
      <div className="flex items-center justify-between gap-4">
        <h3 className="font-semibold text-lg">取数服务</h3>
        <span
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 text-sm"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${
              status?.state === 'ready'
                ? 'bg-green-500'
                : status?.state === 'failed' ||
                    status?.state === 'port_conflict'
                  ? 'bg-destructive'
                  : 'bg-muted-foreground'
            }`}
          />
          {status ? COLLECTION_SERVICE_STATES[status.state] : '正在读取状态'}
        </span>
      </div>
      {/* 只有读取到旧服务状态时才展示生命周期及诊断说明。 */}
      {status && status.state !== 'unavailable' && (
        <>
          <p className="mt-2 text-muted-foreground text-sm">
            浏览器启动时自动运行，退出时关闭。服务异常不影响浏览器使用。
          </p>
          {status.state === 'port_conflict' && (
            <p className="mt-3 text-destructive text-sm">
              本地端口 27084
              已被占用。请检查占用程序，释放端口后重新启动浏览器。
            </p>
          )}
          {status.state === 'failed' && (
            <p className="mt-3 text-destructive text-sm">
              取数服务未能运行，请查看日志。重新启动浏览器后会再次尝试。
            </p>
          )}
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            {COLLECTION_QUEUE_NAMES.map((name) => (
              <div
                key={name}
                className="flex justify-between gap-3 rounded-md bg-muted/40 px-3 py-2"
              >
                <dt>{name}</dt>
                <dd className="text-muted-foreground">
                  {status.queues[name] ? '已就绪' : '未就绪'}
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 space-y-2 text-muted-foreground text-xs">
            {status.restarts !== undefined && (
              <p>
                自动重启：{status.restarts} / {status.maxRestarts ?? 3}
                {status.pid ? ` · 进程 PID：${status.pid}` : ''}
              </p>
            )}
            {status.logDirectory && (
              <p className="break-all">日志位置：{status.logDirectory}</p>
            )}
            {status.error && (
              <p className="break-words">最近错误：{status.error}</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
