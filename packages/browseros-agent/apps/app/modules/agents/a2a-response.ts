/** Do not expose HTML/plain-text server responses as JSON parser errors in the UI. */
export async function readA2AResponse<T>(response: {
  ok: boolean
  status: number
  json(): Promise<T>
}): Promise<T> {
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    const error =
      body && typeof body === 'object'
        ? (body as { error?: { message?: unknown } }).error
        : undefined
    if (
      error &&
      typeof error === 'object' &&
      typeof error.message === 'string'
    ) {
      throw new Error(error.message)
    }
    if (response.status === 404) {
      throw new Error(
        '当前 GensideAI 本地服务没有提供 A2A 接口，请启动或更新包含 A2A 功能的 Bun Server。',
      )
    }
    if (response.status === 403)
      throw new Error('当前页面没有访问 GensideAI 本地服务的权限。')
    throw new Error(
      `专业智能体操作失败（HTTP ${response.status}），请检查 GensideAI 本地服务。`,
    )
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(
      'GensideAI 本地服务返回了无效响应，请确认连接的是包含 A2A 功能的 Bun Server。',
    )
  }
  return body
}
