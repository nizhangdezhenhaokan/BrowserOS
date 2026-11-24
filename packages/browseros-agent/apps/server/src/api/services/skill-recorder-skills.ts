/** 通过浏览器技能库保存已审阅文档，并让同一预览的通信重试复用保存结果。 */
import { createHash } from 'node:crypto'
import { replayPlanSchema } from '@browseros/shared/schemas/recorded-replay'
import { z } from 'zod'
import { replaySource } from '../../lib/skills/recorded-replay'
import {
  importSkillPackage,
  SkillError,
  saveNewSkill,
} from '../../lib/skills/registry'

const SaveRequest = z
  .object({
    saveId: z.string().uuid(),
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
    markdown: z.string().max(256 * 1024),
    replay: replayPlanSchema.optional(),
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
    const { saveId, name, markdown, replay } = parsed.data
    const digest = createHash('sha256')
      .update(JSON.stringify([name, markdown, replay]))
      .digest('hex')
    const existing = this.saved.get(saveId)
    if (existing) {
      if (existing.digest !== digest)
        return Promise.reject(
          new SkillError('技能预览内容已经变化，请重新审阅后保存'),
        )
      return existing.result
    }
    const save = replay
      ? importSkillPackage(name, [
          { path: 'SKILL.md', file: new File([markdown], 'SKILL.md') },
          {
            path: 'scripts/replay.py',
            file: new File([replaySource], 'replay.py'),
          },
          {
            path: 'scripts/replay.json',
            file: new File([JSON.stringify(replay, null, 2)], 'replay.json'),
          },
        ])
      : saveNewSkill(name, markdown)
    const result = save.then((skill) => ({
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
