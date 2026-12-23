/** 记录普通浏览器标签页的用户操作。 */
import {
  onRuntimeMessage,
  RuntimeMessageType,
} from '@/lib/messaging/runtime/runtimeMessages'
import { sendServerMessage } from '@/lib/messaging/server/serverMessages'
import { installPageRecorder } from '@/modules/skill-recorder/page-recorder'

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  allFrames: true,
  runAt: 'document_start',
  main(ctx) {
    const page = installPageRecorder(
      {
        getSession: () => sendServerMessage('replayRecordingSession'),
        submit: (session, action) =>
          sendServerMessage('recordReplayAction', { session, action }),
      },
      (cleanup) => ctx.onInvalidated(cleanup),
    )
    ctx.onInvalidated(
      onRuntimeMessage(
        RuntimeMessageType.refreshRecordingSession,
        page.refresh,
      ),
    )
    ctx.onInvalidated(
      onRuntimeMessage(RuntimeMessageType.flushRecordingInput, async () => {
        await page.flush()
      }),
    )
    ctx.onInvalidated(
      onRuntimeMessage(RuntimeMessageType.markRecordingPage, ({ data }) =>
        page.mark(data),
      ),
    )
  },
})
