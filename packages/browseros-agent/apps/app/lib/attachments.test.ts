import { describe, expect, it } from 'bun:test'
import { stageAttachment, stageAttachments } from './attachments'

function restoreGlobal(name: string, value: unknown) {
  if (value === undefined) {
    Reflect.deleteProperty(globalThis, name)
    return
  }
  Reflect.set(globalThis, name, value)
}

describe('stageAttachment', () => {
  it('保留目录内文本文件的相对路径和内容', async () => {
    const file = directoryFile('资料/预算/说明.txt', 'text/plain', '预算说明')

    const result = await stageAttachment(file)

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.attachment.name).toBe('资料/预算/说明.txt')
    expect(result.attachment.payload).toEqual({
      kind: 'file',
      mediaType: 'text/plain',
      name: '资料/预算/说明.txt',
      text: '预算说明',
    })
  })

  it('保留目录内图片的相对路径', async () => {
    const file = directoryFile('资料/截图/chart.png', 'image/png')

    const result = await stageAttachment(file)

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.attachment.name).toBe('资料/截图/chart.png')
    expect(result.attachment.payload).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      name: '资料/截图/chart.png',
    })
  })

  it('普通文件仍使用原文件名', async () => {
    const result = await stageAttachment(
      new File(['{}'], 'config.json', { type: 'application/json' }),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.attachment.name).toBe('config.json')
  })

  it('读取前按字节大小拒绝超大文本文件', async () => {
    const file = new File([new Uint8Array(1024 * 1024 + 1)], 'large.txt', {
      type: 'text/plain',
    })
    let readCount = 0
    Object.defineProperty(file, 'text', {
      value: async () => {
        readCount += 1
        return 'content'
      },
    })

    const result = await stageAttachment(file)

    expect(readCount).toBe(0)
    expect(result).toMatchObject({ ok: false, error: { code: 'too_large' } })
  })

  it('uses the recompressed blob media type for large images', async () => {
    const originalCreateImageBitmap = Reflect.get(
      globalThis,
      'createImageBitmap',
    )
    const originalOffscreenCanvas = Reflect.get(globalThis, 'OffscreenCanvas')
    const originalHTMLCanvasElement = Reflect.get(
      globalThis,
      'HTMLCanvasElement',
    )

    class FakeOffscreenCanvas {
      width: number
      height: number

      constructor(width: number, height: number) {
        this.width = width
        this.height = height
      }

      getContext() {
        return {
          drawImage() {},
        }
      }

      async convertToBlob(options: { type?: string }) {
        return new Blob([new Uint8Array([9, 8, 7])], {
          type: options.type ?? 'image/jpeg',
        })
      }
    }

    try {
      Reflect.set(globalThis, 'createImageBitmap', async () => ({
        width: 4096,
        height: 2048,
        close() {},
      }))
      Reflect.set(globalThis, 'OffscreenCanvas', FakeOffscreenCanvas)
      Reflect.set(globalThis, 'HTMLCanvasElement', class HTMLCanvasElement {})

      const file = new File([new Uint8Array(2 * 1024 * 1024)], 'shot.png', {
        type: 'image/png',
      })

      const result = await stageAttachment(file)

      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.error.message)
      expect(result.attachment.mediaType).toBe('image/jpeg')
      expect(result.attachment.dataUrl).toStartWith('data:image/jpeg;base64,')
      expect(result.attachment.payload).toMatchObject({
        kind: 'image',
        mediaType: 'image/jpeg',
        dataUrl: result.attachment.dataUrl,
      })
    } finally {
      restoreGlobal('createImageBitmap', originalCreateImageBitmap)
      restoreGlobal('OffscreenCanvas', originalOffscreenCanvas)
      restoreGlobal('HTMLCanvasElement', originalHTMLCanvasElement)
    }
  })

  it('stages Word and Excel files as extracted text', async () => {
    const file = directoryFile(
      '材料/预算/预算.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'office-binary',
    )
    let extractedFile: File | undefined

    const result = await stageAttachment(file, {
      extractDocument: async (selectedFile) => {
        extractedFile = selectedFile
        return 'Sheet1\nCategory,Amount\nOffice,12'
      },
    })

    expect(extractedFile).toBe(file)
    expect(result).toMatchObject({
      ok: true,
      attachment: {
        kind: 'file',
        mediaType: 'text/plain',
        name: '材料/预算/预算.xlsx',
        payload: {
          kind: 'file',
          mediaType: 'text/plain',
          text: 'Sheet1\nCategory,Amount\nOffice,12',
        },
      },
    })
  })

  it('keeps PDF files unsupported', async () => {
    const result = await stageAttachment(
      new File(['pdf'], 'report.pdf', { type: 'application/pdf' }),
    )

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'unsupported_type', mediaType: 'application/pdf' },
    })
  })
})

