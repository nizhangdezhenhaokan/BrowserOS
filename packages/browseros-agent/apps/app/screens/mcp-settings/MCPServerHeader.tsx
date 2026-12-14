import { Check, Copy, Loader2, RefreshCw } from 'lucide-react'
import { type FC, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MCP_SERVER_RESTARTED_EVENT } from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import { ServerPortEditor } from './ServerPortEditor'
import { waitForServerHealth } from './server-health'

export interface MCPServerHeaderProps {
  serverUrl: string | null
  isLoading: boolean
  error: string | null
  onServerRestart?: () => void
}

export const MCPServerHeader: FC<MCPServerHeaderProps> = ({
  serverUrl,
  isLoading,
  error,
  onServerRestart,
}) => {
  const [isCopied, setIsCopied] = useState(false)
  const [isRestarting, setIsRestarting] = useState(false)
  // 只有本轮确认的旧端点才可以复制、编辑或请求重启。
  const canUseEndpoint = Boolean(serverUrl) && !isLoading && !error

  const handleCopy = async () => {
    if (!canUseEndpoint || !serverUrl) return
    try {
      await navigator.clipboard.writeText(serverUrl)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch {
      // Clipboard API failed
    }
  }

  const handleRestart = async () => {
    if (!canUseEndpoint || isRestarting) return
    setIsRestarting(true)
    try {
      const { getBrowserOSAdapter } = await import('@/lib/browseros/adapter')
      const { BROWSEROS_PREFS } = await import('@/lib/browseros/prefs')
      const adapter = getBrowserOSAdapter()
      await adapter.setPref(BROWSEROS_PREFS.RESTART_SERVER, true)

      const healthy = await waitForServerHealth()
      if (healthy) {
        track(MCP_SERVER_RESTARTED_EVENT)
        toast.success('服务器已重启')
        onServerRestart?.()
      } else {
        toast.error('服务器没有响应，请尝试重启浏览器。')
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重启服务器失败')
    } finally {
      setIsRestarting(false)
    }
  }

  return (
    <div className="rounded-xl border border-border bg-card p-6 shadow-sm transition-all hover:shadow-md">
      <h3 className="font-semibold text-lg">MCP 服务器</h3>
      <p className="mb-4 text-muted-foreground text-sm">
        通过 MCP 协议，将 GensideAI 的浏览器能力提供给其他智能体和应用。
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <span className="whitespace-nowrap font-medium text-sm">
          服务器 URL：
        </span>
        <div className="flex flex-1 items-center gap-2">
          <div className="flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm sm:max-w-md">
            {isLoading ? (
              <span className="text-muted-foreground">正在加载……</span>
            ) : error ? (
              <span className="text-destructive">{error}</span>
            ) : (
              serverUrl
            )}
          </div>
          <Button
            variant="outline"
            size="icon"
            onClick={handleCopy}
            disabled={!canUseEndpoint}
            className="shrink-0"
            title="复制 URL"
          >
            {isCopied ? (
              <Check className="h-4 w-4 text-green-600" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </Button>
          <Button
            variant="outline"
            size="icon"
            onClick={handleRestart}
            disabled={!canUseEndpoint || isRestarting}
            className="shrink-0"
            title="重启服务器"
          >
            {isRestarting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
          </Button>
          {canUseEndpoint && (
            <ServerPortEditor onPortChanged={onServerRestart} />
          )}
        </div>
      </div>
    </div>
  )
}
