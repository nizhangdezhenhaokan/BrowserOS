import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolSet } from 'ai'
import type { z } from 'zod/v4'
import { buildSkillToolSet } from '../../../src/agent/skill-tools'
import {
  configureSkillsDirectory,
  saveSkill,
  setSkillEnabled,
} from '../../../src/lib/skills/registry'

const skillId = 'trigger-finance-audit'
const contextId = crypto.randomUUID()
const conversationId = crypto.randomUUID()
const credentialRef = crypto.randomUUID()
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'browseros-credential-tools-'))
  configureSkillsDirectory(directory)
  await saveSkill(skillId, '---\nname: Finance\ndescription: Test\n---\n', true)
  await mkdir(join(directory, '.skills', skillId, 'scripts'))
  await writeFile(
    join(directory, '.skills', skillId, 'scripts/trigger.py'),
    'print("fixture")',
  )
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  configureSkillsDirectory(process.cwd())
})

function fixture(
  request: () => unknown = () => ({
    requestId: 'request',
    status: 'ready',
    credentialRef,
  }),
) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const cdp = {
    async cdp(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params })
      if (method === 'Python.requestCredentials') return request()
      if (method === 'Python.getCredentialRequest')
        return { status: 'ready', credentialRef }
      if (method === 'Python.getResult')
        return {
          running: false,
          result: {
            status: 'exited',
            exitCode: 0,
            standardOutput: '{"success":true,"request_id":"fixture"}',
            standardError: '',
            errorMessage: '',
            stdoutTruncated: false,
            stderrTruncated: false,
          },
        }
      return {}
    },
  }
  const tools = buildSkillToolSet([{ id: skillId, enabled: true }], {
    pythonCdp: cdp,
    conversationId,
    credentialContextRef: { current: contextId },
  })
  return { calls, cdp, tools }
}

async function execute(
  tools: ToolSet,
  name: string,
  input: unknown,
  signal?: AbortSignal,
) {
  const selected = tools[name]
  const schema = selected.inputSchema as z.ZodType
  if (!selected.execute) throw new Error('Tool is not executable')
  return await selected.execute(schema.parse(input), {
    toolCallId: 'test',
    messages: [],
    abortSignal: signal,
  })
}

