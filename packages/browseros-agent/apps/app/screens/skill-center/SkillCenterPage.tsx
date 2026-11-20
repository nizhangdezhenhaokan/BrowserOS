import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FolderOpen, Loader2, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  importLocalSkill,
  requestSkills,
  SKILLS_QUERY_KEY,
  type Skill,
  type SkillCatalog,
} from '@/modules/skills/skills.api'
import { SkillCard, SkillFolderBar } from './SkillCenterCards'
import { SkillCenterDetails } from './SkillCenterDetails'
import { type SkillCenterAction, SkillCenterDialog } from './SkillCenterDialog'
import { SkillCenterToolbar } from './SkillCenterToolbar'
import { useSkillFolders } from './skill-center-folders'

export function SkillCenterPage() {
  const {
    baseUrl,
    isLoading: resolving,
    error: serverError,
  } = useAgentServerUrl()
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('skill')
  const { folders, updateFolders } = useSkillFolders()
  const [folder, setFolder] = useState('')
  const [search, setSearch] = useState('')
  const [action, setAction] = useState<SkillCenterAction | null>(null)
  const [status, setStatus] = useState<{
    message: string
    error: boolean
  } | null>(null)
  const catalog = useQuery<SkillCatalog>({
    queryKey: [SKILLS_QUERY_KEY, baseUrl, 'center'],
    enabled: !!baseUrl,
    retry: false,
    refetchInterval: (query) =>
      query.state.status === 'error' ? false : 10_000,
    queryFn: ({ signal }) =>
      requestSkills<SkillCatalog>(
        baseUrl,
        '?files=1',
        'GET',
        undefined,
        signal,
      ),
  })

  const refreshSkills = () =>
    client.invalidateQueries({ queryKey: [SKILLS_QUERY_KEY, baseUrl] })
  const importer = useMutation({
    mutationFn: (files: File[]) => importLocalSkill(baseUrl, files),
    onSuccess: refreshSkills,
  })
  const mutation = useMutation({
    mutationFn: ({
      skill,
      method,
    }: {
      skill: Skill
      method: 'PATCH' | 'DELETE'
    }) =>
      requestSkills(
        baseUrl,
        `/${encodeURIComponent(skill.id)}`,
        method,
        method === 'PATCH' ? { enabled: !skill.enabled } : undefined,
      ),
    onSuccess: refreshSkills,
  })

  useEffect(() => {
    if (!baseUrl) return
    const refresh = () => {
      void client.invalidateQueries({
        queryKey: [SKILLS_QUERY_KEY, baseUrl, 'center'],
      })
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [baseUrl, client])

  const activeFolder = folders.names.includes(folder) ? folder : ''
  const skills = catalog.data?.skills ?? []
  const selected = skills.find((skill) => skill.id === selectedId)
  const searchTerm = search.trim().toLocaleLowerCase()
  const visible = skills.filter(
    (skill) =>
      (!activeFolder || folders.assignments[skill.id] === activeFolder) &&
      [
        skill.name,
        skill.id,
        skill.description,
        ...(skill.files ?? ['SKILL.md']),
      ].some((value) => value.toLocaleLowerCase().includes(searchTerm)),
  )

  function selectFolder(name: string) {
    setFolder(name)
    setSearch('')
  }

  function selectSkill(id?: string) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (id) next.set('skill', id)
        else next.delete('skill')
        return next
      },
      { replace: !id },
    )
  }

  function moveSkill(id: string, destination: string) {
    updateFolders((current) => {
      const assignments = { ...current.assignments }
      if (destination && current.names.includes(destination)) {
        assignments[id] = destination
      } else {
        delete assignments[id]
      }
      return { ...current, assignments }
    })
  }

  async function importFiles(files: File[]) {
    setStatus(null)
    try {
      const skill = await importer.mutateAsync(files)
      setSearch('')
      if (activeFolder) {
        try {
          moveSkill(skill.id, activeFolder)
        } catch {
          setStatus({
            message: `已导入“${skill.name}”，但无法保存文件夹位置。`,
            error: true,
          })
          return
        }
      }
      setStatus({ message: `已导入“${skill.name}”。`, error: false })
    } catch (error) {
      setStatus({
        message: error instanceof Error ? error.message : '导入失败，请重试。',
        error: true,
      })
    }
  }

  async function toggleSkill(skill: Skill) {
    setStatus(null)
    try {
      await mutation.mutateAsync({ skill, method: 'PATCH' })
    } catch (error) {
      setStatus({
        message: error instanceof Error ? error.message : '操作失败，请重试。',
        error: true,
      })
    }
  }

  async function submitAction(value: string) {
    if (!action) return
    switch (action.kind) {
      case 'new-folder':
        if (!value) throw new Error('请输入文件夹名称。')
        if (value === '全部技能') throw new Error('请输入其他文件夹名称。')
        updateFolders((current) => {
          if (current.names.includes(value))
            throw new Error('文件夹名称已存在。')
          return { ...current, names: [...current.names, value] }
        })
        break
      case 'delete-folder':
        updateFolders((current) => ({
          names: current.names.filter((name) => name !== action.folder),
          assignments: Object.fromEntries(
            Object.entries(current.assignments).filter(
              ([, name]) => name !== action.folder,
            ),
          ),
        }))
        if (activeFolder === action.folder) selectFolder('')
        break
      case 'move':
        moveSkill(action.skill.id, value)
        break
      case 'delete-skill':
        await mutation.mutateAsync({ skill: action.skill, method: 'DELETE' })
        if (folders.assignments[action.skill.id]) moveSkill(action.skill.id, '')
        setStatus(null)
        break
    }
  }

  if (selected) {
    return (
      <main className="min-h-screen bg-slate-100 p-4 dark:bg-slate-950">
        <SkillCenterDetails
          key={selected.id}
          skill={selected}
          baseUrl={baseUrl}
          onBack={() => selectSkill()}
        />
      </main>
    )
  }

  const loading =
    !catalog.data && (resolving || (!!baseUrl && catalog.isPending))
  const connectionError = serverError || (!resolving && !baseUrl)
  const error = connectionError
    ? '无法连接智能体服务，请启动服务后刷新页面。'
    : catalog.error?.message

  return (
    <main className="flex min-h-screen flex-col bg-slate-100 p-4 dark:bg-slate-950">
      <header className="mb-2 flex flex-wrap items-center justify-between gap-1 px-1">
        <h1 className="font-bold text-slate-800 text-sm dark:text-slate-100">
          技能中心
        </h1>
        <nav
          className="flex flex-wrap items-center gap-3 text-slate-600 text-xs dark:text-slate-300"
          aria-label="技能中心导航"
        >
          <Link
            to="/skill-recorder"
            className="inline-flex items-center gap-1.5 hover:text-blue-700 dark:hover:text-blue-300"
          >
            <Video className="size-3.5" aria-hidden="true" /> 录制新技能
          </Link>
          <Link
            to="/home"
            className="inline-flex items-center gap-1.5 hover:text-blue-700 dark:hover:text-blue-300"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" /> 返回首页
          </Link>
        </nav>
      </header>
      <SkillCenterToolbar
        search={search}
        connected={!!baseUrl}
        refreshing={catalog.isFetching}
        importing={importer.isPending}
        onSearch={setSearch}
        onRefresh={() => void catalog.refetch()}
        onNewFolder={() => setAction({ kind: 'new-folder' })}
        onImport={(files) => void importFiles(files)}
      />
      <section
        aria-label="本地技能"
        className="flex-1 rounded-[14px] border border-slate-200 bg-white px-4 pt-5 pb-6 shadow-[0_1px_3px_rgba(15,23,42,.04)] sm:px-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <SkillFolderBar
          folders={folders.names}
          active={activeFolder}
          onSelect={selectFolder}
          onDelete={(name) =>
            setAction({
              kind: 'delete-folder',
              folder: name,
              count: skills.filter(
                (skill) => folders.assignments[skill.id] === name,
              ).length,
            })
          }
        />
        {status && (
          <p
            role={status.error ? 'alert' : 'status'}
            className={
              status.error
                ? 'mb-4 break-words text-destructive text-sm'
                : 'mb-4 break-words text-emerald-700 text-sm dark:text-emerald-300'
            }
          >
            {status.message}
          </p>
        )}
        {error && (
          <p role="alert" className="mb-4 break-words text-destructive text-sm">
            {error}
          </p>
        )}
        {catalog.data?.errors.map(({ id, message }) => (
          <p
            key={id}
            role="alert"
            className="mb-2 break-words text-destructive text-xs"
          >
            {id}：{message}
          </p>
        ))}
        {selectedId && !loading && !error && (
          <p role="alert" className="mb-4 text-slate-500 text-sm">
            找不到此技能，可能已被移除。
            <button
              type="button"
              className="ml-2 cursor-pointer text-blue-700 underline dark:text-blue-300"
              onClick={() => selectSkill()}
            >
              返回列表
            </button>
          </p>
        )}
        {loading && (
          <p
            role="status"
            className="flex items-center gap-2 py-8 text-slate-500 text-sm dark:text-slate-400"
          >
            <Loader2 className="size-4 animate-spin" />{' '}
            {resolving ? '正在连接智能体服务…' : '正在扫描技能…'}
          </p>
        )}
        {!loading && !error && visible.length === 0 && (
          <div className="grid justify-items-center gap-3 px-2 py-20 text-center text-slate-500 text-sm dark:text-slate-400">
            <FolderOpen className="size-8 text-slate-400" aria-hidden="true" />
            <p>
              {searchTerm
                ? '没有找到匹配的技能或文件'
                : activeFolder
                  ? '此文件夹还没有技能'
                  : '还没有技能，导入技能文件夹或录制新技能即可开始。'}
            </p>
            {(searchTerm || activeFolder) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => selectFolder('')}
              >
                返回全部技能
              </Button>
            )}
          </div>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] items-stretch gap-3.5">
          {visible.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              folder={folders.names.find(
                (name) => name === folders.assignments[skill.id],
              )}
              busy={mutation.isPending}
              onOpen={() => selectSkill(skill.id)}
              onMove={() =>
                setAction({
                  kind: 'move',
                  skill,
                  folder: folders.assignments[skill.id] ?? '',
                })
              }
              onToggle={() => void toggleSkill(skill)}
              onDelete={() => setAction({ kind: 'delete-skill', skill })}
            />
          ))}
        </div>
      </section>
      {action && (
        <SkillCenterDialog
          action={action}
          folders={folders.names}
          onClose={() => setAction(null)}
          onSubmit={submitAction}
        />
      )}
    </main>
  )
}
