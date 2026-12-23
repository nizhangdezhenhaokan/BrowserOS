import type { FileUIPart } from 'ai'
import type { StagedAttachment } from '@/lib/attachments'

/** 首页交接和聊天页发送共用附件编码，保留文件名和 UTF-8 内容。 */
export function toAttachmentFilePart(attachment: StagedAttachment): FileUIPart {
  const payload = attachment.payload
  if (payload.kind === 'image') {
    return {
      type: 'file',
      mediaType: payload.mediaType,
      filename: payload.name,
      url: payload.dataUrl,
    }
  }

  return {
    type: 'file',
    mediaType: payload.mediaType,
    filename: payload.name,
    url: `data:${payload.mediaType};base64,${encodeBase64(payload.text)}`,
  }
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
  }
  return btoa(binary)
}
