import { describe, expect, test } from 'bun:test'
import type { UIMessage } from 'ai'
import { getMessageSegments } from './getMessageSegments'
import { getScheduleCardParams } from './schedule-card.helpers'

describe('getMessageSegments', () => {
  test('renders saved tasks with an edit link containing only the persisted id', () => {
    const output = {
      type: 'schedule_created',
      jobId: 'saved-job',
      suggestedName: '商品价格监控',
      scheduleType: 'daily',
      scheduleTime: '09:00',
    }
    const message = {
      id: 'created',
      role: 'assistant',
      parts: [
        {
          type: 'tool-create_schedule',
          toolCallId: 'create-1',
          state: 'output-available',
          input: {},
          output: {
            content: [{ type: 'text', text: JSON.stringify(output) }],
            isError: false,
          },
        },
      ],
    } as unknown as UIMessage
    const segments = getMessageSegments(message, true, false)
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({
      type: 'nudge',
      nudgeType: 'schedule_created',
      data: output,
    })
    if (segments[0].type !== 'nudge') throw new Error('Missing saved task card')
    expect([...getScheduleCardParams(segments[0].data)]).toEqual([
      ['jobId', 'saved-job'],
      ['openDialog', 'true'],
    ])
  })

  test('does not render a success card for a failed creation', () => {
    const message = {
      id: 'failed',
      role: 'assistant',
      parts: [
        {
          type: 'tool-create_schedule',
          toolCallId: 'create-1',
          state: 'output-error',
          input: {},
          output: {
            content: [{ type: 'text', text: '{"type":"schedule_error"}' }],
            isError: true,
          },
        },
      ],
    } as unknown as UIMessage
    expect(getMessageSegments(message, true, false)).toMatchObject([
      {
        type: 'tool-batch',
        tools: [{ toolName: 'create_schedule', state: 'output-error' }],
      },
    ])
  })

  test('keeps suggestion links as unsaved drafts', () => {
    const params = getScheduleCardParams({
      type: 'schedule_suggestion',
      suggestedName: '新闻简报',
      query: '每天收集新闻',
      scheduleType: 'daily',
    })
    expect(params.has('jobId')).toBe(false)
    expect(params.get('name')).toBe('新闻简报')
    expect(params.get('scheduleTime')).toBe('09:00')
  })
  test('keeps provider-executed tool parts regardless of call id prefix', () => {
    const message = {
      id: 'message-1',
      role: 'assistant',
      parts: [
        {
          type: 'dynamic-tool',
          toolCallId: 'acpx-call-1',
          toolName: 'browser_navigate',
          state: 'output-available',
          input: { url: 'https://example.com' },
          output: { title: 'Example' },
        },
      ],
    } as unknown as UIMessage

    expect(getMessageSegments(message, true, false)).toEqual([
      {
        type: 'tool-batch',
        key: 'message-1-tools-acpx-call-1',
        tools: [
          {
            state: 'output-available',
            toolCallId: 'acpx-call-1',
            toolName: 'browser_navigate',
            input: { url: 'https://example.com' },
            output: { title: 'Example' },
            approval: undefined,
          },
        ],
      },
    ])
  })
})
