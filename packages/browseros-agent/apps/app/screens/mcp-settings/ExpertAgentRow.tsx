import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import dayjs from 'dayjs'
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
import type { ExpertAction, ExpertFeedback } from './expert-agent-state'

export function ExpertAgentRow({
  expert,
  action,
  ready,
  feedback,
  onConnect,
  onCheck,
  onEdit,
  onDelete,
}: {
  expert: A2AExpert
  action?: ExpertAction
  ready: boolean
  feedback?: ExpertFeedback
  onConnect: () => void
  onCheck: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const busy = !!action || !ready
  const connectionPending = action === 'connect' || action === 'disconnect'
  const connection = !expert.enabled
    ? 'disconnected'
    : feedback?.healthy === false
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
          {feedback ? (
            <p
              role={feedback.ok ? 'status' : 'alert'}
              className={
                feedback.ok
                  ? 'flex items-start gap-1 text-emerald-600 text-xs dark:text-emerald-400'
                  : 'flex items-start gap-1 text-destructive text-xs'
              }
            >
              {!feedback.ok ? (
                <AlertCircle className="mt-0.5 size-3 shrink-0" />
              ) : null}
              <span className="min-w-0 break-words">
                {feedback.message}
                <span className="ml-2 whitespace-nowrap text-muted-foreground tabular-nums">
                  {dayjs(feedback.checkedAt).format('HH:mm:ss')}
                </span>
              </span>
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-[50px] lg:pl-0">
        <Button
          variant={expert.enabled ? 'outline' : 'default'}
          size="sm"
          className="w-28"
          disabled={busy}
          aria-busy={connectionPending}
          onClick={onConnect}
          aria-label={`${expert.enabled ? '断开' : '连接'} ${expert.name}`}
          title={
            expert.enabled
              ? '停止新的委派，不会取消远端已运行的任务'
              : '验证服务后允许 GensideAI 调用'
          }
        >
          {connectionPending ? (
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
          className="w-28"
          disabled={busy}
          aria-busy={action === 'health'}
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
