import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { FolderOpen, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  importLocalSkill,
  requestSkills,
  SKILLS_QUERY_KEY,
  SKILLS_REFRESH_INTERVAL_MS,
  type Skill,
  type SkillCatalog,
} from '@/modules/skills/skills.api'
import { SkillCard, SkillFolderBar } from './SkillCenterCards'
import { SkillCenterDetails } from './SkillCenterDetails'
import { type SkillCenterAction, SkillCenterDialog } from './SkillCenterDialog'
import { SkillCenterToolbar } from './SkillCenterToolbar'
import { useSkillFolders } from './skill-center-folders'

interface SkillMutationInput {
  skill: Skill
  method: 'PATCH' | 'DELETE'
}

export function SkillCenterPage() {
  const {
    baseUrl,
    isLoading: resolving,
    error: serverError,
  } = useAgentServerUrl(SKILLS_REFRESH_INTERVAL_MS)
  const client = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('skill')
  const { folders, updateFolders } = useSkillFolders()
  const [folder, setFolder] = useState('')
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<{
    action: SkillCenterAction
    trigger: HTMLButtonElement | null
  } | null>(null)
  const [operationError, setOperationError] = useState<string | null>(null)
  const skillsQueryKey = [SKILLS_QUERY_KEY, baseUrl]
  const centerQueryKey = [...skillsQueryKey, 'center']
  const mutationKey = [...skillsQueryKey, 'update-skill']
  const catalog = useQuery<SkillCatalog>({
    queryKey: centerQueryKey,
    enabled: !!baseUrl,
    retry: false,
    refetchInterval: SKILLS_REFRESH_INTERVAL_MS,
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
    client.invalidateQueries({ queryKey: skillsQueryKey })
  const importer = useMutation({
    mutationFn: (files: File[]) => importLocalSkill(baseUrl, files),
    onSuccess: refreshSkills,
  })
  const mutation = useMutation({
    mutationKey,
    mutationFn: async ({ skill, method }: SkillMutationInput) => {
      const path = `/${encodeURIComponent(skill.id)}`
      if (method === 'DELETE') {
        await requestSkills(baseUrl, path, method)
        return null
      }
      return requestSkills<Pick<Skill, 'id' | 'enabled'>>(
        baseUrl,
        path,
        method,
        {
          enabled: !skill.enabled,
        },
      )
    },
    onSuccess: async (updated) => {
      if (!updated) {
        await refreshSkills()
        return
      }

      const catalogKeys = [skillsQueryKey, centerQueryKey]
      // Discard in-flight catalog reads that may have captured the previous status.
      await Promise.all(
        catalogKeys.map((queryKey) =>
          client.cancelQueries({ queryKey, exact: true }),
        ),
      )
      for (const queryKey of catalogKeys) {
        client.setQueryData<SkillCatalog>(
          queryKey,
          (current) =>
            current && {
              ...current,
              skills: current.skills.map((skill) =>
                skill.id === updated.id
                  ? { ...skill, enabled: updated.enabled }
                  : skill,
              ),
            },
        )
      }
    },
  })
  const pendingSkillIds = useMutationState({
    filters: { mutationKey, exact: true, status: 'pending' },
    select: ({ state }) =>
      (state.variables as SkillMutationInput | undefined)?.skill.id,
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
  const supportsSkillCenter = catalog.data?.supportsSkillCenter === true
  const canImport = supportsSkillCenter || skills.some((skill) => !!skill.files)
  const upgradeNotice = catalog.data && !supportsSkillCenter && (
    <p
      role="status"
      className="mb-4 rounded-lg bg-blue-50 px-3 py-2 text-blue-800 text-sm dark:bg-blue-950 dark:text-blue-200"
    >
      {canImport
        ? '请更新智能体服务以使用带版本检查的技能编辑。'
        : '请更新智能体服务以导入目录、查看子文件和调用次数，以及修改技能。'}
    </p>
  )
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

  function openSkill(id: string) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.set('skill', id)
        return next
      },
      {
        replace: !!selectedId,
        state: {
          openedFromSkillList:
            !selectedId || location.state?.openedFromSkillList === true,
        },
      },
    )
  }

  function closeSkill() {
    if (location.state?.openedFromSkillList === true) {
      void navigate(-1)
      return
    }
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('skill')
        return next
      },
      { replace: true },
    )
  }

  function openDialog(
    action: SkillCenterAction,
    trigger: HTMLButtonElement | null,
  ) {
    setDialog({ action, trigger })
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
    setOperationError(null)
    try {
      const skill = await importer.mutateAsync(files)
      setSearch('')
      if (activeFolder) {
        try {
          moveSkill(skill.id, activeFolder)
        } catch {
          setOperationError(`技能“${skill.name}”已保存，但无法加入所选文件夹。`)
        }
      }
    } catch (error) {
      setOperationError(
        error instanceof Error ? error.message : '导入失败，请重试。',
      )
    }
  }

  async function toggleSkill(skill: Skill) {
    setOperationError(null)
    try {
      await mutation.mutateAsync({ skill, method: 'PATCH' })
    } catch (error) {
      setOperationError(
        error instanceof Error ? error.message : '操作失败，请重试。',
      )
    }
  }

  async function submitAction(value: string) {
    const action = dialog?.action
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
        setOperationError(null)
        break
    }
  }

  if (selected) {
    return (
      <main className="min-h-screen bg-slate-100 p-4 dark:bg-slate-950">
        {upgradeNotice}
        <SkillCenterDetails
          key={selected.id}
          skill={selected}
          baseUrl={baseUrl}
          onBack={closeSkill}
        />
      </main>
    )
  }

  const loading =
    !catalog.data && (resolving || (!!baseUrl && catalog.isPending))
  const connectionError = serverError || (!resolving && !baseUrl)
  const error = connectionError
    ? '无法连接智能体服务，页面将自动重试。'
    : catalog.error?.message

  return (
    <main className="flex min-h-screen flex-col bg-slate-100 p-4 dark:bg-slate-950">
      <header className="mb-2 px-1">
        <h1 className="font-bold text-slate-800 text-sm dark:text-slate-100">
          技能中心
        </h1>
      </header>
      <SkillCenterToolbar
        search={search}
        canImport={canImport && !catalog.isError}
        importing={importer.isPending}
        onSearch={setSearch}
        onNewFolder={(trigger) => openDialog({ kind: 'new-folder' }, trigger)}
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
          onDelete={(name, trigger) =>
            openDialog(
              {
                kind: 'delete-folder',
                folder: name,
                count: skills.filter(
                  (skill) => folders.assignments[skill.id] === name,
                ).length,
              },
              trigger,
            )
          }
        />
        {upgradeNotice}
        {operationError && (
          <p role="alert" className="mb-4 break-words text-destructive text-sm">
            {operationError}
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
              onClick={closeSkill}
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
                  : canImport
                    ? '还没有技能，导入包含 SKILL.md 的文件夹即可开始。'
                    : '还没有技能'}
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
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] items-stretch gap-4">
          {visible.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              folder={folders.names.find(
                (name) => name === folders.assignments[skill.id],
              )}
              busy={pendingSkillIds.includes(skill.id)}
              onOpen={() => openSkill(skill.id)}
              onMove={(trigger) =>
                openDialog(
                  {
                    kind: 'move',
                    skill,
                    folder: folders.assignments[skill.id] ?? '',
                  },
                  trigger,
                )
              }
              onToggle={() => void toggleSkill(skill)}
              onDelete={(trigger) =>
                openDialog({ kind: 'delete-skill', skill }, trigger)
              }
            />
          ))}
        </div>
      </section>
      {dialog && (
        <SkillCenterDialog
          action={dialog.action}
          trigger={dialog.trigger}
          folders={folders.names}
          onClose={() => setDialog(null)}
          onSubmit={submitAction}
        />
      )}
    </main>
  )
}
