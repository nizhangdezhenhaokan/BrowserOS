/** 录制回放使用随客户端发布的固定入口，普通技能的 Python 沙箱保持独立。 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { replayPlanSchema } from '@browseros/shared/schemas/recorded-replay'
import { type Tool, tool } from 'ai'
import { z } from 'zod'
import replaySource from '../../../../../packages/skill-recorder/electron/recorder/replay.py' with {
  type: 'text',
}
import { logger } from '../logger'
import { readSkill } from './registry'

export { replaySource }

const running = new Set<string>()

/** 检查固定入口和结构化计划均来自该技能，避免以浏览器权限运行自定义脚本。 */
async function readReplayFiles(root: string) {
  const scripts = join(root, 'scripts')
  const dir = await lstat(scripts)
  if (!dir.isDirectory() || dir.isSymbolicLink())
    throw new Error('无效的回放脚本目录。')
  const script = join(scripts, 'replay.py')
  const plan = join(scripts, 'replay.json')
  for (const file of [script, plan]) {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024)
      throw new Error('回放文件无效或过大。')
  }
  if (
    (await readFile(script, 'utf8')).replaceAll('\r\n', '\n') !==
    replaySource.replaceAll('\r\n', '\n')
  ) {
    throw new Error('技能的回放入口与客户端版本不一致，请重新生成技能。')
  }
  const inputs = await lstat(join(root, 'inputs.json')).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (
    inputs &&
    (!inputs.isFile() || inputs.isSymbolicLink() || inputs.size > 64 * 1024)
  )
    throw new Error('inputs.json 必须是技能目录中的普通文件，且不超过 64 KB。')
  const runs = await lstat(join(root, 'runs')).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (runs && (!runs.isDirectory() || runs.isSymbolicLink()))
    throw new Error('回放输出目录无效。')
  return replayPlanSchema.parse(JSON.parse(await readFile(plan, 'utf8')))
}

async function runtimePath(
  root: string,
  resourcesDir?: string | null,
): Promise<string> {
  const appData = process.env.LOCALAPPDATA
  const installations = [dirname(dirname(root))]
  if (resourcesDir) installations.push(resourcesDir, dirname(resourcesDir))
  if (appData) installations.push(join(appData, 'BrowserOS', 'Application'))
  for (const installation of installations) {
    const python = join(installation, 'python_runtime', 'python.exe')
    if (await Bun.file(python).exists()) return python
  }
  throw new Error(
    '未找到 GensideAI 内置 Python，请安装带浏览器回放组件的客户端。',
  )
}

export async function runRecordedReplay(
  directory: string,
  options: { abortSignal?: AbortSignal; resourcesDir?: string | null } = {},
): Promise<{ files: string[] }> {
  const root = await realpath(directory)
  if (running.has(root)) throw new Error('该录制正在回放。')
  running.add(root)
  try {
    const [plan, python] = await Promise.all([
      readReplayFiles(root),
      runtimePath(root, options.resourcesDir),
    ])
    const signal = AbortSignal.any([
      AbortSignal.timeout(300_000),
      ...(options.abortSignal ? [options.abortSignal] : []),
    ])
    signal.throwIfAborted()
    // 执行固定入口，通过标准输入传递已校验的计划。
    const process = Bun.spawn(
      [python, '-I', '-B', '-u', '-X', 'utf8', '-c', replaySource],
      {
        cwd: root,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        signal,
        windowsHide: true,
      },
    )
    process.stdin.write(JSON.stringify({ root, replay: plan }))
    process.stdin.end()
    const [exitCode, stdout, stderr] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ])
    signal.throwIfAborted()
    const result = z
      .object({
        files: z.array(z.string()).optional(),
        error: z.string().optional(),
        log: z.string().optional(),
      })
      .parse(JSON.parse(stdout.trim().split(/\r?\n/).at(-1) || '{}'))
    if (exitCode !== 0 || !result.files?.length) {
      logger.warn('浏览器回放进程未完成', {
        function: 'runRecordedReplay',
        exitCode,
        log: result.log,
        error: result.error,
        stderr: stderr.slice(0, 3000),
      })
      throw new Error(result.error ?? '回放没有生成 JSON 文件。')
    }
    return { files: result.files }
  } catch (error) {
    logger.error('执行录制回放失败', {
      function: 'runRecordedReplay',
      exceptionType: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
    throw error
  } finally {
    running.delete(root)
  }
}

export function createRecordedReplayTool(
  loadedSkillIds: ReadonlySet<string>,
): Tool {
  return tool({
    description:
      '执行已加载的录制技能中的浏览器回放，并返回当次生成的列表或财务详情 JSON 文件。需要输入值时，从技能本地的 inputs.json 读取。',
    inputSchema: z.object({ skill_id: z.string().min(1) }).strict(),
    execute: async ({ skill_id: id }, { abortSignal }) => {
      if (!loadedSkillIds.has(id))
        throw new Error('请先使用 load_skill 加载回放技能。')
      const skill = await readSkill(id)
      if (!skill.enabled) throw new Error('该技能已停用。')
      return runRecordedReplay(dirname(skill.path), { abortSignal })
    },
  })
}
