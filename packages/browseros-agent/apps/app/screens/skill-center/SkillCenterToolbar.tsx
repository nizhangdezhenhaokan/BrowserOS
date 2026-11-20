import { Loader2, Search } from 'lucide-react'
import { useRef } from 'react'

const toolbarButton =
  'inline-flex h-[30px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border px-3 py-[5px] text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50'

export function SkillCenterToolbar({
  search,
  canImport,
  importing,
  onSearch,
  onNewFolder,
  onImport,
}: {
  search: string
  canImport: boolean
  importing: boolean
  onSearch: (value: string) => void
  onNewFolder: (trigger: HTMLButtonElement) => void
  onImport: (files: File[]) => void
}) {
  const folderPicker = useRef<HTMLInputElement>(null)

  function chooseFiles(input: HTMLInputElement) {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length) onImport(files)
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pb-2.5 pl-1">
      <div className="flex h-[30px] w-[220px] max-w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-[5px] text-slate-400 focus-within:border-blue-500 max-[470px]:w-full dark:border-slate-700 dark:bg-slate-900 dark:focus-within:border-blue-500">
        <Search
          aria-hidden="true"
          className="size-3.5 shrink-0 -scale-x-100"
          strokeWidth={1.75}
        />
        <input
          id="skill-search"
          aria-label="搜索技能或文件"
          placeholder="搜索技能或文件"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          className="w-full min-w-0 bg-transparent text-slate-700 text-xs outline-none placeholder:text-slate-400 dark:text-slate-100"
        />
      </div>
      <button
        id="sc-new-folder"
        type="button"
        className={`${toolbarButton} ml-auto border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800`}
        onClick={(event) => onNewFolder(event.currentTarget)}
      >
        <span aria-hidden="true">＋</span> 新建文件夹
      </button>
      <button
        id="sc-import-button"
        type="button"
        className={`${toolbarButton} border-[#2563eb] bg-[#2563eb] font-semibold text-white shadow-[0_2px_5px_rgba(37,99,235,.2)] hover:bg-[#1d4ed8]`}
        disabled={!canImport || importing}
        onClick={() => {
          const picker = folderPicker.current
          picker?.setAttribute('webkitdirectory', '')
          picker?.click()
        }}
      >
        {importing ? (
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        ) : (
          <span aria-hidden="true">＋</span>
        )}{' '}
        导入技能
      </button>
      <input
        ref={folderPicker}
        type="file"
        multiple
        hidden
        onChange={(event) => chooseFiles(event.currentTarget)}
      />
    </div>
  )
}
