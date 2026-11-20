import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Folder,
  MoreHorizontal,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { Skill } from '@/modules/skills/skills.api'

const skillColors = [
  'bg-[#edf4ff] text-[#3970eb] dark:bg-blue-950 dark:text-blue-300',
  'bg-[#e9faf1] text-[#12a369] dark:bg-emerald-950 dark:text-emerald-300',
  'bg-[#fff7e4] text-[#e8951b] dark:bg-amber-950 dark:text-amber-300',
]

export function SkillCard({
  skill,
  folder,
  onOpen,
  onMove,
  onToggle,
  onDelete,
  busy,
}: {
  skill: Skill
  folder: string | undefined
  busy: boolean
  onOpen: () => void
  onMove: (trigger: HTMLButtonElement | null) => void
  onToggle: () => void
  onDelete: (trigger: HTMLButtonElement | null) => void
}) {
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const color = Array.from(skill.name).reduce(
    (sum, char) => (sum * 31 + char.charCodeAt(0)) % skillColors.length,
    0,
  )
  return (
    <article className="relative flex min-h-[156px] flex-col rounded-[13px] border border-[#e4e9f0] bg-white shadow-[0_3px_12px_rgba(15,23,42,.035)] transition-[border-color,box-shadow] hover:border-[#c7d8ef] hover:shadow-[0_5px_16px_rgba(15,23,42,.06)] dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-700">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full flex-1 cursor-pointer items-start gap-4 rounded-[13px] py-6 pr-11 pl-6 text-left focus-visible:outline-2 focus-visible:outline-blue-500"
      >
        <span
          aria-hidden="true"
          className={cn(
            'grid size-12 shrink-0 place-items-center rounded-[11px] text-2xl',
            skillColors[color],
          )}
        >
          ✦
        </span>
        <span className="min-w-0">
          <span className="block break-words font-semibold text-[15px] text-slate-800 leading-snug dark:text-slate-100">
            {skill.name}
          </span>
          <span className="mt-2 line-clamp-2 break-words text-[#63758b] text-[13px] leading-[1.65] dark:text-slate-400">
            {skill.description}
          </span>
          {folder && (
            <span className="mt-2 flex items-center gap-1.5 text-slate-500 text-xs dark:text-slate-400">
              <Folder className="size-3.5 shrink-0" aria-hidden="true" />{' '}
              <span className="truncate">{folder}</span>
            </span>
          )}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            ref={menuTrigger}
            type="button"
            aria-label={`${skill.name}的更多操作`}
            className="absolute top-3 right-3 grid size-7 cursor-pointer place-items-center rounded-[7px] text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-500 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <MoreHorizontal className="size-[18px]" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onMove(menuTrigger.current)}>
            移动到文件夹
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={busy}
            onSelect={() => onDelete(menuTrigger.current)}
          >
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="flex items-center gap-3 px-6 pb-4 text-xs">
        {skill.usage && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-300"
              >
                <ArrowUpRight className="size-3.5" aria-hidden="true" />{' '}
                调用次数 {skill.usage.chat + skill.usage.scheduled}
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="top"
              className="grid min-w-40 gap-2 bg-slate-800 px-3 py-2 text-white"
            >
              <div className="flex justify-between gap-4">
                对话调用 <strong>{skill.usage.chat}</strong>
              </div>
              <div className="flex justify-between gap-4">
                定时任务调用 <strong>{skill.usage.scheduled}</strong>
              </div>
            </TooltipContent>
          </Tooltip>
        )}
        <Switch
          aria-label={`启用技能 ${skill.name}`}
          title={skill.enabled ? '停用技能' : '启动技能'}
          checked={skill.enabled}
          disabled={busy}
          onCheckedChange={onToggle}
          className="ml-auto shadow-none focus-visible:ring-[#2563eb]/30 data-[state=checked]:bg-[#2563eb] data-[state=unchecked]:bg-slate-300 dark:data-[state=unchecked]:bg-slate-600 [&>[data-slot=switch-thumb]]:bg-white [&>[data-slot=switch-thumb]]:shadow-none"
        />
      </div>
    </article>
  )
}

export function SkillFolderBar({
  folders,
  active,
  onSelect,
  onDelete,
}: {
  folders: string[]
  active: string
  onSelect: (folder: string) => void
  onDelete: (folder: string, trigger: HTMLButtonElement) => void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ left: false, right: false })

  const measure = useCallback(() => {
    const element = viewport.current
    if (!element) return
    const left = element.scrollLeft > 1
    const right =
      element.scrollLeft + element.clientWidth < element.scrollWidth - 1
    setScroll((current) =>
      current.left === left && current.right === right
        ? current
        : { left, right },
    )
  }, [])

  useEffect(() => {
    if (!viewport.current || !row.current) return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport.current)
    observer.observe(row.current)
    return () => observer.disconnect()
  }, [measure])

  function scrollBy(direction: number) {
    const element = viewport.current
    if (element)
      element.scrollBy({
        left: Math.max(160, element.clientWidth * 0.7) * direction,
        behavior: 'smooth',
      })
  }

  const arrow =
    'grid size-7 shrink-0 cursor-pointer place-items-center rounded-full border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900'
  const activeClass =
    'bg-[#edf4ff] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300'

  return (
    <nav aria-label="技能文件夹" className="relative mb-4 min-w-0">
      {scroll.left && (
        <button
          type="button"
          aria-label="向左查看文件夹"
          className={cn(arrow, 'absolute top-1 left-0 z-10 shadow-sm')}
          onClick={() => scrollBy(-1)}
        >
          <ChevronLeft className="size-4" />
        </button>
      )}
      <div
        ref={viewport}
        onScroll={measure}
        className="overflow-x-auto [scrollbar-width:none]"
      >
        <div ref={row} className="flex w-max items-center gap-2">
          <button
            type="button"
            aria-pressed={!active}
            onClick={() => onSelect('')}
            className={cn(
              'cursor-pointer whitespace-nowrap rounded-lg px-3 py-2 font-semibold text-slate-700 text-sm dark:text-slate-300',
              !active && activeClass,
            )}
          >
            全部技能
          </button>
          {folders.map((folder) => (
            <div
              key={folder}
              className={cn(
                'group flex shrink-0 items-center rounded-lg text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800',
                active === folder && activeClass,
              )}
            >
              <button
                type="button"
                title={folder}
                aria-pressed={active === folder}
                onClick={() => onSelect(folder)}
                className="flex max-w-52 cursor-pointer items-center gap-1.5 rounded-lg py-2 pl-3 text-[13px]"
              >
                <Folder
                  className="size-4 shrink-0 fill-blue-100 text-blue-500 dark:fill-blue-900"
                  aria-hidden="true"
                />{' '}
                <span className="truncate">{folder}</span>
              </button>
              <button
                type="button"
                aria-label={`删除文件夹 ${folder}`}
                onClick={(event) => onDelete(folder, event.currentTarget)}
                className="mx-1.5 grid size-6 cursor-pointer place-items-center rounded-md opacity-60 hover:bg-red-50 hover:text-red-600 hover:opacity-100 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 dark:hover:bg-red-950"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
      {scroll.right && (
        <button
          type="button"
          aria-label="向右查看文件夹"
          className={cn(arrow, 'absolute top-1 right-0 shadow-sm')}
          onClick={() => scrollBy(1)}
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </nav>
  )
}
