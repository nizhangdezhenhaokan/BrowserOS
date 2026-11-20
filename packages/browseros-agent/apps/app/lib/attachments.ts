/**
 * Composer attachment helpers — validation, image compression, and the
 * client-side payload shape sent to /agents/:id/chat.
 *
 * Image attachments travel as `data:` URLs (base64) so the gateway, which
 * runs on 127.0.0.1 over Lima virtiofs, can ingest them as standard
 * OpenAI-style content blocks. Non-image text-shaped files are read into
 * memory and travel as their extracted text body — the server inlines
 * them as a fenced `<attachment>` block on the user message.
 */

import {
  ALLOWED_FILE_MEDIA_TYPE_PREFIXES,
  ALLOWED_IMAGE_MEDIA_TYPES,
  IMAGE_LONG_EDGE_CAP,
  isOfficeMediaType,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_TEXT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_OFFICE_DOCUMENT_BYTES,
  resolveAttachmentMediaType,
} from '@browseros/shared/constants/attachments'

export { MAX_ATTACHMENTS_PER_MESSAGE } from '@browseros/shared/constants/attachments'

export type ServerImageAttachment = {
  kind: 'image'
  mediaType: string
  dataUrl: string
  name?: string
}

export type ServerFileAttachment = {
  kind: 'file'
  mediaType: string
  name: string
  text: string
}

export type ServerAttachmentPayload =
  | ServerImageAttachment
  | ServerFileAttachment

/** UI-side representation: what the composer needs to render a chip. */
export interface StagedAttachment {
  id: string
  kind: 'image' | 'file'
  mediaType: string
  name: string
  // Set for images so the chip thumbnail can render directly. For files
  // Files do not need a preview yet, but keeping this optional field leaves
  // room for future document previews.
  dataUrl?: string
  // Pre-computed payload for the server. Built once at staging time so
  // re-renders don't re-encode large blobs.
  payload: ServerAttachmentPayload
}

export type AttachmentValidationError =
  | { code: 'too_many'; message: string }
  | { code: 'unsupported_type'; message: string; mediaType: string }
  | { code: 'unsupported_files'; message: string; count: number }
  | { code: 'too_large'; message: string }
  | { code: 'read_failed'; message: string }

export type StageAttachmentResult =
  | { ok: true; attachment: StagedAttachment }
  | { ok: false; error: AttachmentValidationError }

interface StageAttachmentOptions {
  extractDocument?: (file: File) => Promise<string>
}

function isImageMediaType(mediaType: string): boolean {
  return (ALLOWED_IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)
}

function isAllowedFileMediaType(mediaType: string): boolean {
  return ALLOWED_FILE_MEDIA_TYPE_PREFIXES.some((prefix) =>
    mediaType.startsWith(prefix),
  )
}

/** Build a unique id without depending on `crypto.randomUUID` outside DOM. */
function makeId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID()
  }
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Read a `File` and produce the staged-attachment shape — validate type,
 * compress if it's a large image, and pre-build the server payload.
 */
export async function stageAttachment(
  file: File,
  options: StageAttachmentOptions = {},
): Promise<StageAttachmentResult> {
  const mediaType = resolveAttachmentMediaType(file.name, file.type)
  const name = file.webkitRelativePath || file.name
  if (isOfficeMediaType(mediaType)) {
    return stageOfficeAttachment(file, mediaType, name, options)
  }
  if (isImageMediaType(mediaType))
    return stageImageAttachment(file, mediaType, name)
  if (isAllowedFileMediaType(mediaType))
    return stageTextAttachment(file, mediaType, name)
  return {
    ok: false,
    error: {
      code: 'unsupported_type',
      message: `Unsupported attachment type: ${mediaType || 'unknown'}`,
      mediaType,
    },
  }
}

async function stageOfficeAttachment(
  file: File,
  _mediaType: string,
  name: string,
  options: StageAttachmentOptions,
): Promise<StageAttachmentResult> {
  if (file.size > MAX_OFFICE_DOCUMENT_BYTES) {
    return {
      ok: false,
      error: { code: 'too_large', message: `文件“${name}”超过 20 MB。` },
    }
  }
  try {
    if (!options.extractDocument)
      throw new Error('请通过本地文档服务解析 Word、Excel 文件。')
    const text = await options.extractDocument(file)
    if (new TextEncoder().encode(text).byteLength > MAX_FILE_TEXT_BYTES) {
      return {
        ok: false,
        error: {
          code: 'too_large',
          message: `文件“${name}”提取的内容超过 1 MB。`,
        },
      }
    }
    return {
      ok: true,
      attachment: {
        id: makeId(),
        kind: 'file',
        mediaType: 'text/plain',
        name,
        payload: { kind: 'file', mediaType: 'text/plain', name, text },
      },
    }
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'read_failed',
        message: `${name}：${cause instanceof Error ? cause.message : '文档解析失败。'}`,
      },
    }
  }
}

async function stageImageAttachment(
  file: File,
  mediaType: string,
  name: string,
): Promise<StageAttachmentResult> {
  try {
    const compressed = await compressImageIfNeeded(file)
    const dataUrl = await readAsDataUrl(compressed)
    const encodedMediaType = compressed.type || mediaType
    if (dataUrl.length > MAX_IMAGE_BYTES * 2) {
      return {
        ok: false,
        error: {
          code: 'too_large',
          message: `Image "${name}" is too large (max ${humanBytes(MAX_IMAGE_BYTES)}).`,
        },
      }
    }
    return {
      ok: true,
      attachment: {
        id: makeId(),
        kind: 'image',
        mediaType: encodedMediaType,
        name: name || 'image',
        dataUrl,
        payload: {
          kind: 'image',
          mediaType: encodedMediaType,
          dataUrl,
          name: name || undefined,
        },
      },
    }
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'read_failed',
        message:
          err instanceof Error
            ? err.message
            : `Failed to read image "${name}".`,
      },
    }
  }
}

