import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createAgentUIStream,
  stepCountIs,
  type ToolExecutionOptions,
  ToolLoopAgent,
  type ToolSet,
} from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { A2AClientService } from '../../src/a2a'
import { ExpertDelegation } from '../../src/a2a/experts/delegation'
import { ExpertRegistry } from '../../src/a2a/experts/registry'
import { DbExpertStore } from '../../src/a2a/experts/store'
import { expertSourcesTransform } from '../../src/agent/expert-sources'
import { buildExpertToolSet } from '../../src/agent/expert-tools'
import { createA2AExpertRoutes } from '../../src/api/routes/a2a-experts'
import { type DbHandle, openBrowserOsDatabase } from '../../src/lib/db/client'
import { startA2AExpert } from '../__helpers__/a2a-expert'

const handles: DbHandle[] = []
const servers: ReturnType<typeof startA2AExpert>['server'][] = []
const directories: string[] = []
const sourceBaseUrl = 'http://25.75.5.105:30000/dwp-admin-file/download'
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
  for (const handle of handles.splice(0)) handle.sqlite.close(true)
  for (const directory of directories.splice(0)) {
    for (const name of [
      'registry.sqlite',
      'registry.sqlite-wal',
      'registry.sqlite-shm',
    ]) {
      const file = join(directory, name)
      if (existsSync(file)) unlinkSync(file)
    }
    rmdirSync(directory)
  }
})
function database(migrationsDir?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'a2a-registry-'))
  directories.push(directory)
  const handle = openBrowserOsDatabase({
    dbPath: join(directory, 'registry.sqlite'),
    migrationsDir,
  })
  handles.push(handle)
  return handle
}
function fixture() {
  const handle = database()
  const store = new DbExpertStore(handle.db)
  const client = new A2AClientService({
    network: { allowedPrivateHosts: ['127.0.0.1'] },
  })
  const registry = new ExpertRegistry(store, client)
  const routes = createA2AExpertRoutes(registry)
  const request = (path: string, body?: unknown, method = 'POST') =>
    routes.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  return { handle, store, registry, request }
}
function expert(options: Parameters<typeof startA2AExpert>[0] = {}) {
  const result = startA2AExpert(options)
  servers.push(result.server)
  return result
}
async function invoke(tools: ToolSet, name: string, input: unknown) {
  const execute = tools[name].execute as (
    input: unknown,
    options: ToolExecutionOptions,
  ) => Promise<unknown>
  return execute(input, { toolCallId: crypto.randomUUID(), messages: [] })
}

