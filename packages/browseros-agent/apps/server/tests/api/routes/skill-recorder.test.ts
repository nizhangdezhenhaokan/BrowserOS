/** 验证启动入口的可信来源、窗口握手、并发去重和失败重试，不启动真实桌面进程。 */
import { describe, expect, it } from 'bun:test'
import type { ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BROWSER_TOOLS } from '@browseros/browser-mcp/registry'
import { recordingAnalysisIpcCommandSchema } from '@browseros/shared/schemas/recorded-replay'
import { createSkillRecorderRoutes } from '../../../src/api/routes/skill-recorder'
import { SkillRecorderLauncher } from '../../../src/api/services/skill-recorder-launcher'
import {
  configureSkillsDirectory,
  scanSkills,
} from '../../../src/lib/skills/registry'

const bindings = {
  server: { requestIP: () => ({ address: '127.0.0.1' }) },
} as never
const trustedHeaders = {
  Host: 'localhost',
  Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
}

/** 用可控的私有消息代替真实窗口，保持进程创建和窗口就绪是两个独立阶段。 */
class FakeChild extends EventEmitter {
  pid = 12345
  exitCode: number | null = null
  killed = false
  connected = true
  sent: unknown[] = []
  send(value: unknown, callback: (error: Error | null) => void) {
    this.sent.push(value)
    this.emit('sent', value)
    callback(null)
  }
  kill() {
    this.killed = true
    return true
  }
}