describe('temporary credential tools', () => {
  it('requires a loaded enabled skill and returns only an opaque credential reference', async () => {
    const { tools, calls } = fixture()
    await expect(
      execute(tools, 'request_credentials', { skill_id: skillId }),
    ).rejects.toThrow('load_skill')
    expect(calls).toEqual([])
    await execute(tools, 'load_skill', { id: skillId })
    expect(
      await execute(tools, 'request_credentials', { skill_id: skillId }),
    ).toEqual({
      status: 'ready',
      skill_id: skillId,
      credential_ref: credentialRef,
    })
    expect(calls[0]).toEqual({
      method: 'Python.requestCredentials',
      params: {
        credentialContextId: contextId,
        conversationId,
        skillId,
        replace: false,
      },
    })
    await setSkillEnabled(skillId, false)
    await expect(
      execute(tools, 'request_credentials', { skill_id: skillId }),
    ).rejects.toThrow('停用')
  })

  it('forwards only business data and refs to Python.start; the browser injects the secrets', async () => {
    const { tools, calls } = fixture()
    await execute(tools, 'load_skill', { id: skillId })
    await execute(tools, 'run_python', {
      skill_id: skillId,
      script_path: 'scripts/trigger.py',
      credential_ref: credentialRef,
      input_json: { scenario: 'finance_single', cert_no: '000123' },
    })
    const start = calls.find((call) => call.method === 'Python.start')
    expect(start?.params).toMatchObject({
      arguments: [],
      credentialContextId: contextId,
      conversationId,
      credentialRef,
      inputJson: '{"scenario":"finance_single","cert_no":"000123"}',
    })
    expect(start?.params).not.toHaveProperty('account')
    expect(start?.params).not.toHaveProperty('password')
    expect(start?.params).not.toHaveProperty('standardInput')
  })

  it('rejects plaintext credential parameters and unbound script execution', async () => {
    const { tools, calls } = fixture()
    await execute(tools, 'load_skill', { id: skillId })
    await expect(
      execute(tools, 'run_python', {
        skill_id: skillId,
        script_path: 'scripts/trigger.py',
        arguments: [
          '--account',
          'fixture-account',
          '--password',
          'fixture-password',
        ],
      }),
    ).rejects.toThrow('request_credentials')
    await expect(
      execute(tools, 'run_python', {
        skill_id: skillId,
        script_path: 'scripts/other.py',
        credential_ref: credentialRef,
        input_json: { scenario: 'finance' },
      }),
    ).rejects.toThrow('绑定')
    await expect(
      execute(tools, 'run_python', {
        skill_id: skillId,
        script_path: 'scripts/trigger.py',
        credential_ref: credentialRef,
        input_json: { scenario: 'finance', account: 'fixture-account' },
      }),
    ).rejects.toThrow('不允许账号')
    expect(calls.some((call) => call.method === 'Python.start')).toBe(false)
  })

  it('waits for the native form and cancels the pending request when the task stops', async () => {
    const requested = Promise.withResolvers<void>()
    const { tools, calls } = fixture(() => {
      requested.resolve()
      return { requestId: 'waiting-request', status: 'pending' }
    })
    await execute(tools, 'load_skill', { id: skillId })
    const abort = new AbortController()
    const result = execute(
      tools,
      'request_credentials',
      { skill_id: skillId },
      abort.signal,
    )
    await requested.promise
    // Let the response install its cancellation cleanup before aborting.
    await new Promise((resolve) => setTimeout(resolve, 0))
    abort.abort()
    await expect(result).rejects.toThrow()
    expect(
      calls.some(
        (call) =>
          call.method === 'Python.cancelCredentialRequest' &&
          call.params.requestId === 'waiting-request',
      ),
    ).toBe(true)
    expect(calls.some((call) => call.method === 'Python.start')).toBe(false)
  })

  it('cancels a native request whose response arrives after the caller aborts', async () => {
    const response = Promise.withResolvers<unknown>()
    const requested = Promise.withResolvers<void>()
    const { tools, calls } = fixture(() => {
      requested.resolve()
      return response.promise
    })
    await execute(tools, 'load_skill', { id: skillId })
    const abort = new AbortController()
    const result = execute(
      tools,
      'request_credentials',
      { skill_id: skillId },
      abort.signal,
    )
    await requested.promise
    abort.abort()
    await expect(result).rejects.toThrow()
    response.resolve({ requestId: 'late-request', status: 'pending' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(
      calls.some(
        (call) =>
          call.method === 'Python.cancelCredentialRequest' &&
          call.params.requestId === 'late-request',
      ),
    ).toBe(true)
  })

  it('reports user cancellation and does not expose execution in read-only mode', async () => {
    const { tools, cdp, calls } = fixture(() => ({
      requestId: 'cancelled',
      status: 'cancelled',
    }))
    await execute(tools, 'load_skill', { id: skillId })
    expect(
      await execute(tools, 'request_credentials', { skill_id: skillId }),
    ).toMatchObject({ status: 'cancelled' })
    expect(calls.some((call) => call.method === 'Python.start')).toBe(false)
    const readOnly = buildSkillToolSet([{ id: skillId, enabled: true }], {
      pythonCdp: cdp,
      readOnly: true,
      conversationId,
      credentialContextRef: { current: contextId },
    })
    expect(Object.keys(readOnly)).toEqual(['load_skill'])
  })

  it('rejects missing native context and can explicitly replace prior credentials', async () => {
    const { tools, cdp, calls } = fixture()
    await execute(tools, 'load_skill', { id: skillId })
    await execute(tools, 'request_credentials', {
      skill_id: skillId,
      replace: true,
    })
    expect(calls[0].params.replace).toBe(true)
    const unbound = buildSkillToolSet([{ id: skillId, enabled: true }], {
      pythonCdp: cdp,
      conversationId,
    })
    await execute(unbound, 'load_skill', { id: skillId })
    await expect(
      execute(unbound, 'request_credentials', { skill_id: skillId }),
    ).rejects.toThrow('临时凭据表单')
  })
})
