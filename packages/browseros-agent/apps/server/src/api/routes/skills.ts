import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  deleteSkill,
  importSkillPackage,
  listSkillFiles,
  MAX_SKILL_PACKAGE_BYTES,
  MAX_SKILL_PACKAGE_FILES,
  readSkill,
  readSkillDocument,
  SkillError,
  saveSkill,
  scanSkills,
  setSkillEnabled,
  skillRevision,
} from '../../lib/skills/registry'
import { readSkillUsage } from '../../lib/skills/usage'
import { requireTrustedAppOrigin } from '../utils/request-auth'

const ContentSchema = z.object({ content: z.string().max(256 * 1024) })
const UpdateSchema = ContentSchema.extend({
  expectedRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
})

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
      const includeFiles = c.req.query('files') === '1'
      return c.json({
        ...result,
        ...(includeFiles && { supportsSkillCenter: true }),
        skills: await Promise.all(
          result.skills.map(async ({ content: _content, ...skill }) => {
            if (!includeFiles) return skill
            const [files, usage] = await Promise.all([
              listSkillFiles(skill.id).catch(() => []),
              readSkillUsage(skill.path),
            ])
            return { ...skill, files, usage }
          }),
        ),
      })
    })
    .post(
      '/import',
      bodyLimit({
        maxSize: MAX_SKILL_PACKAGE_BYTES + MAX_SKILL_PACKAGE_FILES * 1024,
        onError: (c) => c.json({ message: '技能包不能超过 20 MB' }, 413),
      }),
      async (c) => {
        const body = await c.req.formData().catch(() => null)
        const id = body?.get('id')
        const paths = body?.getAll('path') ?? []
        const files = body?.getAll('file') ?? []
        if (typeof id !== 'string' || paths.length !== files.length) {
          throw new SkillError('请选择有效的技能文件夹')
        }
        const entries = files.map((file, index) => {
          const path = paths[index]
          if (!(file instanceof File) || typeof path !== 'string') {
            throw new SkillError('请选择有效的技能文件夹')
          }
          return { path, file }
        })
        return c.json(await importSkillPackage(id, entries), 201)
      },
    )
    .get('/:id/document', async (c) =>
      c.json(
        await readSkillDocument(c.req.param('id'), c.req.query('path') ?? ''),
      ),
    )
    .get('/:id', async (c) => {
      const skill = await readSkill(c.req.param('id'))
      return c.json({ ...skill, revision: skillRevision(skill.content) })
    })
    .post('/', async (c) => {
      const body = ContentSchema.extend({ id: z.string() }).safeParse(
        await c.req.json().catch(() => null),
      )
      if (!body.success)
        return c.json({ message: '请提供技能文件夹名称和 SKILL.md 内容' }, 400)
      return c.json(await saveSkill(body.data.id, body.data.content, true), 201)
    })
    .put('/:id', async (c) => {
      const body = UpdateSchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ message: '技能文件内容无效' }, 400)
      const skill = await saveSkill(
        c.req.param('id'),
        body.data.content,
        false,
        body.data.expectedRevision,
      )
      return c.json({ ...skill, revision: skillRevision(skill.content) })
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
