import { Hono } from 'hono'
import { z } from 'zod'
import {
  deleteSkill,
  readSkill,
  SkillError,
  saveSkill,
  scanSkills,
  setSkillEnabled,
} from '../../lib/skills/registry'
import { requireTrustedAppOrigin } from '../utils/request-auth'

const ContentSchema = z.object({ content: z.string().max(256 * 1024) })

export function createSkillsRoutes() {
  return new Hono()
    .use('/*', requireTrustedAppOrigin())
    .onError((error, c) =>
      c.json(
        { message: error.message },
        error instanceof SkillError ? error.status : 500,
      ),
    )
    .get('/', async (c) => {
      const result = await scanSkills()
      return c.json({
        ...result,
        skills: result.skills.map(({ content: _content, ...skill }) => skill),
      })
    })
    .get('/:id', async (c) => c.json(await readSkill(c.req.param('id'))))
    .post('/', async (c) => {
      const body = ContentSchema.extend({ id: z.string() }).safeParse(
        await c.req.json().catch(() => null),
      )
      if (!body.success)
        return c.json({ message: '请提供技能文件夹名称和 SKILL.md 内容' }, 400)
      return c.json(await saveSkill(body.data.id, body.data.content, true), 201)
    })
    .put('/:id', async (c) => {
      const body = ContentSchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ message: '技能文件内容无效' }, 400)
      return c.json(await saveSkill(c.req.param('id'), body.data.content))
    })
    .patch('/:id', async (c) => {
      const body = z
        .object({ enabled: z.boolean() })
        .safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ message: '请提供 enabled 开关' }, 400)
      return c.json(await setSkillEnabled(c.req.param('id'), body.data.enabled))
    })
    .delete('/:id', async (c) => {
      await deleteSkill(c.req.param('id'))
      return c.json({ success: true })
    })
}
