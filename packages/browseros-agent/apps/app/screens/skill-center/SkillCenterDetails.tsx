import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronRight, FileText, Folder } from 'lucide-react'
import { useState } from 'react'
import { Streamdown } from 'streamdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  requestSkills,
  SKILLS_QUERY_KEY,
  type Skill,
} from '@/modules/skills/skills.api'

interface FileTree {
  files: string[]
  folders: Map<string, FileTree>
}

function makeFileTree(paths: string[]): FileTree {
  const root: FileTree = { files: [], folders: new Map() }
  for (const path of paths) {
    const parts = path.split('/')
    let node = root
    for (const folder of parts.slice(0, -1)) {
      let child = node.folders.get(folder)
      if (!child) {
        child = { files: [], folders: new Map() }
        node.folders.set(folder, child)
      }
      node = child
    }
    node.files.push(path)
  }
  return root
}

function SkillFiles({
  tree,
  selected,
  onSelect,
}: {
  tree: FileTree
  selected: string
  onSelect: (path: string) => void
}) {
  return (
    <ul className="space-y-0.5 text-slate-600 text-xs dark:text-slate-300">
      {tree.files.map((path) => (
        <li key={path}>
          <button
            type="button"
            aria-current={path === selected ? 'true' : undefined}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800',
              path === selected &&
                'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
            )}
            onClick={() => onSelect(path)}
          >
            <FileText className="size-4 shrink-0" aria-hidden="true" />
            <span className="break-all">{path.split('/').at(-1)}</span>
          </button>
        </li>
      ))}
      {Array.from(tree.folders, ([name, child]) => (
        <li key={name}>
          <details open className="group/folder">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-2 hover:bg-slate-100 dark:hover:bg-slate-800">
              <ChevronRight
                className="size-3 shrink-0 group-open/folder:rotate-90"
                aria-hidden="true"
              />
              <Folder className="size-4 shrink-0" aria-hidden="true" />
              <span className="break-all">{name}</span>
            </summary>
            <div className="ml-3 border-slate-200 border-s ps-1 dark:border-slate-800">
              <SkillFiles
                tree={child}
                selected={selected}
                onSelect={onSelect}
              />
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

export function SkillCenterDetails({
  skill,
  baseUrl,
  onBack,
}: {
  skill: Skill
  baseUrl: string | undefined
  onBack: () => void
}) {
  const manifest =
    skill.files?.find((path) => /^skill\.md$/iu.test(path)) ?? 'SKILL.md'
  const [selected, setSelected] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const path = selected ?? manifest
  const isManifest = path === manifest
  const isMarkdown = /\.md$/iu.test(path)
  const skillUrl = `/${encodeURIComponent(skill.id)}`
  const client = useQueryClient()
  const queryKey = [SKILLS_QUERY_KEY, baseUrl, 'document', skill.id, path]
  const document = useQuery({
    queryKey,
    enabled: !!baseUrl && isMarkdown,
    retry: false,
    queryFn: ({ signal }) =>
      requestSkills<{ content: string }>(
        baseUrl,
        isManifest
          ? skillUrl
          : `${skillUrl}/document?${new URLSearchParams({ path })}`,
        'GET',
        undefined,
        signal,
      ),
  })
  const save = useMutation({
    mutationFn: (content: string) =>
      requestSkills<Skill>(baseUrl, skillUrl, 'PUT', { content }),
    onSuccess: async (updated) => {
      client.setQueryData(queryKey, updated)
      setDraft(null)
      await client.invalidateQueries({ queryKey: [SKILLS_QUERY_KEY, baseUrl] })
    },
  })
  const source = document.data?.content ?? ''
  const frontMatter = isManifest
    ? source.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u)
    : null
  const markdown = frontMatter ? source.slice(frontMatter[0].length) : source
  const files = [
    manifest,
    ...(skill.files?.filter((file) => file !== manifest) ?? []),
  ]

  function selectFile(next: string) {
    if (draft !== null) return
    setSelected(next)
    save.reset()
  }

  return (
    <section className="min-h-[550px] overflow-hidden rounded-[13px] border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <header className="flex min-h-16 flex-wrap items-center gap-3 border-slate-200 border-b px-5 py-3 dark:border-slate-800">
        <Button
          variant="outline"
          size="sm"
          onClick={onBack}
          disabled={save.isPending}
        >
          <ArrowLeft aria-hidden="true" /> 返回
        </Button>
        <h1 className="min-w-0 flex-1 break-all font-bold text-[15px] text-slate-800 dark:text-slate-100">
          {skill.name}
        </h1>
        {isManifest && document.isSuccess && draft === null && (
          <Button variant="outline" size="sm" onClick={() => setDraft(source)}>
            修改技能
          </Button>
        )}
      </header>
      <div className="flex min-h-[500px] flex-col sm:flex-row">
        <aside
          className="shrink-0 border-slate-200 border-b px-3 py-5 sm:w-[230px] sm:border-r sm:border-b-0 dark:border-slate-800"
          aria-label="技能目录"
        >
          <h2 className="mx-2 mb-2.5 font-bold text-slate-500 text-xs dark:text-slate-400">
            技能目录
          </h2>
          <p className="mx-2 mb-3 break-all text-slate-500 text-xs dark:text-slate-400">
            {skill.id}/
          </p>
          <SkillFiles
            tree={makeFileTree(files)}
            selected={path}
            onSelect={selectFile}
          />
        </aside>
        <div className="min-w-0 flex-1 px-5 py-6 sm:px-[30px]">
          <p className="mb-5 break-all border-slate-100 border-b pb-3 text-slate-500 text-xs dark:border-slate-800 dark:text-slate-400">
            {path}
          </p>
          {draft !== null ? (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                if (draft.trim() && !save.isPending) save.mutate(draft)
              }}
            >
              <Textarea
                aria-label="SKILL.md 内容"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="min-h-72 font-mono"
                disabled={save.isPending}
              />
              {save.error && (
                <p role="alert" className="text-destructive text-sm">
                  {save.error.message}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => {
                    setDraft(null)
                    save.reset()
                  }}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={save.isPending || !draft.trim()}
                >
                  {save.isPending ? '保存中…' : '保存技能'}
                </Button>
              </div>
            </form>
          ) : (
            <>
              {frontMatter && (
                <details className="mb-4 text-slate-500 text-xs dark:text-slate-400">
                  <summary className="cursor-pointer">查看技能元数据</summary>
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-100 p-3 dark:bg-slate-800">
                    {frontMatter[1]}
                  </pre>
                </details>
              )}
              {markdown.trim() ? (
                <Streamdown
                  mode="static"
                  skipHtml
                  disallowedElements={['a', 'img']}
                  unwrapDisallowed
                  className="text-[13px] text-slate-700 leading-relaxed dark:text-slate-200 [&_h1]:text-[19px] [&_h2]:text-[15px] [&_h3]:text-sm"
                >
                  {markdown}
                </Streamdown>
              ) : (
                <p
                  role={document.isError ? 'alert' : 'status'}
                  className="grid min-h-60 place-items-center text-slate-500 text-sm dark:text-slate-400"
                >
                  {!isMarkdown
                    ? '暂不支持预览此类型文件'
                    : document.isPending
                      ? '正在读取文件…'
                      : (document.error?.message ?? '该文件暂无内容')}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
