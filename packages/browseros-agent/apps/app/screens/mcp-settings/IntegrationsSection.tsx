import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { Bot } from 'lucide-react'
import { type ReactNode, useReducer, useRef, useState } from 'react'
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
import { ExpertAgentRow } from './ExpertAgentRow'
import { type ExpertAction, expertAgentReducer } from './expert-agent-state'
import { HarnessExpertRegistrationDialog } from './HarnessExpertRegistrationDialog'

function ExpertHeading({
  description,
  children,
}: {
  description: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <h2
          id="expert-agents-heading"
          className="font-semibold text-lg leading-tight"
        >
          专业智能体
        </h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        {children}
        <Button disabled title="智能体中心暂未开放">
          智能体中心
        </Button>
      </div>
    </div>
  )
}

export function IntegrationsSection({
  legacyReady = false,
  resolvingEndpoint = false,
}: {
  legacyReady?: boolean
  resolvingEndpoint?: boolean
}) {
  // 同一版 Chromium 在旧服务模式也暴露取票 API。Native 启动与失败时均不发布旧端口。
  // 只在入口处按已确认的端口分流，签名失败绝不切回 HTTP。
  if (
    legacyReady ||
    typeof globalThis.chrome?.browserOS?.getHarnessConnection !== 'function'
  )
    return <LegacyIntegrationsSection />
  return (
    <section className="space-y-4" aria-labelledby="expert-agents-heading">
      <ExpertHeading description="注册当前配置已授权的 A2A 专家。注册后，可在侧栏的专家目录查看和管理。">
        <HarnessExpertRegistrationDialog disabled={resolvingEndpoint} />
      </ExpertHeading>
    </section>
  )
}

function LegacyIntegrationsSection() {
  const registry = useA2AExperts()
  const [editor, setEditor] = useState<{ expert: A2AExpert | null } | null>(
    null,
  )
  const [deleting, setDeleting] = useState<A2AExpert | null>(null)
  const [states, dispatch] = useReducer(expertAgentReducer, {})
  const busyIds = useRef(new Set<string>())

  async function perform(expert: A2AExpert, action: ExpertAction) {
    if (busyIds.current.has(expert.id)) return
    busyIds.current.add(expert.id)
    dispatch({ type: 'start', id: expert.id, action })
    try {
      if (action === 'health') {
        await registry.refresh.mutateAsync(expert.id)
      } else if (action === 'delete') {
        await registry.remove.mutateAsync(expert.id)
        setDeleting(null)
      } else {
        await registry.update.mutateAsync({
          id: expert.id,
          patch: { enabled: action === 'connect' },
        })
      }
      dispatch({
        type: 'success',
        id: expert.id,
        action,
        checkedAt: Date.now(),
      })
    } catch (error) {
      dispatch({
        type: 'failure',
        id: expert.id,
        action,
        checkedAt: Date.now(),
        message: error instanceof Error ? error.message : '操作失败，请重试',
      })
    } finally {
      busyIds.current.delete(expert.id)
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="expert-agents-heading">
      <ExpertHeading description="通过 A2A 协议接入专业智能体，协同完成专业任务">
        <Button
          disabled={!registry.ready}
          onClick={() => setEditor({ expert: null })}
        >
          注册
        </Button>
      </ExpertHeading>
      {(registry.agents.length > 0 ||
        (registry.ready && !registry.loading && !registry.error)) && (
        <section
          aria-label="专业智能体列表"
          className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-sm transition-all hover:shadow-md"
        >
          {registry.agents.length === 0 && (
            <div className="flex items-center gap-3 px-4 py-5 text-muted-foreground">
              <Bot className="h-5 w-5 shrink-0" aria-hidden="true" />
              <p className="text-sm">
                尚未注册专业智能体，点击右上角“注册”添加。
              </p>
            </div>
          )}
          {registry.agents.map((expert) => (
            <ExpertAgentRow
              key={expert.id}
              expert={expert}
              action={states[expert.id]?.action}
              ready={registry.ready}
              feedback={states[expert.id]?.feedback}
              onConnect={() =>
                void perform(expert, expert.enabled ? 'disconnect' : 'connect')
              }
              onCheck={() => void perform(expert, 'health')}
              onEdit={() => setEditor({ expert })}
              onDelete={() => {
                dispatch({ type: 'clear-delete-error', id: expert.id })
                setDeleting(expert)
              }}
            />
          ))}
        </section>
      )}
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
              dispatch({ type: 'reset', id })
            } else await registry.create.mutateAsync(input)
          }}
        />
      ) : null}
      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && deleting && !states[deleting.id]?.action)
            setDeleting(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除专业智能体“{deleting?.name}”？</DialogTitle>
            <DialogDescription>
              删除后，智慧小财神
              将无法再调用它。已经在远端运行的任务会继续执行。
            </DialogDescription>
          </DialogHeader>
          {deleting && states[deleting.id]?.deleteError ? (
            <p role="alert" className="text-destructive text-sm">
              {states[deleting.id]?.deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!!deleting && !!states[deleting.id]?.action}
              onClick={() => setDeleting(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={!!deleting && !!states[deleting.id]?.action}
              onClick={() => {
                if (deleting) void perform(deleting, 'delete')
              }}
            >
              {deleting && states[deleting.id]?.action ? '删除中…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
