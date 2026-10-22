import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import {
  Activity,
  AlertCircle,
  Bot,
  Loader2,
  Pencil,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export type ExpertAction = 'connect' | 'disconnect' | 'health' | 'delete'
export interface ExpertHealth {
  ok: boolean
  checkedAt: number
}

export function ExpertAgentRow({
  expert,
  action,
  ready,
  health,
  error,
  onConnect,
  onCheck,
  onEdit,
  onDelete,
}: {
  expert: A2AExpert
  action?: ExpertAction
  ready: boolean
  health?: ExpertHealth
  error?: string
  onConnect: () => void
  onCheck: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const busy = !!action || !ready
  const connection = !expert.enabled
    ? 'disconnected'
    : health?.ok === false
      ? 'unhealthy'
      : 'connected'
  const connectionLabel = {
    connected: '已连接',
    disconnected: '未连接',
    unhealthy: '连接异常',
  }[connection]
  const connectionStyle = {
    connected:
      'inline-flex items-center gap-1.5 text-emerald-600 text-xs dark:text-emerald-400',
    disconnected: 'text-muted-foreground text-xs',
    unhealthy: 'text-destructive text-xs',
  }[connection]
  return (
    <div className="flex flex-col gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-4">
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-[var(--accent-orange)]/10 text-[var(--accent-orange)]">
          <Bot className="size-5" />
        </span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words font-medium text-sm">
              {expert.name}
            </span>
            <Badge variant="secondary">A2A {expert.protocol.version}</Badge>
            <span className={connectionStyle}>
              {connection === 'connected' ? (
                <span
                  className="size-1.5 rounded-full bg-emerald-500"
                  aria-hidden
                />
              ) : null}
              {connectionLabel}
            </span>
          </div>
          {expert.card.description ? (
            <p className="line-clamp-2 break-words text-muted-foreground text-xs">
              {expert.card.description}
            </p>
          ) : null}
          <p className="break-all text-muted-foreground text-xs">
            {expert.remote.baseUrl}
          </p>
          {expert.card.skills.length ? (
            <div className="flex flex-wrap gap-1">
              {expert.card.skills.slice(0, 4).map((skill) => (
                <Badge
                  key={skill.id}
                  variant="outline"
                  title={skill.description}
                >
                  {skill.name}
                </Badge>
              ))}
              {expert.card.skills.length > 4 ? (
                <Badge variant="outline">
                  +{expert.card.skills.length - 4}
                </Badge>
              ) : null}
            </div>
          ) : null}
          {health ? (
            <p
              role="status"
              className={
                health.ok
                  ? 'text-emerald-600 text-xs dark:text-emerald-400'
                  : 'text-destructive text-xs'
              }
            >
              {health.ok
                ? '检测通过 · 服务可访问，A2A 协议兼容'
                : '检测失败 · 请检查服务地址和认证信息'}
              <span className="ml-2 text-muted-foreground">
                {new Date(health.checkedAt).toLocaleTimeString()}
              </span>
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="flex items-start gap-1 text-destructive text-xs"
            >
              <AlertCircle className="mt-0.5 size-3 shrink-0" />
              {error}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-[50px] lg:pl-0">
        <Button
          variant={expert.enabled ? 'outline' : 'default'}
          size="sm"
          disabled={busy}
          onClick={onConnect}
          aria-label={`${expert.enabled ? '断开' : '连接'} ${expert.name}`}
          title={
            expert.enabled
              ? '停止新的委派，不会取消远端已运行的任务'
              : '验证服务后允许 GensideAI 调用'
          }
        >
          {action === 'connect' || action === 'disconnect' ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : null}
          {action === 'connect'
            ? '连接中…'
            : action === 'disconnect'
              ? '断开中…'
              : expert.enabled
                ? '断开连接'
                : '连接'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onCheck}
          aria-label={`健康检测 ${expert.name}`}
          title="检查 Agent Card 和协议兼容性，不会发送任务"
        >
          {action === 'health' ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Activity className="size-3.5" />
          )}
          {action === 'health' ? '检测中…' : '健康检测'}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          onClick={onEdit}
          aria-label={`编辑 ${expert.name}`}
          title="编辑"
        >
          <Pencil className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          onClick={onDelete}
          aria-label={`删除 ${expert.name}`}
          title="删除"
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </div>
  )
}
