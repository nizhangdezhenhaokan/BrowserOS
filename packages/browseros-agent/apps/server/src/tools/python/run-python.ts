import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
  win32,
} from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { abortable } from '@browseros/browser-mcp/tools/framework'
import { type Tool, tool } from 'ai'
import { z } from 'zod/v4'
import { logger } from '../../lib/logger'
import { readSkill } from '../../lib/skills/registry'
import type { SkillCredentialContext } from './request-credentials'

export interface PythonCdp {
  cdp(method: string, params?: Record<string, unknown>): Promise<unknown>
}

const executionResult = z.object({
  status: z.enum([
    'exited',
    'timed_out',
    'terminated',
    'invalid_options',
    'interpreter_not_found',
    'launch_failed',
    'io_error',
  ]),
  exitCode: z.number().int().optional(),
  standardOutput: z.string(),
  standardError: z.string(),
  errorMessage: z.string(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
})
const pollResult = z.object({
  running: z.boolean(),
  result: executionResult.optional(),
})

const inputSchema = z
  .object({
    skill_id: z.string().min(1).describe('已经通过 load_skill 加载的技能 id'),
    script_path: z
      .string()
      .min(1)
      .max(4096)
      .describe('相对于技能目录的 .py 脚本路径，例如 scripts/main.py'),
    arguments: z
      .array(
        z.string().refine((value) => !value.includes('\0'), '参数不能包含 NUL'),
      )
      .max(256)
      .default([])
      .describe('逐项传递的参数，不需要 Shell 引号'),
    credential_ref: z
      .string()
      .uuid()
      .optional()
      .describe('request_credentials 返回的临时凭据引用，不传账号密码'),
    input_json: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        '需要凭据的技能的业务参数；仅包含 scenario、cert_no、unit_name，不包含账号密码。由浏览器合并凭据后通过 stdin 交给脚本',
      ),
    working_directory: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe('相对于技能目录的工作目录，默认为技能目录'),
    timeout_ms: z
      .number()
      .int()
      .min(1)
      .max(600_000)
      .default(300_000)
      .describe('执行超时，单位毫秒，默认 5 分钟，最长 10 分钟'),
  })
  .strict()

async function resolveInside(root: string, path: string): Promise<string> {
  if (isAbsolute(path) || win32.isAbsolute(path) || /[:\0]/.test(path)) {
    throw new Error('脚本和工作目录必须使用技能目录内的相对路径')
  }
  const resolved = await realpath(resolve(root, path))
  const part = relative(root, resolved)
  if (part === '..' || part.startsWith(`..${sep}`) || isAbsolute(part)) {
    throw new Error('路径不能离开技能目录，包括符号链接和目录联接')
  }
  return resolved
}

function validateCredentialInput(
  input: z.infer<typeof inputSchema>,
  options: SkillCredentialContext,
): void {
  if (input.skill_id === 'trigger-finance-audit' && !input.credential_ref)
    throw new Error(
      '财务取数技能必须先调用 request_credentials，通过扩展表单获取 credential_ref；不要在聊天或 arguments 中传账号密码。',
    )
  if (
    input.credential_ref &&
    (input.skill_id !== 'trigger-finance-audit' ||
      input.script_path !== 'scripts/trigger.py' ||
      input.arguments.length ||
      !input.input_json ||
      !options.conversationId ||
      !options.credentialContextRef?.current)
  )
    throw new Error(
      '临时凭据必须绑定当前对话的财务技能入口，使用 input_json 业务参数且不传 arguments',
    )
  if (
    input.input_json &&
    Object.keys(input.input_json).some(
      (key) => !['scenario', 'cert_no', 'unit_name'].includes(key),
    )
  )
    throw new Error('input_json 不允许账号、密码或未支持的字段')
  if (input.input_json && !input.credential_ref)
    throw new Error('input_json 必须配合 credential_ref 使用')
}

export function createRunPythonTool(
  options: SkillCredentialContext & {
    cdp: PythonCdp
    enabledSkillIds: ReadonlySet<string>
    loadedSkillIds: ReadonlySet<string>
  },
): Tool {
  return tool({
    description:
      '使用 GensideAI 内置 Python 3.12.6 执行已加载技能中的 Python 脚本，可使用内置第三方包。先调用 load_skill；脚本和工作目录使用相对于该技能目录的路径。脚本业务文件的读写仅限该技能目录，由 Windows 进程权限约束。返回标准输出、标准错误、退出码、超时状态和截断标记；任务取消时终止进程。不调用宿主机 Python、pip 或 Shell。',
    inputSchema,
    execute: async (input, { abortSignal }) => {
      abortSignal?.throwIfAborted()
      if (
        !options.enabledSkillIds.has(input.skill_id) ||
        !options.loadedSkillIds.has(input.skill_id)
      ) {
        throw new Error('请先调用 load_skill 加载本次会话可用的技能')
      }
      const skill = await readSkill(input.skill_id)
      if (!skill.enabled) throw new Error('技能已停用')
      validateCredentialInput(input, options)
      const root = await realpath(dirname(skill.path))
      const scriptPath = await resolveInside(root, input.script_path)
      if (
        extname(scriptPath).toLowerCase() !== '.py' ||
        !(await stat(scriptPath)).isFile()
      ) {
        throw new Error('script_path 必须指向技能目录内的 .py 文件')
      }
      const workingDirectory = input.working_directory
        ? await resolveInside(root, input.working_directory)
        : root
      if (!(await stat(workingDirectory)).isDirectory()) {
        throw new Error('working_directory 必须指向已有目录')
      }
      const signal = AbortSignal.any([
        ...(abortSignal ? [abortSignal] : []),
        AbortSignal.timeout(input.timeout_ms + 15_000),
      ])
      signal.throwIfAborted()
      const executionId = randomUUID()
      let consumed = false
      try {
        await abortable(
          options.cdp.cdp('Python.start', {
            executionId,
            scriptPath,
            skillDirectory: root,
            arguments: input.arguments,
            workingDirectory,
            timeoutMs: input.timeout_ms,
            maxOutputBytes: 65_536,
            ...(input.credential_ref && {
              credentialContextId: options.credentialContextRef?.current,
              conversationId: options.conversationId,
              credentialRef: input.credential_ref,
              inputJson: JSON.stringify(input.input_json),
            }),
          }),
          signal,
        )
        for (;;) {
          signal.throwIfAborted()
          const poll = pollResult.parse(
            await abortable(
              options.cdp.cdp('Python.getResult', { executionId }),
              signal,
            ),
          )
          if (!poll.running) {
            if (!poll.result) throw new Error('浏览器没有返回 Python 执行结果')
            consumed = true
            return {
              isError:
                poll.result.status !== 'exited' || poll.result.exitCode !== 0,
              ...poll.result,
            }
          }
          await delay(100, undefined, { signal })
        }
      } finally {
        if (!consumed) {
          // Send immediately, including when cancellation races the start reply.
          // Observe errors without delaying task cancellation on a dead socket.
          void options.cdp
            .cdp('Python.terminate', { executionId })
            .catch((error) => {
              logger.warn('Unable to terminate Python execution', {
                executionId,
                error: String(error),
              })
            })
        }
      }
    },
  })
}
