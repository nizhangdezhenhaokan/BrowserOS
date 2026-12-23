import {
  ALLOWED_FILE_MEDIA_TYPE_PREFIXES,
  ALLOWED_IMAGE_MEDIA_TYPES,
} from '@browseros/shared/constants/attachments'
import type { FileUIPart } from 'ai'
import type { StagedAttachment } from './attachments'

export type AttachmentPreviewSource = StagedAttachment | FileUIPart

export interface AttachmentPreviewPosition {
  index: number
  scrollTop: number
}

type PreviewContent =
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string }
  | { kind: 'unavailable' }

export function attachmentPreviewName(file: AttachmentPreviewSource): string {
  return ('payload' in file ? file.name : file.filename) || '未命名附件'
}

export function attachmentPreviewItems(
  files: readonly AttachmentPreviewSource[],
) {
  const occurrences = new Map<string, number>()
  return files.map((file, index) => {
    const name = attachmentPreviewName(file)
    const occurrence = (occurrences.get(name) ?? 0) + 1
    occurrences.set(name, occurrence)
    const key = 'payload' in file ? file.id : `file-${occurrence}-${name}`
    return { name, key, index }
  })
}

export function readAttachmentPreview(
  file: AttachmentPreviewSource,
): PreviewContent {
  if ('payload' in file && file.payload.kind === 'file') {
    return { kind: 'text', text: file.payload.text }
  }

  const url = 'payload' in file ? file.dataUrl : file.url
  const separator = url?.indexOf(',') ?? -1
  if (!url || separator < 0 || !url.startsWith('data:')) {
    return { kind: 'unavailable' }
  }
  const header = url.slice(5, separator).toLowerCase()
  const mediaType = header.split(';', 1)[0]
  if (mediaType !== file.mediaType.split(';', 1)[0].toLowerCase()) {
    return { kind: 'unavailable' }
  }
  if (ALLOWED_IMAGE_MEDIA_TYPES.some((type) => type === mediaType)) {
    return { kind: 'image', url }
  }
  if (
    !ALLOWED_FILE_MEDIA_TYPE_PREFIXES.some((prefix) =>
      mediaType.startsWith(prefix),
    )
  ) {
    return { kind: 'unavailable' }
  }
  const data = url.slice(separator + 1)
  try {
    const text = header.endsWith(';base64')
      ? new TextDecoder().decode(
          Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0)),
        )
      : decodeURIComponent(data)
    return { kind: 'text', text }
  } catch {
    return { kind: 'unavailable' }
  }
}
