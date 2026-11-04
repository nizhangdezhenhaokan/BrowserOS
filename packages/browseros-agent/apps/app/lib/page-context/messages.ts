import { defineExtensionMessaging } from '@webext-core/messaging'
import type { CaptureResult } from './types'

const messaging = defineExtensionMessaging<{
  'localPageContext.capture'(data: {
    url: string
    ruleId: string
  }): CaptureResult
}>()

export const onPageCapture = messaging.onMessage
export const sendPageCapture = messaging.sendMessage