async function stageTextAttachment(
  file: File,
  mediaType: string,
  name: string,
): Promise<StageAttachmentResult> {
  if (file.size > MAX_FILE_TEXT_BYTES) {
    return {
      ok: false,
      error: {
        code: 'too_large',
        message: `File "${name}" is too large (max ${humanBytes(MAX_FILE_TEXT_BYTES)}).`,
      },
    }
  }
  try {
    const text = await file.text()
    return {
      ok: true,
      attachment: {
        id: makeId(),
        kind: 'file',
        mediaType,
        name: name || 'attachment',
        payload: { kind: 'file', mediaType, name: name || 'attachment', text },
      },
    }
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'read_failed',
        message:
          err instanceof Error ? err.message : `Failed to read file "${name}".`,
      },
    }
  }
}

/**
 * Stage multiple files at once, enforcing the per-message cap. The result
 * partitions successful stages and any errors so the caller can show
 * granular toasts.
 */
export async function stageAttachments(
  files: File[],
  alreadyStaged: number,
  options: StageAttachmentOptions = {},
): Promise<{
  staged: StagedAttachment[]
  errors: AttachmentValidationError[]
}> {
  const remainingSlots = Math.max(
    0,
    MAX_ATTACHMENTS_PER_MESSAGE - alreadyStaged,
  )
  const staged: StagedAttachment[] = []
  const errors: AttachmentValidationError[] = []

  if (remainingSlots === 0 && files.length > 0) {
    errors.push({
      code: 'too_many',
      message: `At most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message.`,
    })
    return { staged, errors }
  }

  let unsupportedCount = 0
  let overflowCount = 0
  for (const file of files) {
    const mediaType = resolveAttachmentMediaType(file.name, file.type)
    // 文件夹选择器会返回所有文件；不支持的文件不应占用附件名额。
    if (
      !isImageMediaType(mediaType) &&
      !isAllowedFileMediaType(mediaType) &&
      !isOfficeMediaType(mediaType)
    ) {
      unsupportedCount += 1
      continue
    }
    if (staged.length >= remainingSlots) {
      overflowCount += 1
      continue
    }
    const result = await stageAttachment(file, options)
    if (result.ok) {
      staged.push(result.attachment)
    } else {
      errors.push(result.error)
    }
  }

  if (unsupportedCount > 0) {
    errors.push({
      code: 'unsupported_files',
      count: unsupportedCount,
      message: `已跳过 ${unsupportedCount} 个不支持的文件，支持图片、文本、JSON、Word 和 Excel。`,
    })
  }
  if (overflowCount > 0) {
    errors.push({
      code: 'too_many',
      message: `每条消息最多添加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件，另有 ${overflowCount} 个文件因数量限制未添加。`,
    })
  }

  return { staged, errors }
}

/**
 * Resize images that are oversized to a sane long-edge cap. JPEG/WebP
 * source files are re-encoded to JPEG; PNGs/GIFs that are already small
 * are passed through untouched.
 */
async function compressImageIfNeeded(file: File): Promise<Blob> {
  // Cheap path: small files don't need any transform.
  if (file.size <= 1.5 * 1024 * 1024) return file

  const bitmap = await blobToImageBitmap(file)
  const { width, height } = bitmap
  const longEdge = Math.max(width, height)
  if (longEdge <= IMAGE_LONG_EDGE_CAP && file.size <= MAX_IMAGE_BYTES) {
    bitmap.close?.()
    return file
  }

  const scale = Math.min(1, IMAGE_LONG_EDGE_CAP / longEdge)
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))

  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(targetWidth, targetHeight)
      : Object.assign(document.createElement('canvas'), {
          width: targetWidth,
          height: targetHeight,
        })

  const ctx = canvas.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null
  if (!ctx) {
    bitmap.close?.()
    return file
  }
  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight)
  bitmap.close?.()

  const outputType = 'image/jpeg'
  if (canvas instanceof HTMLCanvasElement) {
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob)
          else reject(new Error('Image compression failed.'))
        },
        outputType,
        0.85,
      )
    })
  }
  return await (canvas as OffscreenCanvas).convertToBlob({
    type: outputType,
    quality: 0.85,
  })
}

async function blobToImageBitmap(blob: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob)
  }
  // Fallback: load via an Image element and use the canvas decode path.
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () =>
        reject(new Error('Failed to decode image for compression.'))
      el.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable.')
    ctx.drawImage(img, 0, 0)
    const blobOut = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    )
    if (!blobOut) throw new Error('Canvas toBlob returned null.')
    return await createImageBitmap(blobOut)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function readAsDataUrl(blob: Blob): Promise<string> {
  if ('arrayBuffer' in blob && typeof FileReader === 'undefined') {
    const buffer = await blob.arrayBuffer()
    const base64 = arrayBufferToBase64(buffer)
    const type = blob.type || 'application/octet-stream'
    return `data:${type};base64,${base64}`
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () =>
      reject(reader.error ?? new Error('FileReader failed to read blob.'))
    reader.readAsDataURL(blob)
  })
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength))),
    )
  }
  return btoa(binary)
}

function humanBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(0)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}
