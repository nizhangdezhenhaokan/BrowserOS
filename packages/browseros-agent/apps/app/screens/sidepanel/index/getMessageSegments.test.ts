import { describe, expect, test } from 'bun:test'
import type { UIMessage } from 'ai'
import { getMessageSegments } from './getMessageSegments'

describe('getMessageSegments', () => {
  test('hides old scheduled task cards and preserves chat text', () => {
    const message: UIMessage = {
      id: 'old-schedule',
      role: 'assistant',
      parts: [
        { type: 'text', text: '此前的任务说明' },
        {
          type: 'tool-create_schedule',
          toolCallId: 'create-1',
          state: 'output-available',
          input: {},
          output: {
            content: [
              {
                type: 'text',
                text: '{"type":"schedule_created","jobId":"saved-job"}',
              },
            ],
            isError: false,
          },
        },
        {
          type: 'dynamic-tool',
          toolName: 'suggest_schedule',
          toolCallId: 'suggest-1',
          state: 'output-available',
          input: {},
          output: {
            content: [{ type: 'text', text: '{"type":"schedule_suggestion"}' }],
            isError: false,
          },
        },
        {
          type: 'tool-create_schedule',
          toolCallId: 'create-2',
          state: 'output-error',
          input: {},
          errorText: 'Unable to create schedule',
        },
      ],
    }

    expect(getMessageSegments(message, true, false)).toEqual([
      { type: 'text', key: 'old-schedule-text-0', text: '此前的任务说明' },
    ])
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
