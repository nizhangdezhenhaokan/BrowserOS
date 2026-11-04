export type PageCaptureStatus =
  | 'loading'
  | 'unmatched'
  | 'capturing'
  | 'captured'
  | 'failed'
  | 'closed'

export type PageCaptureErrorCode =
  | 'CONTENT_UNAVAILABLE'
  | 'DOCUMENT_UNAVAILABLE'
  | 'DOCUMENT_CHANGED'
  | 'NOT_READY'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'TAB_CLOSED'
  | 'CAPTURE_FAILED'

export interface PageCaptureError {
  code: PageCaptureErrorCode
  message: string
}

/** Volatile extension memory only. Never use as a chat/browserContext object. */
export interface LocalPageContext {
  tabId: number
  windowId: number
  title: string
  url: string
  matchedRuleId?: string
  documentId?: string
  dom?: string
  capturedAt?: number
  status: PageCaptureStatus
  error?: PageCaptureError
}

export type PageContextSummary = Omit<LocalPageContext, 'dom'> & {
  domLength: number
}

export interface PageContextSnapshot {
  ownerTabId: number
  tabIds: number[]
  pages: PageContextSummary[]
}

export type CaptureResult =
  | { ok: true; url: string; title: string; dom: string; capturedAt: number }
  | { ok: false; error: PageCaptureError }

export const PAGE_CONTEXT_PORT = 'local-page-context.v1'
export const CAPTURE_TIMEOUT_MS = 15_000
export const MAX_CAPTURE_MESSAGE_BYTES = 32 * 1024 * 1024

export type PageContextCommand =
  | { type: 'open'; ownerTabId: number; tabIds?: number[] }
  | { type: 'bind'; tabIds: number[] }
  | { type: 'refresh' }
  | { type: 'snapshot' }
  | { type: 'read'; tabId: number; requestId: string }

export type PageContextEvent =
  | { type: 'snapshot'; snapshot: PageContextSnapshot }
  | { type: 'context'; requestId: string; context?: LocalPageContext }
  | { type: 'error'; message: string }