describe('dynamic A2A expert registry', () => {
  it.each([false, true])(
    'streams the main answer with compact expert context and programmatic links (legacy=%s)',
    async (legacy) => {
      const { registry } = fixture()
      const directUrl = `${sourceBaseUrl}?fileKey=docs/%E5%88%B6%E5%BA%A6.pdf`
      const remote = expert({
        legacy,
        taskStates: [
          'TASK_STATE_SUBMITTED',
          'TASK_STATE_WORKING',
          'TASK_STATE_COMPLETED',
        ],
        artifacts: [
          {
            artifactId: 'answer',
            name: 'answer',
            parts: [
              {
                ...(legacy ? { kind: 'text' } : {}),
                text: '知识图谱的性能描述宜包括准确率、覆盖率、响应时间。',
              },
            ],
          },
          {
            artifactId: 'sources',
            name: 'retrieved_slices',
            parts: [
              {
                ...(legacy ? { kind: 'data' } : {}),
                data: {
                  slices: [
                    { file_name: '无链接.pdf' },
                    {
                      file_name: '制度.pdf',
                      download_url_suffix:
                        '?fileKey=docs/%E5%88%B6%E5%BA%A6.pdf',
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      const registered = await registry.register({
        baseUrl: remote.baseUrl,
        legacyCompat: legacy,
      })
      let requests = 0
      const model = new MockLanguageModelV3({
        doStream: async ({ prompt }) => {
          const first = ++requests === 1
          if (!first) {
            expect(JSON.stringify(prompt)).toContain(
              '知识图谱的性能描述宜包括准确率、覆盖率、响应时间。',
            )
            expect(JSON.stringify(prompt)).toContain('sourceReferences')
            expect(JSON.stringify(prompt)).not.toContain(directUrl)
            expect(JSON.stringify(prompt)).not.toContain('retrieved_slices')
          }
          return {
            stream: new ReadableStream({
              start(controller) {
                if (first)
                  controller.enqueue({
                    type: 'tool-call',
                    toolCallId: 'direct-call',
                    toolName: 'call_expert_agent',
                    input: JSON.stringify({
                      agentId: registered.id,
                      message: '知识图谱类模型的性能描述包括什么？',
                    }),
                  })
                else {
                  controller.enqueue({ type: 'text-start', id: 'main-answer' })
                  controller.enqueue({
                    type: 'text-delta',
                    id: 'main-answer',
                    delta: '主模型流式回答：准确率、覆盖率、响应时间。',
                  })
                  controller.enqueue({ type: 'text-end', id: 'main-answer' })
                }
                controller.enqueue({
                  type: 'finish',
                  finishReason: {
                    unified: first ? 'tool-calls' : 'stop',
                    raw: first ? 'tool_calls' : 'stop',
                  },
                  usage: {
                    inputTokens: {
                      total: 1,
                      noCache: 1,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 1, text: 1, reasoning: undefined },
                  },
                })
                controller.close()
              },
            }),
          }
        },
      })
      const agent = new ToolLoopAgent({
        model,
        tools: buildExpertToolSet({
          registry,
          conversationId: 'direct-answer',
          taskWait: { timeoutMs: 1000, pollIntervalMs: 2 },
        }),
        stopWhen: stepCountIs(3),
      })
      const stream = await createAgentUIStream({
        agent,
        uiMessages: [
          {
            id: 'question',
            role: 'user',
            parts: [
              { type: 'text', text: '知识图谱类模型的性能描述包括什么？' },
            ],
          },
        ],
        experimental_transform: expertSourcesTransform(),
      })
      let text = ''
      for await (const chunk of stream) {
        expect(chunk.type).not.toBe('error')
        if (chunk.type === 'text-delta') text += chunk.delta
      }
      expect(requests).toBe(2)
      expect(text).toBe(
        `主模型流式回答：准确率、覆盖率、响应时间。\n\n**依据来源：**\n\n- 无链接.pdf\n- 制度.pdf [查看源文件](<${directUrl}>)`,
      )
      expect(
        remote.requests.filter((request) =>
          ['SendMessage', 'message/send'].includes(request.body.method ?? ''),
        ),
      ).toHaveLength(1)
      expect(
        remote.requests.filter((request) =>
          ['GetTask', 'tasks/get'].includes(request.body.method ?? ''),
        ),
      ).toHaveLength(2)
      expect(
        remote.requests.every(
          (request) => !JSON.stringify(request.body).includes('responseMode'),
        ),
      ).toBe(true)
    },
  )

  it.each([false, true])(
    'waits for expert completion within one model tool call (legacy=%s)',
    async (legacy) => {
      const { registry } = fixture()
      const remote = expert({
        legacy,
        taskStates: [
          'TASK_STATE_SUBMITTED',
          'TASK_STATE_WORKING',
          'TASK_STATE_COMPLETED',
        ],
        artifacts: [
          {
            artifactId: 'answer',
            name: 'answer',
            parts: [
              {
                ...(legacy ? { kind: 'text' } : {}),
                text: '火车票报销的专家答案',
              },
            ],
          },
          {
            artifactId: 'sources',
            name: 'retrieved_slices',
            parts: [
              {
                ...(legacy ? { kind: 'data' } : {}),
                data: {
                  slices: [
                    { row_id: 'no-url', file_name: '第一份无链接.pdf' },
                    {
                      file_name: '制度.xlsx',
                      download_url_suffix: '?fileKey=docs/a.xlsx',
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      const registered = await registry.register({
        baseUrl: remote.baseUrl,
        legacyCompat: legacy,
      })
      const tools = buildExpertToolSet({
        registry,
        conversationId: 'wait-for-answer',
        taskWait: { timeoutMs: 1000, pollIntervalMs: 2 },
      })
      let turns = 0
      const model = new MockLanguageModelV3({
        doGenerate: async ({ prompt }) => {
          const usage = {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, reasoning: undefined },
          }
          if (turns++ === 0)
            return {
              content: [
                {
                  type: 'tool-call',
                  toolCallId: 'delegate-1',
                  toolName: 'call_expert_agent',
                  input: JSON.stringify({
                    agentId: registered.id,
                    message: '火车票报销',
                  }),
                },
              ],
              finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
              usage,
            }
          expect(JSON.stringify(prompt)).toContain('TASK_STATE_COMPLETED')
          expect(JSON.stringify(prompt)).toContain('火车票报销的专家答案')
          expect(JSON.stringify(prompt)).not.toContain(
            `${sourceBaseUrl}?fileKey=docs/a.xlsx`,
          )
          expect(JSON.stringify(prompt)).not.toContain('retrieved_slices')
          expect(JSON.stringify(prompt)).toContain('sourceReferences')
          expect(JSON.stringify(prompt)).toContain('第一份无链接.pdf')
          return {
            content: [{ type: 'text', text: '已收到专家答案' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage,
          }
        },
      })
      const agent = new ToolLoopAgent({
        model,
        tools,
        stopWhen: stepCountIs(3),
      })
      const response = await agent.generate({ prompt: '火车票报销' })
      expect(response.steps).toHaveLength(2)
      expect(
        remote.requests.filter((request) =>
          ['SendMessage', 'message/send'].includes(request.body.method ?? ''),
        ),
      ).toHaveLength(1)
      expect(
        remote.requests.filter((request) =>
          ['GetTask', 'tasks/get'].includes(request.body.method ?? ''),
        ),
      ).toHaveLength(2)
    },
  )

  it('waits inside get_expert_task when following an existing remote task', async () => {
    const { registry } = fixture()
    const remote = expert({
      taskStates: [
        'TASK_STATE_SUBMITTED',
        'TASK_STATE_WORKING',
        'TASK_STATE_COMPLETED',
      ],
    })
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    await new ExpertDelegation(registry, 'existing-task').send(
      agent.id,
      '查询制度',
    )
    const tools = buildExpertToolSet({
      registry,
      conversationId: 'existing-task',
      taskWait: { timeoutMs: 1000, pollIntervalMs: 2 },
    })
    expect(
      await invoke(tools, 'get_expert_task', {
        agentId: agent.id,
        taskId: 'task-1',
      }),
    ).toMatchObject({
      task: { id: 'task-1', status: { state: 'TASK_STATE_COMPLETED' } },
    })
    expect(
      remote.requests.filter(
        (request) => request.body.method === 'SendMessage',
      ),
    ).toHaveLength(1)
  })

  it.each([false, true])(
    'returns source links through send, poll and cancel (legacy=%s)',
    async (legacy) => {
      const { registry, store } = fixture()
      const remote = expert({
        legacy,
        artifacts: [
          {
            artifactId: 'sources-1',
            name: 'retrieved_slices',
            parts: [
              {
                ...(legacy ? { kind: 'data' } : {}),
                data: {
                  slices: [
                    {
                      file_name: '差旅费.xlsx',
                      download_url_suffix: '?fileKey=docs/差旅费.xlsx',
                    },
                    {
                      file_name: '报销.pdf',
                      download_url_suffix: '?fileKey=docs/a%20b.pdf',
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      const agent = await registry.register({
        baseUrl: remote.baseUrl,
        legacyCompat: legacy,
      })
      const tools = buildExpertToolSet({
        registry,
        conversationId: 'sources',
        taskWait: { timeoutMs: 0 },
      })
      for (const [name, input] of [
        ['call_expert_agent', { agentId: agent.id, message: '查询差旅制度' }],
        ['get_expert_task', { agentId: agent.id, taskId: 'task-1' }],
        ['cancel_expert_task', { agentId: agent.id, taskId: 'task-1' }],
      ] as const) {
        const output = await invoke(tools, name, input)
        const result = JSON.stringify(output)
        if (name !== 'cancel_expert_task') {
          expect(output).toMatchObject({
            sourceReferences: [
              {
                file_name: '差旅费.xlsx',
              },
              {
                file_name: '报销.pdf',
              },
            ],
          })
        }
        expect(result).toContain(
          `${sourceBaseUrl}?fileKey=docs/%E5%B7%AE%E6%97%85%E8%B4%B9.xlsx`,
        )
        expect(result).toContain(`${sourceBaseUrl}?fileKey=docs/a%20b.pdf`)
        expect(result).not.toContain('%2520')
      }
      const saved = await store.task(agent.id, 'sources', 'task-1')
      expect(saved?.task.artifacts).toEqual([])
      // Supplied links are preserved locally; only A2A calls go over the wire.
      expect(
        remote.requests.every((request) => !request.path.includes('download')),
      ).toBe(true)
    },
  )

  it('keeps registration order through disconnect, reconnect, health checks and edits', async () => {
    const { registry, store, request, handle } = fixture()
    const first = await registry.register({ baseUrl: expert().baseUrl })
    const second = await registry.register({ baseUrl: expert().baseUrl })
    for (const [index, agent] of [first, second].entries()) {
      const record = await registry.get(agent.id)
      await store.save(
        { ...record, createdAt: index + 1, updatedAt: index + 1 },
        record.revision,
      )
    }
    const expected = [first.id, second.id]
    const assertOrder = async () => {
      const response = await request('/', undefined, 'GET')
      expect(response.status).toBe(200)
      const { agents } = await response.json()
      expect(agents.map((agent: { id: string }) => agent.id)).toEqual(expected)
    }
    await assertOrder()
    for (const agent of [first, second]) {
      expect(
        (await request(`/${agent.id}`, { enabled: false }, 'PUT')).status,
      ).toBe(200)
      expect((await registry.get(agent.id)).enabled).toBe(false)
      await assertOrder()
      expect((await request(`/${agent.id}/refresh`)).status).toBe(200)
      await assertOrder()
      expect(
        (await request(`/${agent.id}`, { enabled: true }, 'PUT')).status,
      ).toBe(200)
      expect((await registry.get(agent.id)).enabled).toBe(true)
      await assertOrder()
      expect(
        (await request(`/${agent.id}`, { name: '重命名专家' }, 'PUT')).status,
      ).toBe(200)
      await assertOrder()
    }
    const reopened = openBrowserOsDatabase({ dbPath: handle.path })
    handles.push(reopened)
    expect(
      (await new DbExpertStore(reopened.db).list()).map((agent) => agent.id),
    ).toEqual(expected)
  })

  it('keeps a deterministic order for registrations with the same timestamp', async () => {
    const { registry, store, handle } = fixture()
    const first = await registry.register({ baseUrl: expert().baseUrl })
    const second = await registry.register({ baseUrl: expert().baseUrl })
    const expected = [first.id, second.id].sort()
    for (const [index, id] of expected.entries()) {
      const record = await registry.get(id)
      await store.save(
        { ...record, createdAt: 1, updatedAt: index + 1 },
        record.revision,
      )
    }
    expect((await store.list()).map((agent) => agent.id)).toEqual(expected)
    const later = await registry.get(expected[1])
    await store.save(
      { ...later, enabled: false, updatedAt: 100 },
      later.revision,
    )
    expect((await store.list()).map((agent) => agent.id)).toEqual(expected)
    const reopened = openBrowserOsDatabase({ dbPath: handle.path })
    handles.push(reopened)
    expect(
      (await new DbExpertStore(reopened.db).list()).map((agent) => agent.id),
    ).toEqual(expected)
  })

  it('health-checks without enabling a disconnected expert and verifies authentication before reconnecting', async () => {
    const { registry, request } = fixture()
    const options = { requireAuth: false }
    const remote = expert(options)
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    expect(
      (await request(`/${agent.id}`, { enabled: false }, 'PUT')).status,
    ).toBe(200)
    expect((await request(`/${agent.id}/refresh`)).status).toBe(200)
    expect((await registry.get(agent.id)).enabled).toBe(false)
    options.requireAuth = true
    expect((await request(`/${agent.id}/refresh`)).status).toBe(401)
    expect(
      (await request(`/${agent.id}`, { enabled: true }, 'PUT')).status,
    ).toBe(401)
    expect((await registry.get(agent.id)).enabled).toBe(false)
    const response = await request(
      `/${agent.id}`,
      { headers: { Authorization: 'Bearer fresh' }, enabled: true },
      'PUT',
    )
    expect(response.status).toBe(200)
    expect((await registry.get(agent.id)).enabled).toBe(true)
    expect(
      remote.requests.every((request) => request.body.method === undefined),
    ).toBe(true)
    expect(JSON.stringify(await response.json())).not.toContain('Bearer fresh')
  })

  it('executes discovery and delegation in the model tool loop against a real HTTP expert', async () => {
    const { registry } = fixture()
    const tools = buildExpertToolSet({ registry, conversationId: 'model-loop' })
    const remote = expert({ name: '专业分析专家', messageOnly: true })
    const registered = await registry.register({ baseUrl: remote.baseUrl })
    let step = 0
    const model = new MockLanguageModelV3({
      doGenerate: async ({ prompt }) => {
        const turn = step++
        const usage = {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 10, reasoning: undefined },
        }
        if (turn === 2) {
          expect(JSON.stringify(prompt)).toContain('Expert reply')
          return {
            content: [{ type: 'text', text: '已收到专家的分析结果。' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage,
          }
        }
        if (turn === 1) {
          expect(JSON.stringify(prompt)).toContain(registered.id)
          expect(JSON.stringify(prompt)).toContain('专业分析专家')
        }
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `call-${turn}`,
              toolName: turn ? 'call_expert_agent' : 'list_expert_agents',
              input: JSON.stringify(
                turn
                  ? { agentId: registered.id, message: '请分析这个问题' }
                  : {},
              ),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage,
        }
      },
    })
    const agent = new ToolLoopAgent({ model, tools, stopWhen: stepCountIs(4) })
    const response = await agent.generate({ prompt: '请交给专业专家分析' })
    expect(response.text).toBe('已收到专家的分析结果。')
    expect(response.steps).toHaveLength(3)
    expect(
      remote.requests.filter(
        (request) => request.body.method === 'SendMessage',
      ),
    ).toHaveLength(1)
  })

  it('registers multiple discovered experts through the UI API and redacts credentials', async () => {
    const { request, store, handle } = fixture()
    for (const name of ['税务专家', '气象专家']) {
      const remote = expert({
        name,
        skills: [
          {
            id: 'analyze',
            name: '分析',
            description: '专业分析',
            tags: ['analysis'],
          },
        ],
      })
      const response = await request('/', {
        baseUrl: remote.baseUrl,
        headers: { Authorization: 'Bearer private-secret' },
      })
      expect(response.status).toBe(201)
      const json = await response.json()
      expect(json.agent.name).toBe(name)
      expect(json.agent.card.skills[0].id).toBe('analyze')
      expect(json.agent.credentialHeaders).toEqual(['Authorization'])
      expect(JSON.stringify(json)).not.toContain('private-secret')
    }
    const listing = await (await request('/', undefined, 'GET')).json()
    expect(listing.agents).toHaveLength(2)
    expect(JSON.stringify(listing)).not.toContain('private-secret')
    const rows = await store.list()
    expect(rows[0].remote.headers?.Authorization).toBe('Bearer private-secret')
    const reopened = openBrowserOsDatabase({ dbPath: handle.path })
    handles.push(reopened)
    expect(await new DbExpertStore(reopened.db).list()).toHaveLength(2)
  })

  it('lets an existing tool set discover new experts and immediately enforces disable/delete', async () => {
    const { registry } = fixture()
    const tools = buildExpertToolSet({
      registry,
      conversationId: 'conversation-1',
      taskWait: { timeoutMs: 0 },
    })
    expect(await invoke(tools, 'list_expert_agents', {})).toMatchObject({
      agents: [],
    })
    const remote = expert()
    const registered = await registry.register({ baseUrl: remote.baseUrl })
    expect(await invoke(tools, 'list_expert_agents', {})).toMatchObject({
      agents: [{ id: registered.id }],
    })
    expect(
      await invoke(tools, 'call_expert_agent', {
        agentId: registered.id,
        message: 'Analyze this',
      }),
    ).toMatchObject({ agentId: registered.id, result: { id: 'task-1' } })
    const send = remote.requests.find(
      (request) => request.body.method === 'SendMessage',
    )
    expect(send?.body.params).toMatchObject({
      configuration: { returnImmediately: true },
      message: { role: 'ROLE_USER', parts: [{ text: 'Analyze this' }] },
    })
    await registry.update(registered.id, { enabled: false })
    expect(await invoke(tools, 'list_expert_agents', {})).toMatchObject({
      agents: [],
    })
    await expect(
      invoke(tools, 'call_expert_agent', {
        agentId: registered.id,
        message: 'Again',
      }),
    ).rejects.toMatchObject({ code: 'A2A_EXPERT_DISABLED' })
    await registry.update(registered.id, { enabled: true })
    await registry.store.delete(registered.id)
    await expect(
      invoke(tools, 'call_expert_agent', {
        agentId: registered.id,
        message: 'Again',
      }),
    ).rejects.toMatchObject({ code: 'A2A_EXPERT_NOT_FOUND' })
  })

  it('persists scoped contexts/tasks, continues input-required tasks and prevents cross-conversation access', async () => {
    const { registry, store } = fixture()
    const remote = expert({ taskState: 'TASK_STATE_INPUT_REQUIRED' })
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    const a = new ExpertDelegation(registry, 'conversation-a')
    const b = new ExpertDelegation(registry, 'conversation-b')
    await a.send(agent.id, 'First')
    // A fresh facade shares only this conversation's persisted remote context.
    await new ExpertDelegation(registry, 'conversation-a').send(
      agent.id,
      'More information',
      'task-1',
    )
    expect(
      remote.requests
        .filter((request) => request.body.method === 'SendMessage')
        .at(-1)?.body.params,
    ).toMatchObject({ message: { taskId: 'task-1', contextId: 'context-1' } })
    await expect(b.getTask(agent.id, 'task-1')).rejects.toMatchObject({
      code: 'A2A_TASK_NOT_OWNED',
    })
    await expect(b.send(agent.id, 'Hijack', 'task-1')).rejects.toMatchObject({
      code: 'A2A_TASK_NOT_OWNED',
    })
    await expect(b.cancelTask(agent.id, 'task-1')).rejects.toMatchObject({
      code: 'A2A_TASK_NOT_OWNED',
    })
    await b.send(agent.id, 'New conversation')
    expect(
      remote.requests
        .filter((request) => request.body.method === 'SendMessage')
        .at(-1)?.body.params?.message,
    ).not.toHaveProperty('contextId')
    expect(
      await store.task(agent.id, 'conversation-a', 'task-1'),
    ).not.toBeNull()
    expect(await a.getTask(agent.id, 'task-1')).toMatchObject({
      task: { id: 'task-1' },
    })
    await a.cancelTask(agent.id, 'task-1')
    await expect(
      a.send(agent.id, 'Continue canceled', 'task-1'),
    ).rejects.toMatchObject({ code: 'A2A_TASK_TERMINAL' })
    await a.send(agent.id, 'Start a new task')
    expect(
      remote.requests
        .filter((request) => request.body.method === 'SendMessage')
        .at(-1)?.body.params?.message,
    ).not.toHaveProperty('taskId')
  })

  it('preserves stateless message contexts without inventing a remote Task', async () => {
    const { registry, store } = fixture()
    const remote = expert({ messageOnly: true })
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    const delegate = new ExpertDelegation(registry, 'conversation-a')
    expect(await delegate.send(agent.id, 'Hello')).toMatchObject({
      result: { messageId: 'reply-1' },
    })
    await delegate.send(agent.id, 'Follow-up')
    expect(
      remote.requests
        .filter((request) => request.body.method === 'SendMessage')
        .at(-1)?.body.params?.message,
    ).toMatchObject({ contextId: 'message-context' })
    expect(await store.task(agent.id, 'conversation-a', 'reply-1')).toBeNull()
  })

  it('retains credentials on name-only edits and invalidates task bindings on endpoint changes', async () => {
    const { registry } = fixture()
    const remote = expert()
    const second = expert()
    const agent = await registry.register({
      baseUrl: remote.baseUrl,
      headers: { Authorization: 'Bearer keep-me' },
    })
    const delegate = new ExpertDelegation(registry, 'conversation-a')
    await delegate.send(agent.id, 'First')
    await registry.update(agent.id, { name: 'Renamed' })
    expect((await registry.get(agent.id)).remote.headers?.Authorization).toBe(
      'Bearer keep-me',
    )
    await expect(delegate.getTask(agent.id, 'task-1')).resolves.toBeDefined()
    await registry.update(agent.id, { baseUrl: second.baseUrl, headers: {} })
    await expect(delegate.getTask(agent.id, 'task-1')).rejects.toMatchObject({
      code: 'A2A_TASK_NOT_OWNED',
    })
    expect((await registry.get(agent.id)).remote.headers).toEqual({})
    await delegate.send(agent.id, 'Fresh expert endpoint')
    expect(
      second.requests.find((request) => request.body.method === 'SendMessage')
        ?.body.params?.message,
    ).not.toHaveProperty('contextId')
  })

  it('refreshes discovery and removes local task links on deletion without canceling remote execution', async () => {
    const { registry, store, request } = fixture()
    const remote = expert()
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    await new ExpertDelegation(registry, 'conversation-a').send(
      agent.id,
      'Work',
    )
    expect((await request(`/${agent.id}/refresh`)).status).toBe(200)
    expect((await request(`/${agent.id}`, undefined, 'DELETE')).status).toBe(
      200,
    )
    expect(await store.context(agent.id, 'conversation-a')).toBeNull()
    expect(await store.task(agent.id, 'conversation-a', 'task-1')).toBeNull()
    expect(
      remote.requests.some((request) => request.body.method === 'CancelTask'),
    ).toBe(false)
  })

  it('does not allow UI registrations to enlarge the server private network policy', async () => {
    const { store } = fixture()
    const registry = new ExpertRegistry(store, new A2AClientService())
    const remote = expert()
    await expect(
      registry.register({
        baseUrl: remote.baseUrl,
        allowedOrigins: [remote.baseUrl],
      }),
    ).rejects.toMatchObject({ code: 'A2A_PRIVATE_NETWORK_BLOCKED' })
    expect(await store.list()).toHaveLength(0)
  })

  it('keeps delegating and canceling tools out of read-only chat mode', () => {
    const { registry } = fixture()
    const tools = buildExpertToolSet({
      registry,
      conversationId: 'read-only',
      readOnly: true,
    })
    expect(Object.keys(tools).sort()).toEqual([
      'get_expert_task',
      'list_expert_agents',
    ])
  })

  it('serializes parallel sends to share context and aborts queued work without sending it', async () => {
    const { registry } = fixture()
    const remote = expert({ messageOnly: true, responseDelayMs: 35 })
    const agent = await registry.register({ baseUrl: remote.baseUrl })
    const delegate = new ExpertDelegation(registry, 'parallel-conversation')
    const controller = new AbortController()
    const first = delegate.send(agent.id, 'First')
    const aborted = delegate.send(
      agent.id,
      'Must not send',
      undefined,
      controller.signal,
    )
    controller.abort()
    const rejected = expect(aborted).rejects.toMatchObject({
      code: 'A2A_ABORTED',
    })
    const last = delegate.send(agent.id, 'Last')
    await Promise.all([first, rejected, last])
    const sends = remote.requests.filter(
      (request) => request.body.method === 'SendMessage',
    )
    expect(sends).toHaveLength(2)
    expect(sends[0].body.params?.message).not.toHaveProperty('contextId')
    expect(sends[1].body.params?.message).toMatchObject({
      contextId: 'message-context',
    })
  })

  it('passes saved authentication and rejects invalid UI requests without persisting an expert', async () => {
    const { request, store } = fixture()
    const remote = expert({ requireAuth: true })
    expect((await request('/', { baseUrl: remote.baseUrl })).status).toBe(401)
    expect(await store.list()).toHaveLength(0)
    expect(
      (
        await request('/', {
          baseUrl: remote.baseUrl,
          allowedPrivateHosts: ['127.0.0.1'],
        })
      ).status,
    ).toBe(400)
    const response = await request('/', {
      baseUrl: remote.baseUrl,
      headers: { Authorization: 'Bearer fresh' },
    })
    expect(response.status).toBe(201)
    const { agent } = await response.json()
    expect(
      (await request(`/${agent.id}`, { enabled: false }, 'PUT')).status,
    ).toBe(200)
    expect((await request(`/${agent.id}`, undefined, 'GET')).status).toBe(200)
    expect((await request('/invalid-id', undefined, 'GET')).status).toBe(400)
  })

  it('bootstraps registry tables when packaged migration resources are absent', () => {
    const handle = database('/__nonexistent_a2a_migrations__')
    const tables = handle.sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'a2a_%'",
      )
      .all()
    expect(tables.map((row) => row.name).sort()).toEqual([
      'a2a_expert_contexts',
      'a2a_expert_tasks',
      'a2a_experts',
    ])
  })
})
