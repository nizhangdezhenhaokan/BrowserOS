import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useA2AExperts } from '@/modules/agents/a2a-agents.hooks'
import { A2AExpertDialog } from './A2AExpertDialog'
import {
  type ExpertAction,
  ExpertAgentRow,
  type ExpertHealth,
} from './ExpertAgentRow'

export function IntegrationsSection() {
  const registry = useA2AExperts()
  const [editor, setEditor] = useState<{ expert: A2AExpert | null } | null>(
    null,
  )
  const [deleting, setDeleting] = useState<A2AExpert | null>(null)
  const [active, setActive] = useState<
    Record<string, ExpertAction | undefined>
  >({})
  const busyIds = useRef(new Set<string>())
  const [health, setHealth] = useState<
    Record<string, ExpertHealth | undefined>
  >({})
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})

  async function perform(expert: A2AExpert, action: ExpertAction) {
    if (busyIds.current.has(expert.id)) return
    busyIds.current.add(expert.id)
    setActive((value) => ({ ...value, [expert.id]: action }))
    setErrors((value) => ({ ...value, [expert.id]: undefined }))
    try {
      if (action === 'health') {
        await registry.refresh.mutateAsync(expert.id)
        setHealth((value) => ({
          ...value,
          [expert.id]: { ok: true, checkedAt: Date.now() },
        }))
      } else if (action === 'delete') {
        await registry.remove.mutateAsync(expert.id)
        setDeleting(null)
        setHealth((value) => ({ ...value, [expert.id]: undefined }))
      } else {
        await registry.update.mutateAsync({
          id: expert.id,
          patch: { enabled: action === 'connect' },
        })
        if (action === 'connect')
          setHealth((value) => ({
            ...value,
            [expert.id]: { ok: true, checkedAt: Date.now() },
          }))
      }
    } catch (error) {
      setErrors((value) => ({
        ...value,
        [expert.id]:
          error instanceof Error ? error.message : '操作失败，请重试',
      }))
      if (action === 'health' || action === 'connect')
        setHealth((value) => ({
          ...value,
          [expert.id]: { ok: false, checkedAt: Date.now() },
        }))
    } finally {
      busyIds.current.delete(expert.id)
      setActive((value) => ({ ...value, [expert.id]: undefined }))
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="expert-agents-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <h2
            id="expert-agents-heading"
            className="font-semibold text-lg leading-tight"
          >
            专业智能体
          </h2>
          <p className="text-muted-foreground text-sm">
            通过 A2A 协议接入专业智能体，协同完成专业任务
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            disabled={!registry.ready}
            onClick={() => setEditor({ expert: null })}
          >
            注册
          </Button>
          <Button disabled title="智能体中心暂未开放">
            智能体中心
          </Button>
        </div>
      </div>
      <section
        aria-label="专业智能体列表"
        className="min-h-24 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card"
      >
        {registry.agents.map((expert) => (
          <ExpertAgentRow
            key={expert.id}
            expert={expert}
            action={active[expert.id]}
            ready={registry.ready}
            health={health[expert.id]}
            error={errors[expert.id]}
            onConnect={() =>
              void perform(expert, expert.enabled ? 'disconnect' : 'connect')
            }
            onCheck={() => void perform(expert, 'health')}
            onEdit={() => setEditor({ expert })}
            onDelete={() => {
              setErrors((value) => ({ ...value, [expert.id]: undefined }))
              setDeleting(expert)
            }}
          />
        ))}
      </section>
      {editor ? (
        <A2AExpertDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(null)
          }}
          expert={editor.expert}
          onSave={async (input) => {
            if (editor.expert) {
              const id = editor.expert.id
              await registry.update.mutateAsync({ id, patch: input })
              setHealth((value) => ({ ...value, [id]: undefined }))
              setErrors((value) => ({ ...value, [id]: undefined }))
            } else await registry.create.mutateAsync(input)
          }}
        />
      ) : null}
      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && deleting && !active[deleting.id]) setDeleting(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除专业智能体“{deleting?.name}”？</DialogTitle>
            <DialogDescription>
              删除后，GensideAI 将无法再调用它。已经在远端运行的任务会继续执行。
            </DialogDescription>
          </DialogHeader>
          {deleting && errors[deleting.id] ? (
            <p role="alert" className="text-destructive text-sm">
              {errors[deleting.id]}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!!deleting && !!active[deleting.id]}
              onClick={() => setDeleting(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={!!deleting && !!active[deleting.id]}
              onClick={() => {
                if (deleting) void perform(deleting, 'delete')
              }}
            >
              {deleting && active[deleting.id] ? '删除中…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