describe('stageAttachments', () => {
  it('先过滤目录中的不支持文件，避免它们占满附件名额', async () => {
    const unsupported = Array.from({ length: 15 }, (_, index) =>
      directoryFile(`资料/${index}.pdf`, 'application/pdf'),
    )
    const files = [
      ...unsupported,
      directoryFile('资料/预算/说明.txt', 'text/plain'),
      directoryFile('资料/审核/说明.txt', 'text/plain'),
    ]

    const result = await stageAttachments(files, 0)

    expect(result.staged.map((attachment) => attachment.name)).toEqual([
      '资料/预算/说明.txt',
      '资料/审核/说明.txt',
    ])
    expect(result.errors).toMatchObject([
      { code: 'unsupported_files', count: 15 },
    ])
  })

  it('文件夹附件与已有附件共享每条消息十个文件的上限', async () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      directoryFile(`资料/${index}.txt`, 'text/plain'),
    )

    const result = await stageAttachments(files, 8)

    expect(result.staged.map((attachment) => attachment.name)).toEqual([
      '资料/0.txt',
      '资料/1.txt',
    ])
    expect(result.errors).toMatchObject([{ code: 'too_many' }])
    expect(result.errors[0].message).toContain('3 个文件')
  })

  it('读取失败的文件不占用剩余附件名额', async () => {
    const unreadable = directoryFile('资料/unreadable.txt', 'text/plain')
    Object.defineProperty(unreadable, 'text', {
      value: async () => {
        throw new Error('无法读取文件')
      },
    })

    const result = await stageAttachments(
      [unreadable, directoryFile('资料/readable.txt', 'text/plain')],
      9,
    )

    expect(result.staged.map((attachment) => attachment.name)).toEqual([
      '资料/readable.txt',
    ])
    expect(result.errors).toMatchObject([{ code: 'read_failed' }])
  })

  it('目录没有支持的文件时返回汇总提示', async () => {
    const result = await stageAttachments(
      [directoryFile('资料/report.pdf', 'application/pdf')],
      0,
    )

    expect(result.staged).toEqual([])
    expect(result.errors).toMatchObject([
      { code: 'unsupported_files', count: 1 },
    ])
  })

  it('空的选择不会添加附件', async () => {
    expect(await stageAttachments([], 0)).toEqual({ staged: [], errors: [] })
  })

  it('已经达到附件上限时不读取新选择的目录文件', async () => {
    let readCount = 0
    const file = directoryFile('资料/说明.txt', 'text/plain')
    Object.defineProperty(file, 'text', {
      value: async () => {
        readCount += 1
        return 'content'
      },
    })

    const result = await stageAttachments([file], 10)

    expect(readCount).toBe(0)
    expect(result.staged).toEqual([])
    expect(result.errors).toMatchObject([{ code: 'too_many' }])
  })
})

function directoryFile(path: string, mediaType: string, content = 'content') {
  const file = new File([content], path.split('/').at(-1) ?? '', {
    type: mediaType,
  })
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}