/** 创建固定结构的测试子模块，路径包含空格以验证无 Shell 拼接的启动方式。 */
async function withProject(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'skill recorder launcher-'))
  if (!root.startsWith(`${path.resolve(tmpdir())}${path.sep}`))
    throw new Error('测试目录超出临时目录范围。')
  try {
    for (const folder of ['scripts', 'dist', 'dist-electron'])
      await mkdir(path.join(root, folder))
    for (const file of [
      'package.json',
      'scripts/run-reviewed-electron.mjs',
      'dist/index.html',
      'dist-electron/main.js',
    ]) {
      await writeFile(path.join(root, file), '')
    }
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('技能录制入口', () => {
  it('从当前浏览器工具注册表发送生成能力，拒绝请求方提供自定义清单', async () => {
    await withProject(async (root) => {
      const child = new FakeChild()
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        spawnProcess: (() => {
          queueMicrotask(() =>
            child.emit('message', {
              type: 'skill-recorder:ready',
              canAnalyzeRecording: true,
              canUseBrowserSkillCapabilities: true,
            }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      child.on('sent', ({ id }) => {
        queueMicrotask(() =>
          child.emit('message', {
            type: 'skill-recorder:analysis-response',
            id,
            result: { ok: true },
          }),
        )
      })
      const app = createSkillRecorderRoutes({ launcher })
      const post = (body: unknown) =>
        app.request(
          '/analysis',
          {
            method: 'POST',
            headers: { ...trustedHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
          bindings,
        )
      const request = { action: 'start', sessionId: 'example-session' }
      expect((await post({ ...request, browserCapabilities: {} })).status).toBe(
        400,
      )
      expect(child.sent).toHaveLength(0)
      expect((await post(request)).status).toBe(200)
      const sent = child.sent[0] as { type: string; command: unknown }
      expect(sent.type).toBe('skill-recorder:analysis-request')
      const { browserCapabilities } = recordingAnalysisIpcCommandSchema.parse(
        sent.command,
      )
      expect(
        browserCapabilities?.tools.map(({ name, description }) => ({
          name,
          description,
        })),
      ).toEqual(
        BROWSER_TOOLS.map(({ name, description }) => ({ name, description })),
      )
      expect(
        browserCapabilities?.tools.find(({ name }) => name === 'navigate')
          ?.inputSchema,
      ).toMatchObject({
        required: ['page'],
        properties: { action: { enum: ['url', 'back', 'forward', 'reload'] } },
      })
    })
  })

  it('从打包资源启动，并把日志写到资源目录之外', async () => {
    await withProject(async (root) => {
      const resources = path.join(root, 'resources')
      const recorder = path.join(resources, 'skill-recorder')
      for (const file of [
        'package.json',
        'scripts/run-reviewed-electron.mjs',
        'dist/index.html',
        'dist-electron/main.js',
      ]) {
        await mkdir(path.dirname(path.join(recorder, file)), {
          recursive: true,
        })
        await writeFile(path.join(recorder, file), '')
      }
      const logDirectory = path.join(root, 'execution', 'logs')
      const launcher = new SkillRecorderLauncher({
        resourcesDir: resources,
        logDirectory,
        prepareRuntime: async (directory) => {
          expect(directory).toBe(recorder)
          return { executable: 'reviewed-electron', env: {} }
        },
        spawnProcess: ((_executable, args, options) => {
          expect(args).toEqual([recorder])
          expect(options?.env?.SKILL_RECORDER_LOG_DIR).toBe(logDirectory)
          const child = new FakeChild()
          queueMicrotask(() =>
            child.emit('message', { type: 'skill-recorder:ready' }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      expect((await launcher.launch()).status).toBe('launched')
    })
  })

  it('私有保存通道保持请求标识，重试复用文件且浏览器技能列表可读', async () => {
    await withProject(async (root) => {
      configureSkillsDirectory(root)
      try {
        const child = new FakeChild()
        const launcher = new SkillRecorderLauncher({
          projectDirectory: root,
          prepareRuntime: async () => ({
            executable: 'reviewed-electron',
            env: {},
          }),
          spawnProcess: (() => {
            queueMicrotask(() =>
              child.emit('message', { type: 'skill-recorder:ready' }),
            )
            return child as unknown as ChildProcess
          }) as typeof spawn,
        })
        await launcher.launch()
        const request = {
          type: 'skill-recorder:save-request',
          saveId: randomUUID(),
          name: 'recorded-task',
          markdown:
            '---\nname: recorded-task\ndescription: Recorded task.\n---\n\nReviewed steps.\n',
        }
        const first = once(child, 'sent')
        child.emit('message', { ...request, id: 'request-one' })
        const saved = (await first)[0]
        expect(saved.id).toBe('request-one')
        expect(saved.ok).toBe(true)
        expect(saved.path).toBe(
          path.join(root, '.skills', 'recorded-task', 'SKILL.md'),
        )
        const retry = once(child, 'sent')
        child.emit('message', { ...request, id: 'request-two' })
        expect((await retry)[0].path).toBe(saved.path)
        expect((await scanSkills()).skills.length).toBe(1)
        const invalid = once(child, 'sent')
        child.emit('message', {
          ...request,
          id: 'request-three',
          name: '../escape',
        })
        expect((await invalid)[0].ok).toBe(false)
      } finally {
        configureSkillsDirectory(process.cwd())
      }
    })
  })

  it('通过私有通道读取浏览器最新模型，失败时不回传底层异常中的密钥', async () => {
    await withProject(async (root) => {
      const child = new FakeChild()
      let fail = false
      let model = 'model-one'
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        loadModelConfig: async () => {
          if (fail) throw new Error('synthetic-secret-must-not-leak')
          return {
            providerId: 'browser-provider',
            providerName: '浏览器模型',
            config: {
              schemaVersion: 1,
              protocol: 'openai-chat-completions',
              baseUrl: 'http://127.0.0.1:9999/v1',
              apiKey: 'synthetic-private-key',
              model,
              requestTimeoutMs: 120000,
              turnTimeoutMs: 600000,
              maxToolRounds: 20,
            },
          }
        },
        spawnProcess: (() => {
          queueMicrotask(() =>
            child.emit('message', { type: 'skill-recorder:ready' }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      await launcher.launch()
      const first = once(child, 'sent')
      child.emit('message', {
        type: 'skill-recorder:config-request',
        id: 'one',
      })
      expect((await first)[0].config.model).toBe('model-one')
      model = 'model-two'
      const changed = once(child, 'sent')
      child.emit('message', {
        type: 'skill-recorder:config-request',
        id: 'two',
      })
      expect((await changed)[0].config.model).toBe('model-two')
      fail = true
      const failed = once(child, 'sent')
      child.emit('message', {
        type: 'skill-recorder:config-request',
        id: 'three',
      })
      const response = (await failed)[0]
      expect(response.ok).toBe(false)
      expect(JSON.stringify(response)).not.toContain(
        'synthetic-secret-must-not-leak',
      )
    })
  })

  it('拒绝网页和非本机请求，只有可信本地应用能触发启动', async () => {
    let launches = 0
    const app = createSkillRecorderRoutes({
      launch: async () => {
        launches++
        return { status: 'launched', pid: 12345 }
      },
    })
    expect(
      (await app.request('/launch', { method: 'POST' }, bindings)).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          '/launch',
          {
            method: 'POST',
            headers: { ...trustedHeaders, Origin: 'https://example.com' },
          },
          bindings,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          '/launch',
          { method: 'POST', headers: trustedHeaders },
          {
            server: { requestIP: () => ({ address: '192.168.1.2' }) },
          } as never,
        )
      ).status,
    ).toBe(403)
    expect(launches).toBe(0)
    const allowed = await app.request(
      '/launch',
      { method: 'POST', headers: trustedHeaders },
      bindings,
    )
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ status: 'launched', pid: 12345 })
  })

  it('并发请求只创建一个进程，必须收到窗口握手，后续请求显示已有窗口', async () => {
    await withProject(async (root) => {
      const child = new FakeChild()
      let spawns = 0
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        spawnProcess: ((
          executable: string,
          args: string[],
          options: {
            windowsHide: boolean
            shell?: boolean
          },
        ) => {
          spawns++
          expect(executable).toBe('reviewed-electron')
          expect(args).toEqual([root])
          expect(options.windowsHide).toBe(true)
          expect(options.shell).toBeUndefined()
          queueMicrotask(() =>
            child.emit('message', {
              type: 'skill-recorder:ready',
            }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      const first = launcher.launch()
      expect(launcher.launch()).toBe(first)
      expect(await first).toEqual({ status: 'launched', pid: child.pid })
      expect(await launcher.launch()).toEqual({
        status: 'running',
        pid: child.pid,
      })
      expect(spawns).toBe(1)
      expect(child.sent).toEqual([{ type: 'skill-recorder:show' }])
    })
  })

  it('浏览器侧边栏以隐藏模式复用记录器，通过请求标识接收私有通道响应', async () => {
    await withProject(async (root) => {
      const child = new FakeChild()
      const panelId = randomUUID()
      let spawns = 0
      child.on('sent', (value) => {
        expect(value.type).toBe('skill-recorder:panel-request')
        expect(value.command.panelId).toBe(panelId)
        queueMicrotask(() => {
          child.emit('message', {
            type: 'skill-recorder:panel-response',
            id: randomUUID(),
            result: { ok: false },
          })
          child.emit('message', {
            type: 'skill-recorder:panel-response',
            id: value.id,
            result: { ok: true, action: value.command.action },
          })
        })
      })
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        spawnProcess: ((_executable, _args, options) => {
          spawns++
          expect(options?.env?.SKILL_RECORDER_PANEL).toBe('1')
          queueMicrotask(() =>
            child.emit('message', {
              type: 'skill-recorder:ready',
              canPausePanel: true,
            }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })

      await expect(
        launcher.commandPanel({ action: 'close', panelId }),
      ).resolves.toEqual({ ok: true })
      expect(spawns).toBe(0)
      const actions = ['connect', 'status', 'pause', 'resume', 'close'] as const
      for (const action of actions) {
        await expect(
          launcher.commandPanel({ action, panelId }),
        ).resolves.toEqual({ ok: true, action })
      }
      expect(spawns).toBe(1)
      expect(child.sent).toHaveLength(actions.length)

      child.removeAllListeners('sent')
      child.emit('message', {
        type: 'skill-recorder:replay-session',
        session: 'window-recording',
        windowId: 12,
      })
      const event = {
        action: 'click' as const,
        tab: 7,
        url: 'https://example.test/',
        selector: '#recorded',
      }
      expect(launcher.activeReplaySessionFor(12)).toBe('window-recording')
      expect(launcher.activeReplaySessionFor(13)).toBeNull()
      expect(launcher.activeReplaySessionFor()).toBeNull()
      expect(
        await launcher.recordReplayAction('window-recording', event, 13),
      ).toBe(false)
      expect(await launcher.recordReplayAction('window-recording', event)).toBe(
        false,
      )
      expect(child.sent).toHaveLength(actions.length)
      expect(
        await launcher.recordReplayAction('window-recording', event, 12),
      ).toBe(true)
      expect(child.sent).toHaveLength(actions.length + 1)

      child.emit('message', {
        type: 'skill-recorder:replay-session',
        session: 'embedded-recording',
        windowId: 12,
        embeddedId: panelId,
      })
      const app = createSkillRecorderRoutes({ launcher })
      const replay = '/replay?windowId=12'
      const outside = await app.request(
        replay,
        { headers: trustedHeaders },
        bindings,
      )
      expect(await outside.json()).toEqual({ session: null })
      const inside = await app.request(
        `${replay}&embeddedId=${panelId}`,
        { headers: trustedHeaders },
        bindings,
      )
      expect(await inside.json()).toEqual({ session: 'embedded-recording' })
      const submit = (embeddedId: string) =>
        app.request(
          '/replay',
          {
            method: 'POST',
            headers: trustedHeaders,
            body: JSON.stringify({
              session: 'embedded-recording',
              windowId: 12,
              embeddedId,
              event,
            }),
          },
          bindings,
        )
      expect((await submit(randomUUID())).status).toBe(409)
      expect((await submit(panelId)).status).toBe(200)
    })
  })

  it('旧版录制器立即提示升级，停止指令仍可发送', async () => {
    await withProject(async (root) => {
      const child = new FakeChild()
      const panelId = randomUUID()
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        spawnProcess: (() => {
          queueMicrotask(() =>
            child.emit('message', { type: 'skill-recorder:ready' }),
          )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      child.on('sent', (value) =>
        queueMicrotask(() =>
          child.emit('message', {
            type: 'skill-recorder:panel-response',
            id: value.id,
            result: { ok: true },
          }),
        ),
      )
      await launcher.commandPanel({ action: 'connect', panelId })
      expect(
        await launcher.commandPanel({
          action: 'start',
          panelId,
          window: { id: 12, title: 'Test', embeddedId: panelId },
        }),
      ).toEqual({ ok: false, error: expect.stringContaining('内嵌录制') })
      for (const action of ['pause', 'resume'] as const) {
        expect(await launcher.commandPanel({ action, panelId })).toEqual({
          ok: false,
          error: expect.stringContaining('更新录制器'),
        })
      }
      expect(child.sent).toHaveLength(1)
      await expect(
        launcher.commandPanel({ action: 'stop', panelId }),
      ).resolves.toEqual({
        ok: true,
      })
      expect(child.sent).toHaveLength(2)
    })
  })

  it('运行时校验失败不创建进程，窗口启动超时后释放任务以便重试', async () => {
    await withProject(async (root) => {
      let spawns = 0
      const blocked = new SkillRecorderLauncher({
        projectDirectory: root,
        prepareRuntime: async () => {
          throw new Error('运行时校验失败')
        },
        spawnProcess: (() => {
          spawns++
          return new FakeChild()
        }) as unknown as typeof spawn,
      })
      await expect(blocked.launch()).rejects.toThrow('运行时校验失败')
      expect(spawns).toBe(0)
      const children: FakeChild[] = []
      const launcher = new SkillRecorderLauncher({
        projectDirectory: root,
        startupTimeoutMs: 5,
        prepareRuntime: async () => ({
          executable: 'reviewed-electron',
          env: {},
        }),
        spawnProcess: (() => {
          const child = new FakeChild()
          children.push(child)
          if (children.length === 2)
            queueMicrotask(() =>
              child.emit('message', {
                type: 'skill-recorder:ready',
              }),
            )
          return child as unknown as ChildProcess
        }) as typeof spawn,
      })
      await expect(launcher.launch()).rejects.toThrow('超时')
      expect(children[0].killed).toBe(true)
      expect((await launcher.launch()).status).toBe('launched')
    })
  })
})
