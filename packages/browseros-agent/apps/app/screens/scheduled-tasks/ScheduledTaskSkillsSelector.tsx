import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, Loader2, RefreshCw, X } from 'lucide-react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { resolveAgentServerUrlWithRetry } from '@/modules/browseros/agent-server-url.helpers'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  requestSkills,
  SKILLS_QUERY_KEY,
  type SkillCatalog,
} from '@/modules/skills/skills.api'

type Props = Pick<
  ComponentProps<typeof Button>,
  'id' | 'aria-describedby' | 'aria-invalid' | 'onBlur' | 'ref'
> & {
  active: boolean
  value: string[]
  onChange: (ids: string[]) => void
}

export function ScheduledTaskSkillsSelector({
  active,
  value,
  onChange,
  ...buttonProps
}: Props) {
  const [open, setOpen] = useState(false)
  const { baseUrl, isLoading: isResolvingServer } = useAgentServerUrl()
  const catalog = useQuery({
    queryKey: [SKILLS_QUERY_KEY, baseUrl],
    enabled: active && !isResolvingServer,
    queryFn: async ({ signal }) =>
      requestSkills<SkillCatalog>(
        baseUrl ?? (await resolveAgentServerUrlWithRetry()),
        '',
        'GET',
        undefined,
        signal,
      ),
    retry: false,
    staleTime: 0,
  })
  const skills = catalog.data?.skills ?? []
  const loading = isResolvingServer || (!catalog.data && catalog.isFetching)
  const error = catalog.error instanceof Error ? catalog.error.message : null

  const remove = (id: string) => onChange(value.filter((item) => item !== id))

  return (
    <div className="space-y-2">
      <Popover open={open && active} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            {...buttonProps}
            type="button"
            variant="outline"
            className="w-full justify-between"
            aria-label="选择任务技能"
          >
            <span
              className={value.length ? undefined : 'text-muted-foreground'}
            >
              {value.length
                ? `已选择 ${value.length} 个技能`
                : '选择已注册技能…'}
            </span>
            <ChevronDown className="h-4 w-4 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] p-0"
        >
          <Command>
            <CommandInput placeholder="搜索技能名称、描述或 ID…" />
            <CommandList>
              <CommandEmpty>
                {loading
                  ? '正在加载技能…'
                  : error
                    ? '技能暂不可用，请刷新重试'
                    : '没有匹配的技能'}
              </CommandEmpty>
              <CommandGroup>
                {skills.map((skill) => {
                  const selected = value.includes(skill.id)
                  return (
                    <CommandItem
                      key={skill.id}
                      value={skill.id}
                      keywords={[skill.name, skill.description]}
                      disabled={!skill.enabled}
                      aria-label={`${skill.name}${selected ? '，已选择' : ''}${skill.enabled ? '' : '，已停用'}`}
                      onSelect={() =>
                        selected
                          ? remove(skill.id)
                          : onChange([...value, skill.id])
                      }
                    >
                      <Check
                        aria-hidden="true"
                        className={selected ? 'opacity-100' : 'opacity-0'}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium">
                          {skill.name}
                          {!skill.enabled && '（已停用）'}
                        </span>
                        <span className="block text-muted-foreground text-xs">
                          {skill.id}
                        </span>
                        <span className="line-clamp-2 text-muted-foreground text-xs">
                          {skill.description}
                        </span>
                      </span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
          <div className="flex items-center justify-between border-t p-2">
            <span className="text-muted-foreground text-xs">
              仅可选择已启用技能
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isResolvingServer || catalog.isFetching}
                onClick={() => void catalog.refetch()}
              >
                {catalog.isFetching ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                刷新
              </Button>
              <Button type="button" size="sm" onClick={() => setOpen(false)}>
                确定
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {value.map((id) => {
            const skill = skills.find((item) => item.id === id)
            const unavailable = catalog.data && !skill?.enabled
            return (
              <span
                key={id}
                className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-xs ${unavailable ? 'border-destructive text-destructive' : 'bg-muted'}`}
              >
                <span className="truncate" title={id}>
                  {skill?.name ?? id}
                  {unavailable && '（不可用）'}
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded-sm p-0.5 hover:bg-accent focus-visible:outline-ring"
                  aria-label={`移除技能 ${skill?.name ?? id}`}
                  onClick={() => remove(id)}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )
          })}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto px-1 py-1 text-xs"
            onClick={() => onChange([])}
          >
            清空
          </Button>
        </div>
      )}
      {error && (
        <div
          className="flex items-center justify-between gap-2 text-destructive text-xs"
          role="alert"
        >
          <span>{error}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={catalog.isFetching}
            onClick={() => void catalog.refetch()}
          >
            重试
          </Button>
        </div>
      )}
    </div>
  )
}
