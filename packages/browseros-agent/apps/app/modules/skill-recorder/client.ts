/** 技能录制页面只请求可信本地服务启动固定记录器，不传递命令、路径或模型密钥。 */
import { z } from 'zod'

const launchResultSchema = z.object({
  status: z.enum(['launched', 'running']),
  pid: z.number().int().positive(),
})

/** 为连接旧服务和启动失败提供可操作的说明，避免把 HTTP 成功误当成窗口已经就绪。 */
export async function launchSkillRecorder(
  baseUrl: string,
  signal: AbortSignal,
) {
  const response = await fetch(
    `${baseUrl.replace(/\/$/, '')}/skill-recorder/launch`,
    {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    },
  )
  if (response.status === 404) {
    throw new Error(
      '本地服务尚未加载技能录制入口，请重启 GensideAI 本地服务后重试。',
    )
  }
  const payload: unknown = await response.json()
  if (!response.ok) {
    const error = z
      .object({ error: z.object({ message: z.string() }) })
      .safeParse(payload)
    throw new Error(
      error.success
        ? error.data.error.message
        : `技能记录器启动失败（HTTP ${response.status}）。`,
    )
  }
  return launchResultSchema.parse(payload)
}
