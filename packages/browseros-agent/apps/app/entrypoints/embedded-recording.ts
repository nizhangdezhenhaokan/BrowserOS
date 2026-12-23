import type { ReplayMarkerKind } from '@/lib/messaging/runtime/runtimeMessages'
import { installPageRecorder } from '@/modules/skill-recorder/page-recorder'

declare const recorderGuestToken: string

export default defineUnlistedScript(() => {
  const message = <T>(data: object): Promise<T> =>
    chrome.runtime.sendMessage({
      type: 'embeddedRecorderGuest',
      timestamp: Date.now(),
      recorderGuestToken,
      ...data,
    })
  const page = installPageRecorder(
    {
      protectAccount: true,
      captureHiddenDocument: true,
      getSession: () => message({ action: 'session' }),
      submit: (session, event) =>
        message({ action: 'record', session, event, url: location.href }),
    },
    () => undefined,
  )
  Object.assign(globalThis, {
    browserosRecorder: {
      async command(
        id: string,
        action: 'refresh' | 'flush' | ReplayMarkerKind,
      ) {
        let accepted = true
        if (action === 'refresh') await page.refresh()
        else if (action === 'flush') await page.flush()
        else accepted = await page.mark(action)
        await message({ action: 'acknowledge', id, accepted }).catch(
          () => undefined,
        )
      },
    },
  })
})
