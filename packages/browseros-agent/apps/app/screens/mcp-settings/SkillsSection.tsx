import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'

interface Skill {
  id: string
  name: string
  description: string
  enabled: boolean
  path: string
  content?: string
}
interface Catalog {
  directory: string
  skills: Skill[]
  errors: { id: string; message: string }[]
}

export function SkillsSection() {
  const [isOpen, setIsOpen] = useState(false)
  const { baseUrl } = useAgentServerUrl()
  const queryClient = useQueryClient()
  const queryKey = ['local-skills', baseUrl]
  const [editor, setEditor] = useState<{
    id: string
    content: string
  } | null>(null)
  const [deleting, setDeleting] = useState<Skill | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function request<T>(
    path = '',
    method = 'GET',
    body?: unknown,
  ): Promise<T> {
    if (!baseUrl) throw new Error('智能体服务尚未连接')
    const response = await fetch(`${baseUrl}/skills${path}`, {
      method,
      ...(body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      if (typeof data?.message === 'string') throw new Error(data.message)
      if (response.status === 404) {
        throw new Error(
          '当前智能体服务未提供技能管理接口，请更新服务端并重启浏览器。',
        )
      }
      throw new Error(
        data?.message ?? `技能操作失败（HTTP ${response.status}）`,
      )
    }
    if (!data || typeof data !== 'object')
      throw new Error('技能服务返回的数据格式不正确')
    return data as T
  }

  const catalog = useQuery({
    queryKey,
    enabled: !!baseUrl,
    queryFn: () => request<Catalog>(),
    refetchInterval: 10_000,
  })
  const mutation = useMutation({
    mutationFn: async (action: {
      kind: 'save' | 'toggle' | 'delete' | 'edit'
      skill?: Skill
    }) => {
      setError(null)
      const path = action.skill ? `/${encodeURIComponent(action.skill.id)}` : ''
      if (action.kind === 'edit') {
        const skill = await request<Skill>(path)
        setEditor({ id: skill.id, content: skill.content ?? '' })
      } else if (action.kind === 'save' && editor) {
        await request(`/${encodeURIComponent(editor.id)}`, 'PUT', {
          content: editor.content,
        })
        setEditor(null)
        setIsOpen(true)
      } else if (action.kind === 'toggle' && action.skill) {
        await request(path, 'PATCH', { enabled: !action.skill.enabled })
      } else if (action.kind === 'delete') {
        await request(path, 'DELETE')
        setDeleting(null)
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (err) =>
      setError(err instanceof Error ? err.message : '技能操作失败'),
  })

  const busy = mutation.isPending
  const errorMessage =
    error ?? (catalog.error instanceof Error ? catalog.error.message : null)
  const errorView = errorMessage && (
    <p role="alert" className="mt-3 text-destructive text-sm">
      {errorMessage}
    </p>
  )

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} asChild>
      <section className="rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <CollapsibleTrigger className="flex flex-1 items-center justify-between text-left">
            <div>
              <h3 className="font-semibold text-lg">可用技能</h3>
              <p className="text-muted-foreground text-sm">
                已配置 {catalog.data?.skills.length ?? 0} 个，已启用{' '}
                {catalog.data?.skills.filter((skill) => skill.enabled).length ??
                  0}{' '}
                个
              </p>
            </div>
            <ChevronDown
              className={`h-5 w-5 text-muted-foreground transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            />
          </CollapsibleTrigger>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="icon"
              disabled={!baseUrl || busy || catalog.isFetching}
              onClick={() => void catalog.refetch()}
              className="border-[var(--accent-orange)] bg-[var(--accent-orange)]/10 text-[var(--accent-orange)] hover:bg-[var(--accent-orange)]/20 hover:text-[var(--accent-orange)]"
              title="刷新技能"
              aria-label="刷新技能"
            >
              {catalog.isFetching ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
            </Button>
            <Button
              disabled
              title="技能中心即将上线"
              aria-label="技能中心（即将上线）"
            >
              技能中心
            </Button>
          </div>
        </div>
        {!editor && !deleting && errorView}
        <CollapsibleContent className="pt-4">
          <p className="break-all text-muted-foreground text-xs">
            技能目录：{catalog.data?.directory ?? '等待服务连接…'}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            每个子文件夹放置一个
            SKILL.md。启用后，名称和描述将在下次任务开始时自动注册。
          </p>
          {!baseUrl && (
            <p className="mt-3 text-muted-foreground text-sm">
              请先启动智能体服务。
            </p>
          )}
          {catalog.isLoading && (
            <p className="mt-3 text-muted-foreground text-sm">正在扫描技能…</p>
          )}
          {catalog.data?.errors.map((item) => (
            <p
              key={item.id}
              role="alert"
              className="mt-2 text-destructive text-sm"
            >
              {item.id}：{item.message}
            </p>
          ))}
          {catalog.data && !catalog.data.skills.length && (
            <p className="mt-4 text-muted-foreground text-sm">
              尚未配置技能。请将技能文件夹放入上方目录，然后刷新列表。
            </p>
          )}
          <div className="mt-4 space-y-3">
            {catalog.data?.skills.map((skill) => (
              <div
                key={skill.id}
                className="rounded-lg border border-border bg-background p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="break-words font-medium text-sm">
                    {skill.name}
                  </span>
                  <Switch
                    aria-label={`启用 ${skill.name}`}
                    checked={skill.enabled}
                    disabled={busy}
                    onCheckedChange={() =>
                      mutation.mutate({ kind: 'toggle', skill })
                    }
                  />
                </div>
                <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground text-sm">
                  {skill.description}
                </p>
                <p className="mt-2 break-all text-muted-foreground text-xs">
                  {skill.path}
                </p>
                <div className="mt-3 flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => mutation.mutate({ kind: 'edit', skill })}
                  >
                    修改
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setDeleting(skill)
                    }}
                  >
                    删除
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </CollapsibleContent>
        <Dialog
          open={!!editor}
          onOpenChange={(open) => {
            if (!open && !busy) setEditor(null)
          }}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>修改技能</DialogTitle>
              <DialogDescription>
                填写技能元数据和操作说明，保存到本机技能目录。
              </DialogDescription>
            </DialogHeader>
            <label htmlFor="skill-id" className="text-sm">
              技能文件夹名称
            </label>
            <Input id="skill-id" value={editor?.id ?? ''} readOnly />
            <label htmlFor="skill-content" className="text-sm">
              SKILL.md 内容（包含 name 和 description）
            </label>
            <Textarea
              id="skill-content"
              className="min-h-72 font-mono"
              value={editor?.content ?? ''}
              disabled={busy}
              onChange={(event) =>
                setEditor(
                  (value) => value && { ...value, content: event.target.value },
                )
              }
            />
            {errorView}
            <Button
              disabled={busy || !editor?.id.trim() || !editor.content.trim()}
              onClick={() => mutation.mutate({ kind: 'save' })}
            >
              {busy ? '保存中…' : '保存技能'}
            </Button>
          </DialogContent>
        </Dialog>
        <Dialog
          open={!!deleting}
          onOpenChange={(open) => {
            if (!open && !busy) setDeleting(null)
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>删除技能“{deleting?.name}”？</DialogTitle>
              <DialogDescription>
                技能将从可用列表移除，原文件夹会移至技能目录下的
                .trash，便于恢复。
              </DialogDescription>
            </DialogHeader>
            {errorView}
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                deleting && mutation.mutate({ kind: 'delete', skill: deleting })
              }
            >
              确认删除
            </Button>
          </DialogContent>
        </Dialog>
      </section>
    </Collapsible>
  )
}
