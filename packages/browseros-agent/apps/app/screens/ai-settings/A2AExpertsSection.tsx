import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { Bot, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useA2AExperts } from '@/modules/agents/a2a-agents.hooks'
import { A2AExpertDialog } from './A2AExpertDialog'

export function A2AExpertsSection() {
  const registry = useA2AExperts()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<A2AExpert | null>(null)
  const [deleting, setDeleting] = useState<A2AExpert | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending =
    registry.update.isPending ||
    registry.remove.isPending ||
    registry.refresh.isPending
  async function perform(work: () => Promise<unknown>) {
    setError(null)
    try {
      await work()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作失败')
    }
  }
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-base">
            专家智能体{' '}
            <span className="font-normal text-muted-foreground">
              （{registry.agents.length}）
            </span>
          </h3>
          <p className="mt-1 text-muted-foreground text-sm">
            GensideAI
            可以在智能体模式中按专业能力委派任务，专家独立处理并返回结果。
          </p>
        </div>
        <Button
          variant="outline"
          disabled={!registry.ready}
          onClick={() => {
            setEditing(null)
            setOpen(true)
          }}
        >
          <Plus className="mr-1 size-4" />
          添加专家
        </Button>
      </div>
      {registry.error || error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? '无法加载专家列表，请确认本地服务已启动并支持 A2A。'}
            <Button
              variant="link"
              size="sm"
              onClick={() => void registry.refetch()}
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {registry.loading ? (
        <div className="flex items-center gap-2 p-4 text-muted-foreground text-sm">
          <Loader2 className="size-4 animate-spin" />
          正在加载专家…
        </div>
      ) : !registry.agents.length ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm">
          尚未注册专家。添加专家地址后，可在 GensideAI
          的智能体模式中要求它委派专业任务。
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
          {registry.agents.map((expert) => (
            <div key={expert.id} className="flex items-start gap-3 px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-orange)]/10 text-[var(--accent-orange)]">
                <Bot className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-sm">{expert.name}</span>
                  <Badge variant="secondary">
                    A2A {expert.protocol.version}
                  </Badge>
                  {!expert.enabled ? (
                    <Badge variant="outline">已停用</Badge>
                  ) : null}
                </div>
                <p className="mt-1 line-clamp-2 text-muted-foreground text-xs">
                  {expert.card.description || expert.remote.baseUrl}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {expert.card.skills.slice(0, 6).map((skill) => (
                    <Badge
                      key={skill.id}
                      variant="outline"
                      title={skill.description}
                    >
                      {skill.name}
                    </Badge>
                  ))}
                  {expert.card.skills.length > 6 ? (
                    <Badge variant="outline">
                      另有 {expert.card.skills.length - 6} 项能力
                    </Badge>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                <Switch
                  aria-label={`允许 GensideAI 调用 ${expert.name}`}
                  checked={expert.enabled}
                  disabled={pending}
                  onCheckedChange={(enabled) =>
                    void perform(() =>
                      registry.update.mutateAsync({
                        id: expert.id,
                        patch: { enabled },
                      }),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`刷新 ${expert.name} 的能力`}
                  disabled={pending}
                  onClick={() =>
                    void perform(() => registry.refresh.mutateAsync(expert.id))
                  }
                >
                  <RefreshCw className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`编辑 ${expert.name}`}
                  disabled={pending}
                  onClick={() => {
                    setEditing(expert)
                    setOpen(true)
                  }}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`删除 ${expert.name}`}
                  disabled={pending}
                  onClick={() => setDeleting(expert)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <A2AExpertDialog
        open={open}
        onOpenChange={setOpen}
        expert={editing}
        onSave={async (input) => {
          if (editing)
            await registry.update.mutateAsync({ id: editing.id, patch: input })
          else await registry.create.mutateAsync(input)
        }}
      />
      <AlertDialog
        open={deleting != null}
        onOpenChange={(value) => {
          if (!value) setDeleting(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除专家智能体</AlertDialogTitle>
            <AlertDialogDescription>
              删除“{deleting?.name}”后，GensideAI
              将无法再调用它。已经在远端运行的任务会继续执行。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleting)
                  void perform(() => registry.remove.mutateAsync(deleting.id))
                setDeleting(null)
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
