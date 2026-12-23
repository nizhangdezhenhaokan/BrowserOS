import { TIMEOUTS } from '@browseros/shared/constants/timeouts'

export const SKILLS_QUERY_KEY = 'local-skills'
export const SKILLS_REFRESH_INTERVAL_MS = 10_000

export interface Skill {
  id: string
  name: string
  description: string
  enabled: boolean
  path: string
  content?: string
  revision?: string
  files?: string[]
  usage?: { chat: number; scheduled: number }
}

export interface SkillCatalog {
  directory: string
  skills: Skill[]
  errors: { id: string; message: string }[]
  supportsSkillCenter?: boolean
}

export class SkillRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message)
  }
}

export async function requestSkills<T>(
  baseUrl: string | undefined,
  path = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (!baseUrl) throw new Error('智能体服务尚未连接')
  const timeout = AbortSignal.timeout(TIMEOUTS.LOCAL_SERVICE_REQUEST)
  try {
    const response = await fetch(`${baseUrl}/skills${path}`, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body instanceof FormData
        ? { body }
        : body !== undefined
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
    })
    const data = await response.json().catch((error: unknown) => {
      if (timeout.aborted || signal?.aborted) throw error
      return null
    })
    if (!response.ok) {
      if (typeof data?.message === 'string') {
        throw new SkillRequestError(data.message, response.status)
      }
      if (response.status === 404) {
        throw new Error(
          '当前智能体服务未提供技能管理接口，请更新服务端并重启浏览器。',
        )
      }
      throw new Error(`技能操作失败（HTTP ${response.status}）`)
    }
    if (!data || typeof data !== 'object') {
      throw new Error('技能服务返回的数据格式不正确')
    }
    return data as T
  } catch (error) {
    if (signal?.aborted) throw error
    if (timeout.aborted) {
      throw new Error('技能服务请求超时，请确认智能体服务已启动后重试。')
    }
    if (error instanceof TypeError) {
      throw new Error('无法连接技能服务，请确认智能体服务已启动后重试。')
    }
    throw error
  }
}

export async function importLocalSkill(
  baseUrl: string | undefined,
  files: File[],
): Promise<Skill> {
  const folder = files[0]?.webkitRelativePath.split('/')[0]
  const entries = files
    .map((file) => ({
      file,
      path: folder
        ? file.webkitRelativePath.slice(folder.length + 1)
        : file.name,
    }))
    .filter(({ path }) => !path.split('/').some((part) => part.startsWith('.')))
  const manifest = entries.find(({ path }) => /^skill\.md$/iu.test(path))
  if (!manifest) throw new Error('请选择包含 SKILL.md 的技能文件夹。')
  if (
    entries.length > 500 ||
    entries.reduce((sum, { file }) => sum + file.size, 0) > 20 * 1024 * 1024
  ) {
    throw new Error('技能包不能超过 20 MB 或 500 个文件。')
  }

  const name =
    folder ||
    (await manifest.file.text()).match(/^name:[ \t]*["']?([\w-]+)/mu)?.[1]
  const id =
    name
      ?.replace(/[^\w-]+/gu, '-')
      .replace(/^[^a-z0-9]+/iu, '')
      .slice(0, 100) || 'skill'
  const body = new FormData()
  body.set('id', id)
  for (const { file, path } of entries) {
    body.append('path', path)
    body.append('file', file)
  }
  return requestSkills<Skill>(baseUrl, '/import', 'POST', body)
}
