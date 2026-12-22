import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'

export const sampleSkillText = '受控原技能 <b>只显示文字</b>'
export function skillDoc(name: string, body: string) {
  return `---\nname: ${name}\ndescription: 测试目录\ndisable-model-invocation: true\n---\n${body}\n`
}
export async function seedNativeSkills(
  path: string,
  principal: NativeProfileBinding,
) {
  const root = join(dirname(path), 'trusted-local-skills')
  const policy = join(dirname(path), 'authorized-skills.json')
  async function write(skillId: string, body: string) {
    const dir = join(root, skillId)
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    await writeFile(file, skillDoc(skillId, body))
    return file
  }
  const original = await write('alpha', sampleSkillText)
  await write('bravo', '仅可查看条目')
  await write('charlie', '第三个技能')
  await write('delta', '📚'.repeat(2000))
  await write(
    'echo',
    [
      'Authorization: Bearer private-fixture-token',
      'C:\\hidden\\file https://loopback.invalid/service',
      '{"apiKey":"hidden-json"}',
      'oauth_token: hidden-oauth',
      'cookie=hidden-cookie',
      'http:\\/\\/hidden.invalid',
      '/路径含空格 hidden',
      '10.4.2.1:8123/hidden',
      '[::1]:8123/hidden',
      '-----BEGIN PRIVATE KEY-----',
      'hidden-pem',
      '-----END PRIVATE KEY-----',
      '正文末行',
    ].join('\n'),
  )
  await write('hidden', '未获授权技能')
  await write('trigger-finance-audit', '已停用')
  const grants = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'trigger-finance-audit',
  ].map((skillId) => ({ skillId, read: skillId !== 'bravo' }))
  await writeFile(
    policy,
    JSON.stringify({
      ...principal,
      roots: [{ path: root, source: 'user' }],
      grants,
    }),
  )
  return {
    environment: { HARNESS_NATIVE_SKILL_CONFIG: policy },
    original,
    replace: async (body: string) => {
      const candidate = join(dirname(path), 'replacement.md')
      await writeFile(candidate, skillDoc('alpha', body))
      await rename(candidate, original)
    },
    revoke: () => unlink(policy),
  }
}
