import { Loader2, Plus, RefreshCw, Search } from 'lucide-react'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const toolbarButton = 'h-[30px] shrink-0 gap-1 rounded-lg px-3 text-xs'

export function SkillCenterToolbar({
  search,
  connected,
  refreshing,
  importing,
  onSearch,
  onRefresh,
  onNewFolder,
  onImport,
}: {
  search: string
  connected: boolean
  refreshing: boolean
  importing: boolean
  onSearch: (value: string) => void
  onRefresh: () => void
  onNewFolder: () => void
  onImport: (files: File[]) => void
}) {
  const folderPicker = useRef<HTMLInputElement>(null)
  const manifestPicker = useRef<HTMLInputElement>(null)

  function chooseFiles(input: HTMLInputElement) {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length) onImport(files)
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pb-2.5 pl-1">
      <label className="relative flex w-full items-center sm:w-[220px]">
        <Search
          className="pointer-events-none absolute left-2.5 size-4 text-slate-400"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="搜索技能或文件"
          placeholder="搜索技能或文件"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          className="h-[30px] w-full rounded-lg border border-slate-200 bg-white pr-2 pl-8 text-slate-700 text-xs outline-none placeholder:text-slate-500 focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
        />
      </label>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="size-[30px] rounded-lg p-0"
          title="刷新技能"
          aria-label="刷新技能"
          disabled={!connected || refreshing}
          onClick={onRefresh}
        >
          {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={toolbarButton}
          onClick={onNewFolder}
        >
          <Plus /> 新建文件夹
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              className={`${toolbarButton} bg-[#17191d] text-white hover:bg-slate-700`}
              disabled={!connected || importing}
            >
              {importing ? <Loader2 className="animate-spin" /> : <Plus />}{' '}
              导入技能
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                folderPicker.current?.setAttribute('webkitdirectory', '')
                folderPicker.current?.click()
              }}
            >
              导入技能文件夹
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => manifestPicker.current?.click()}>
              导入 SKILL.md
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          ref={folderPicker}
          type="file"
          multiple
          hidden
          onChange={(event) => chooseFiles(event.currentTarget)}
        />
        <input
          ref={manifestPicker}
          type="file"
          accept=".md"
          hidden
          onChange={(event) => chooseFiles(event.currentTarget)}
        />
      </div>
    </div>
  )
}
