/** 将用户确认的技能文档交给浏览器保存，记录器不推测安装目录或弹出目录选择框。 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { ReplayPlan } from '../../shared/src/schemas/recorded-replay'
import { createLogger } from './logger'

const log = createLogger('BrowserSkills')

/** 预览标识作为保存幂等标识，通信超时后重试不会重复创建同一份技能。 */
export async function saveBrowserSkill(
  name: string,
  markdown: string,
  saveId: string,
  replay?: ReplayPlan,
): Promise<string> {
  if (!process.connected || !process.send) {
    throw new Error(
      '未连接 AI 浏览器，无法保存技能。请从浏览器的“技能录制”入口打开记录器。',
    )
  }
  const id = randomUUID()
  try {
    return await new Promise<string>((resolve, reject) => {
      const finish = (error?: Error, file?: string) => {
        clearTimeout(timer)
        process.off('message', onMessage)
        process.off('disconnect', onDisconnect)
        if (error) reject(error)
        else resolve(file!)
      }
      const onDisconnect = () =>
        finish(
          new Error(
            '浏览器连接已断开，无法确认保存结果。请重新打开记录器并检查技能库。',
          ),
        )
      const onMessage = (input: unknown) => {
        if (!input || typeof input !== 'object') return
        const message = input as {
          type?: string
          id?: string
          ok?: boolean
          path?: string
          error?: string
        }
        if (
          message.type !== 'skill-recorder:save-response' ||
          message.id !== id
        )
          return
        if (!message.ok) {
          finish(new Error(message.error ?? '保存到浏览器技能库失败，请重试。'))
          return
        }
        if (
          typeof message.path !== 'string' ||
          !path.isAbsolute(message.path) ||
          path.basename(message.path) !== 'SKILL.md'
        ) {
          finish(new Error('浏览器返回的技能保存路径无效，请检查技能库。'))
          return
        }
        finish(undefined, message.path)
      }
      const timer = setTimeout(
        () => finish(new Error('等待浏览器保存技能超时，可重试确认保存结果。')),
        30_000,
      )
      process.on('message', onMessage)
      process.on('disconnect', onDisconnect)
      try {
        process.send!(
          { type: 'skill-recorder:save-request', id, saveId, name, markdown, ...(replay && { replay }) },
          (error: Error | null) => {
            if (error)
              finish(
                new Error(
                  '向浏览器发送技能保存请求失败，请检查本地服务后重试。',
                ),
              )
          },
        )
      } catch (error) {
        finish(
          error instanceof Error
            ? error
            : new Error('浏览器技能保存通信失败。'),
        )
      }
    })
  } catch (error) {
    log.error('保存到浏览器技能库失败', {
      function: 'saveBrowserSkill',
      requestId: id,
      saveId,
      name,
      exceptionType: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
    throw error
  }
}
