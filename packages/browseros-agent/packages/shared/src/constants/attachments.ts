export const MAX_ATTACHMENTS_PER_MESSAGE = 10
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_FILE_TEXT_BYTES = 1024 * 1024
export const MAX_OFFICE_DOCUMENT_BYTES = 20 * 1024 * 1024
export const MAX_OFFICE_SHEET_ROWS = 10_000
export const MAX_OFFICE_SHEETS = 50
export const MAX_OFFICE_CELLS = 100_000
export const IMAGE_LONG_EDGE_CAP = 2048

export const ALLOWED_IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
] as const

export const ALLOWED_FILE_MEDIA_TYPE_PREFIXES = [
  'text/',
  'application/json',
] as const

export const OFFICE_MEDIA_TYPES = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const

export function isOfficeMediaType(mediaType: string): boolean {
  return Object.values(OFFICE_MEDIA_TYPES).some(
    (type) => type === mediaType.split(';')[0],
  )
}

/** 浏览器和 Bun 对旧 Office 文件可能不给 MIME；仅在类型缺失或为通用类型时按扩展名补全。 */
export function resolveAttachmentMediaType(
  name: string,
  mediaType: string,
): string {
  const normalized = mediaType.split(';')[0].toLowerCase()
  if (
    normalized &&
    ![
      'application/octet-stream',
      'application/zip',
      'application/x-ole-storage',
    ].includes(normalized)
  )
    return normalized
  const extension = name.toLowerCase().split('.').at(-1)
  return (
    OFFICE_MEDIA_TYPES[extension as keyof typeof OFFICE_MEDIA_TYPES] ??
    (normalized || 'application/octet-stream')
  )
}

export function isSupportedAttachmentMediaType(mediaType: string): boolean {
  return (
    isOfficeMediaType(mediaType) ||
    (ALLOWED_IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType) ||
    ALLOWED_FILE_MEDIA_TYPE_PREFIXES.some((prefix) =>
      mediaType.startsWith(prefix),
    )
  )
}
