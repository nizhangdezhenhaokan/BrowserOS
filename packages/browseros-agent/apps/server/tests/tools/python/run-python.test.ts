import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolSet } from 'ai'
import type { z } from 'zod/v4'
import { buildSystemPrompt } from '../../../src/agent/prompt'
import { buildSkillToolSet } from '../../../src/agent/skill-tools'
import {
  configureSkillsDirectory,
  saveSkill,
  setSkillEnabled,
} from '../../../src/lib/skills/registry'
import type { PythonCdp } from '../../../src/tools/python/run-python'

let directory: string
let skillRoot: string
const metadata =
  '---\nname: Python demo\ndescription: Run a Python script\n---\nUse scripts/main.py\n'
const catalog = [{ id: 'demo', enabled: true }]
const success = {
  status: 'exited',
  exitCode: 0,
  standardOutput: '中文 output',
  standardError: '',
  errorMessage: '',
  stdoutTruncated: false,
  stderrTruncated: false,
}

async function execute(
  tools: ToolSet,
  name: string,
  input: unknown,
  signal?: AbortSignal,
) {
  const selected = tools[name]
  if (!selected.execute) throw new Error(`Tool ${name} is not executable`)
  const schema = selected.inputSchema as z.ZodType
  return (await selected.execute(schema.parse(input), {
    toolCallId: 'test',
    messages: [],
    abortSignal: signal,
  })) as Record<string, unknown>
}

function bridge(result: Record<string, unknown> = success) {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const cdp: PythonCdp = {
    async cdp(method, params = {}) {
      calls.push({ method, params })
      return method === 'Python.getResult' ? { running: false, result } : {}
    },
  }
  return { cdp, calls }
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gensideai-run-python-test-'))
  configureSkillsDirectory(directory)
  await saveSkill('demo', metadata, true)
  skillRoot = await realpath(join(directory, '.skills/demo'))
  await mkdir(join(skillRoot, 'scripts'))
  await writeFile(join(skillRoot, 'scripts/main.py'), "print('bundled')\n")
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  configureSkillsDirectory(process.cwd())
})

