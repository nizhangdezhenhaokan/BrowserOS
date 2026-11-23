import type { SkillMention } from '@browseros/shared/skill-mentions'
import type { FileUIPart } from 'ai'
import type { AttachmentPreviewPosition } from '@/lib/attachment-preview'
import type { StagedAttachment } from '@/lib/attachments'
import { toAttachmentFilePart } from './attachment-file-parts'

const MAX_AGE_MS = 30_000

interface PendingHomeMessage {
  token: string
  text: string
  files: FileUIPart[]
  attachmentPreview?: AttachmentPreviewPosition
  skillMentions?: SkillMention[]
  createdAt: number
}

let pending: PendingHomeMessage | null = null
let expiration: ReturnType<typeof setTimeout> | null = null

export function stagePendingHomeMessage(input: {
  text: string
  attachments: StagedAttachment[]
  attachmentPreview?: AttachmentPreviewPosition
  skillMentions?: SkillMention[]
}): string {
  clearPending()
  const token = crypto.randomUUID()
  pending = {
    token,
    text: input.text,
    files: input.attachments.map(toAttachmentFilePart),
    attachmentPreview: input.attachmentPreview,
    skillMentions: input.skillMentions,
    createdAt: Date.now(),
  }
  expiration = setTimeout(clearPending, MAX_AGE_MS)
  return token
}

export function consumePendingHomeMessage(
  token: string | null,
): Omit<PendingHomeMessage, 'token' | 'createdAt'> | null {
  if (!pending || pending.token !== token) return null
  const message = pending
  clearPending()
  if (Date.now() - message.createdAt > MAX_AGE_MS) return null
  return {
    text: message.text,
    files: message.files,
    ...(message.attachmentPreview
      ? { attachmentPreview: message.attachmentPreview }
      : {}),
    ...(message.skillMentions?.length
      ? { skillMentions: message.skillMentions }
      : {}),
  }
}

function clearPending(): void {
  pending = null
  if (expiration) clearTimeout(expiration)
  expiration = null
}
