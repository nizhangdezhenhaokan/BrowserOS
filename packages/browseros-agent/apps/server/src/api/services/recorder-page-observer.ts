import type { BrowserSession } from '@browseros/browser-core'
import {
  type BrowserOperation,
  type BrowserOperationInput,
  recordedFileName,
} from '@browseros/shared/schemas/recorded-replay'
import type { SkillRecorderLauncher } from './skill-recorder-launcher'

export class RecorderPageObserver {
  private page?: {
    tab: number
    windowId: number
    entryId?: number
    dispose: (() => void)[]
    session?: Awaited<
      ReturnType<BrowserSession['pages']['getSession']>
    >['session']
  }

  constructor(
    private readonly browser: BrowserSession,
    private readonly launcher: SkillRecorderLauncher,
  ) {}

  clear() {
    for (const dispose of this.page?.dispose ?? []) dispose()
    this.page = undefined
  }

  async watch(windowId: number, tab: number) {
    if (this.page?.tab === tab && this.page.windowId === windowId) return
    this.clear()
    const page: NonNullable<RecorderPageObserver['page']> = {
      tab,
      windowId,
      dispose: [],
    }
    this.page = page
    try {
      const pageId = (await this.browser.pages.resolveTabIds([tab])).get(tab)
      if (this.page !== page) return
      if (pageId === undefined) {
        this.clear()
        return
      }
      const info = this.browser.pages.getInfo(pageId)
      if (info?.windowId !== undefined && info.windowId !== windowId) {
        this.clear()
        return
      }
      const { session } = await this.browser.pages.getSession(pageId)
      if (this.page !== page) return
      page.session = session
      let dialogRecording: string | null = null
      let dialogType: NonNullable<BrowserOperation['details']>['dialog']
      const report = (
        recording: string | null,
        operation: BrowserOperation['operation'],
        details?: BrowserOperation['details'],
      ) => {
        if (!recording || this.page !== page) return
        void this.launcher
          .recordReplayAction(
            recording,
            { operation, tab, ...(details && { details }) },
            windowId,
          )
          .catch(() => undefined)
      }
      page.dispose.push(
        session.Page.on('javascriptDialogOpening', ({ type }) => {
          dialogRecording = this.launcher.activeReplaySessionFor(windowId)
          dialogType = type
        }),
        session.Page.on('javascriptDialogClosed', ({ result }) => {
          report(dialogRecording, result ? 'accept_dialog' : 'dismiss_dialog', {
            dialog: dialogType,
          })
          dialogRecording = null
        }),
        session.Page.on('downloadWillBegin', ({ suggestedFilename }) => {
          const fileName = recordedFileName(suggestedFilename)
          report(
            this.launcher.activeReplaySessionFor(windowId),
            'download_file',
            fileName ? { files: [fileName] } : undefined,
          )
        }),
      )
      await session.Page.enable()
      const history = await session.Page.getNavigationHistory()
      page.entryId ??= history.entries[history.currentIndex]?.id
    } catch {
      if (this.page === page) this.clear()
    }
  }

  async classify(
    windowId: number,
    event: BrowserOperationInput,
  ): Promise<BrowserOperation> {
    const { operation, ...details } = event
    const fallback = operation === 'history_traverse' ? 'navigate' : operation
    if (!['navigate', 'reload', 'history_traverse'].includes(operation))
      return { operation: fallback, ...details }
    const page = this.page
    if (
      !page?.session ||
      page.windowId !== windowId ||
      page.tab !== event.tab
    ) {
      void this.watch(windowId, event.tab)
      return { operation: fallback, ...details }
    }
    const history = await Promise.race([
      page.session.Page.getNavigationHistory().catch(() => null),
      Bun.sleep(500).then(() => null),
    ])
    if (!history) return { operation: fallback, ...details }
    const previous = history.entries.findIndex(({ id }) => id === page.entryId)
    page.entryId = history.entries[history.currentIndex]?.id
    if (
      operation === 'history_traverse' &&
      previous !== -1 &&
      previous !== history.currentIndex
    ) {
      return {
        operation: history.currentIndex < previous ? 'go_back' : 'go_forward',
        ...details,
      }
    }
    return { operation: fallback, ...details }
  }
}
