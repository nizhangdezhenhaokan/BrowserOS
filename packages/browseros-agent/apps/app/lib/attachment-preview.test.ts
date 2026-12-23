import { describe, expect, it } from 'bun:test'
import {
  attachmentPreviewName,
  readAttachmentPreview,
} from './attachment-preview'

describe('attachment preview', () => {
  it('decodes uploaded Markdown from a saved message with its relative path', () => {
    const file = {
      type: 'file' as const,
      filename: 'example/references/api.md',
      mediaType: 'text/markdown',
      url: 'data:text/markdown;base64,IyDmiYDmnInmlofku7Y=',
    }

    expect(attachmentPreviewName(file)).toBe('example/references/api.md')
    expect(readAttachmentPreview(file)).toEqual({
      kind: 'text',
      text: '# 所有文件',
    })
  })

  it('shows the extracted text of Office attachments before sending', () => {
    expect(
      readAttachmentPreview({
        id: 'draft',
        kind: 'file',
        name: '预算.xlsx',
        mediaType: 'text/plain',
        payload: {
          kind: 'file',
          name: '预算.xlsx',
          mediaType: 'text/plain',
          text: '季度\t预算',
        },
      }),
    ).toEqual({ kind: 'text', text: '季度\t预算' })
  })

  it('only previews supported embedded images and rejects invalid attachment URLs', () => {
    const url = 'data:image/png;base64,Zm9v'
    expect(
      readAttachmentPreview({ type: 'file', mediaType: 'image/png', url }),
    ).toEqual({ kind: 'image', url })
    expect(
      readAttachmentPreview({
        type: 'file',
        mediaType: 'image/png',
        url: 'https://example.test/img.png',
      }),
    ).toEqual({ kind: 'unavailable' })
    expect(
      readAttachmentPreview({
        type: 'file',
        mediaType: 'text/plain',
        url: 'data:text/plain;base64,###',
      }),
    ).toEqual({ kind: 'unavailable' })
  })
})
