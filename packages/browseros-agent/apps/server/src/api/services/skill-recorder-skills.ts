/** 通过浏览器技能库保存已审阅文档，并让同一预览的通信重试复用保存结果。 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { SkillError, saveNewSkill } from '../../lib/skills/registry'

const SaveRequest = z
  .object({
    saveId: z.string().uuid(),
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
    markdown: z.string().max(256 * 1024),
  })
  .strict()

export interface RecorderSkillReceipt {
  path: string
  id: string
}

export class RecorderSkillStore {
  private readonly saved = new Map<
    string,
    {
      digest: string
      result: Promise<RecorderSkillReceipt>
    }
  >()

  /** 保存目标由浏览器注册表决定，请求方只提供名称、审阅内容及预览标识。 */
  save(input: unknown): Promise<RecorderSkillReceipt> {
    const parsed = SaveRequest.safeParse(input)
    if (!parsed.success)
      return Promise.reject(
        new SkillError('保存技能的名称、内容或预览标识无效'),
      )
    const { saveId, name, markdown } = parsed.data
    const digest = createHash('sha256')
      .update(JSON.stringify([name, markdown]))
      .digest('hex')
    const existing = this.saved.get(saveId)
    if (existing) {
      if (existing.digest !== digest)
        return Promise.reject(
          new SkillError('技能预览内容已经变化，请重新审阅后保存'),
        )
      return existing.result
    }
    const result = saveNewSkill(name, markdown).then((skill) => ({
      path: skill.path,
      id: skill.id,
    }))
    this.saved.set(saveId, { digest, result })
    // 失败保留在界面中供重试；服务端只记住成功或正在写入的请求。
    void result.catch(() => {
      this.saved.delete(saveId)
    })
    return result
  }
}
