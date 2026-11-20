import { describe, expect, it } from 'bun:test'
import type { StagedAttachment } from '@/lib/attachments'
import { toAttachmentFilePart } from './attachment-file-parts'

describe('chat attachment file parts', () => {
  it('preserves Chinese document contents and folder paths', () => {
    const text = '预算金额：12000 元\n审核结果：通过'
    const attachment: StagedAttachment = {
      id: 'document',
      kind: 'file',
      mediaType: 'text/plain',
      name: '财务资料/预算.xlsx',
      payload: {
        kind: 'file',
        mediaType: 'text/plain',
        name: '财务资料/预算.xlsx',
        text,
      },
    }

    const part = toAttachmentFilePart(attachment)

    expect(part.filename).toBe('财务资料/预算.xlsx')
    expect(part.mediaType).toBe('text/plain')
    expect(Buffer.from(part.url.split(',')[1], 'base64').toString('utf8')).toBe(
      text,
    )
  })

  it('passes image data through without re-encoding', () => {
    const dataUrl = 'data:image/png;base64,aGVsbG8='
    const attachment: StagedAttachment = {
      id: 'image',
      kind: 'image',
      mediaType: 'image/png',
      name: '票据.png',
      dataUrl,
      payload: {
        kind: 'image',
        mediaType: 'image/png',
        name: '票据.png',
        dataUrl,
      },
    }

    expect(toAttachmentFilePart(attachment)).toEqual({
      type: 'file',
      mediaType: 'image/png',
      filename: '票据.png',
      url: dataUrl,
    })
  })
})