describe('run_python skill tool', () => {
  it('registers execution only with enabled skills, a browser bridge and execution mode', () => {
    const { cdp } = bridge()
    expect(buildSkillToolSet([], { pythonCdp: cdp })).toEqual({})
    expect(
      buildSkillToolSet([{ id: 'demo', enabled: false }], { pythonCdp: cdp }),
    ).toEqual({})
    expect(Object.keys(buildSkillToolSet(catalog))).toEqual(['load_skill'])
    expect(
      Object.keys(
        buildSkillToolSet(catalog, { pythonCdp: cdp, readOnly: true }),
      ),
    ).toEqual(['load_skill'])
    expect(Object.keys(buildSkillToolSet(catalog, { pythonCdp: cdp }))).toEqual(
      ['load_skill', 'run_recorded_replay', 'run_python'],
    )
  })

  it('requires loading a catalog skill before execution', async () => {
    const { cdp, calls } = bridge()
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await expect(
      execute(tools, 'run_python', {
        skill_id: 'demo',
        script_path: 'scripts/main.py',
      }),
    ).rejects.toThrow('load_skill')
    await expect(
      execute(tools, 'load_skill', { id: 'unknown' }),
    ).rejects.toThrow('unavailable')
    expect(calls).toEqual([])
  })

  it('passes real absolute script paths, working directory and individual arguments to bundled execution', async () => {
    const { cdp, calls } = bridge()
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    const loaded = await execute(tools, 'load_skill', { id: 'demo' })
    expect(loaded.directory).toBe(skillRoot)
    const result = await execute(tools, 'run_python', {
      skill_id: 'demo',
      script_path: 'scripts/main.py',
      arguments: ['a b', '', '中文', '& | >'],
    })
    expect(result).toEqual({ isError: false, ...success })
    expect(calls.map((call) => call.method)).toEqual([
      'Python.start',
      'Python.getResult',
    ])
    expect(calls[0].params).toEqual({
      executionId: expect.any(String),
      scriptPath: join(skillRoot, 'scripts/main.py'),
      skillDirectory: skillRoot,
      arguments: ['a b', '', '中文', '& | >'],
      workingDirectory: skillRoot,
      timeoutMs: 300_000,
      maxOutputBytes: 65_536,
    })
    expect(calls[1].params.executionId).toBe(calls[0].params.executionId)
  })

  it('rechecks disabled skills even after loading', async () => {
    const { cdp, calls } = bridge()
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    await setSkillEnabled('demo', false)
    await expect(
      execute(tools, 'run_python', {
        skill_id: 'demo',
        script_path: 'scripts/main.py',
      }),
    ).rejects.toThrow('停用')
    expect(calls).toEqual([])
  })

  it('rejects absolute paths, traversal, directory junction escapes and invalid files', async () => {
    const { cdp, calls } = bridge()
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    await writeFile(join(directory, 'outside.py'), 'print(1)')
    await symlink(directory, join(skillRoot, 'external'), 'junction')
    await writeFile(join(skillRoot, 'not-python.txt'), 'text')
    for (const script_path of [
      join(skillRoot, 'scripts/main.py'),
      '../../outside.py',
      'external/outside.py',
      'not-python.txt',
      'scripts',
    ]) {
      await expect(
        execute(tools, 'run_python', { skill_id: 'demo', script_path }),
      ).rejects.toThrow()
    }
    await expect(
      execute(tools, 'run_python', {
        skill_id: 'demo',
        script_path: 'scripts/main.py',
        working_directory: '../..',
      }),
    ).rejects.toThrow('离开技能目录')
    expect(calls).toEqual([])
  })

  it.each([
    { ...success, exitCode: 7, standardError: 'Traceback' },
    { ...success, status: 'timed_out', exitCode: 1 },
    { ...success, status: 'interpreter_not_found', exitCode: undefined },
  ])(
    'preserves failure details and marks unsuccessful execution',
    async (outcome) => {
      const { cdp } = bridge(outcome)
      const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
      await execute(tools, 'load_skill', { id: 'demo' })
      const result = await execute(tools, 'run_python', {
        skill_id: 'demo',
        script_path: 'scripts/main.py',
      })
      expect(result.isError).toBe(true)
      expect(result.status).toBe(outcome.status)
      expect(result.standardError).toBe(outcome.standardError)
    },
  )

  it('uses the requested relative working directory and preserves truncation markers', async () => {
    const { cdp, calls } = bridge({ ...success, stdoutTruncated: true })
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    const result = await execute(tools, 'run_python', {
      skill_id: 'demo',
      script_path: 'scripts/main.py',
      working_directory: 'scripts',
      timeout_ms: 1500,
    })
    expect(calls[0].params.workingDirectory).toBe(join(skillRoot, 'scripts'))
    expect(calls[0].params.timeoutMs).toBe(1500)
    expect(result.stdoutTruncated).toBe(true)
  })

  it('terminates the same execution when cancellation races the start reply', async () => {
    const controller = new AbortController()
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const cdp: PythonCdp = {
      async cdp(method, params = {}) {
        calls.push({ method, params })
        if (method === 'Python.start') {
          queueMicrotask(() => controller.abort(new Error('cancelled by user')))
          return new Promise(() => {})
        }
        return {}
      },
    }
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    await expect(
      execute(
        tools,
        'run_python',
        { skill_id: 'demo', script_path: 'scripts/main.py' },
        controller.signal,
      ),
    ).rejects.toThrow('cancelled by user')
    expect(calls.map((call) => call.method)).toEqual([
      'Python.start',
      'Python.terminate',
    ])
    expect(calls[1].params.executionId).toBe(calls[0].params.executionId)
  })

  it('cleans up on transport errors and never falls back to a host interpreter', async () => {
    const calls: string[] = []
    const cdp: PythonCdp = {
      async cdp(method) {
        calls.push(method)
        if (method === 'Python.getResult') throw new Error('connection lost')
        return {}
      },
    }
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    await expect(
      execute(tools, 'run_python', {
        skill_id: 'demo',
        script_path: 'scripts/main.py',
      }),
    ).rejects.toThrow('connection lost')
    expect(calls).toEqual([
      'Python.start',
      'Python.getResult',
      'Python.terminate',
    ])
  })

  it('polls running jobs until the final result is consumed', async () => {
    const { cdp } = bridge()
    const original = cdp.cdp.bind(cdp)
    let polls = 0
    cdp.cdp = async (method, params) => {
      if (method === 'Python.getResult' && ++polls < 3) return { running: true }
      return original(method, params)
    }
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    expect(
      (
        await execute(tools, 'run_python', {
          skill_id: 'demo',
          script_path: 'scripts/main.py',
        })
      ).isError,
    ).toBe(false)
    expect(polls).toBe(3)
  })

  it('rejects invalid timeouts and NUL arguments before launching', async () => {
    const { cdp, calls } = bridge()
    const tools = buildSkillToolSet(catalog, { pythonCdp: cdp })
    await execute(tools, 'load_skill', { id: 'demo' })
    for (const extra of [
      { timeout_ms: 0 },
      { timeout_ms: 600001 },
      { arguments: ['nul\0arg'] },
    ]) {
      await expect(
        execute(tools, 'run_python', {
          skill_id: 'demo',
          script_path: 'scripts/main.py',
          ...extra,
        }),
      ).rejects.toThrow()
    }
    expect(calls).toEqual([])
  })

  it('documents execution only when the tool is actually available', () => {
    const skills = [{ id: 'demo', name: 'Demo', description: 'Demo Python' }]
    expect(
      buildSystemPrompt({ skills, pythonExecutionAvailable: true }),
    ).toContain('run_python')
    expect(buildSystemPrompt({ skills })).not.toContain('run_python')
    expect(
      buildSystemPrompt({
        skills,
        pythonExecutionAvailable: true,
        chatMode: true,
      }),
    ).not.toContain('run_python')
  })
})
