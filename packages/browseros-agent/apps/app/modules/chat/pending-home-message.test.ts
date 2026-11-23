import { describe, expect, it } from 'bun:test'
import type { StagedAttachment } from '@/lib/attachments'
import {
  consumePendingHomeMessage,
  stagePendingHomeMessage,
} from './pending-home-message'

describe('pending home message', () => {
  it('preserves the explicit skill and its inline position across navigation', () => {
    const skillMentions = [
      { skillId: 'expense-review', name: '单据审核', start: 3 },
    ]
    const token = stagePendingHomeMessage({
      text: '请用 单据审核 完成',
      attachments: [],
      skillMentions,
    })
    expect(consumePendingHomeMessage(token)).toEqual({
      text: '请用 单据审核 完成',
      files: [],
      skillMentions,
    })
  })

  it('hands text and standard file parts to the chat screen once', () => {
    const token = stagePendingHomeMessage({
      text: 'inspect this',
      attachments: [textAttachment()],
    })

    expect(consumePendingHomeMessage(token)).toEqual({
      text: 'inspect this',
      files: [
        {
          type: 'file',
          mediaType: 'text/plain',
          filename: 'notes.txt',
          url: 'data:text/plain;base64,aGVsbG8=',
        },
      ],
    })
    expect(consumePendingHomeMessage(token)).toBeNull()
  })
})

function textAttachment(): StagedAttachment {
  return {
    id: 'attachment-1',
    kind: 'file',
    mediaType: 'text/plain',
    name: 'notes.txt',
    payload: {
      kind: 'file',
      mediaType: 'text/plain',
      name: 'notes.txt',
      text: 'hello',
    },
  }
}
