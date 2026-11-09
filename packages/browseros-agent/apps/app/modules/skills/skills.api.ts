import { TIMEOUTS } from '@browseros/shared/constants/timeouts'

export const SKILLS_QUERY_KEY = 'local-skills'

export interface Skill {
  id: string
  name: string
  description: string
  enabled: boolean
  path: string
  content?: string
}

export interface SkillCatalog {
  directory: string
  skills: Skill[]
  errors: { id: string; message: string }[]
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
      ...(body !== undefined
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
      if (typeof data?.message === 'string') throw new Error(data.message)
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
      throw new Error(
        '技能服务请求超时，请确认智能体服务已启动，然后点击刷新重试。',
      )
    }
    if (error instanceof TypeError) {
      throw new Error(
        '无法连接技能服务，请确认智能体服务已启动，然后点击刷新重试。',
      )
    }
    throw error
  }
}
