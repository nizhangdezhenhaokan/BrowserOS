import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelMessage } from 'ai'
import { buildNudgeToolSet } from '../../src/agent/nudge-tools'
import { FIXED_VLLM_PROVIDER_ID } from '../../src/lib/clients/llm/fixed-vllm-config'
import { closeDb, initializeDb } from '../../src/lib/db'
import { dbProviderStore } from '../../src/lib/providers/provider-store'
import { dbScheduledJobStore } from '../../src/lib/schedules/schedule-store'

const input = {
  suggestedName: '每日摘要',
  query: '每天总结网页内容',
  scheduleType: 'daily',
}
const messages: ModelMessage[] = [
  { role: 'user', content: input.query },
  {
    role: 'assistant',
    content: [
      { type: 'tool-call', toolCallId: 'read-1', toolName: 'read', input: {} },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'read-1',
        toolName: 'read',
        output: { type: 'json', value: { success: true } },
      },
    ],
  },
]

describe('agent schedule creation with SQLite constraints', () => {
  let directory: string | undefined
  afterEach(async () => {
    closeDb()
    if (process.platform === 'win32') Bun.gc(true)
    if (directory) {
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      })
      directory = undefined
    }
  })

  async function create(providerId?: string) {
    directory = mkdtempSync(join(tmpdir(), 'browseros-agent-schedule-db-'))
    initializeDb({ dbPath: join(directory, 'browseros.sqlite') })
    let synchronized = false
    const tools = buildNudgeToolSet({
      conversationId: 'schedule-db-test',
      providerId,
      sync: {
        request: async () => {
          synchronized = true
        },
        notify: () => {},
      },
    })
    await tools.create_schedule.execute?.(input, {
      toolCallId: 'create-1',
      messages,
    })
    expect(synchronized).toBe(true)
    const jobs = await dbScheduledJobStore.list()
    expect(jobs).toHaveLength(1)
    return jobs[0]
  }

  it('defaults omitted skills to an empty list', async () => {
    const job = await create()
    expect(job.skillIds).toEqual([])
    expect(job.providerId).toBeNull()
  })

  it('keeps the built-in model ID without needing a configured-provider row', async () => {
    const job = await create(FIXED_VLLM_PROVIDER_ID)
    expect(job.providerId).toBe(FIXED_VLLM_PROVIDER_ID)
    expect(job.skillIds).toEqual([])
    expect(await dbProviderStore.get(FIXED_VLLM_PROVIDER_ID)).toBeNull()
  })
})
