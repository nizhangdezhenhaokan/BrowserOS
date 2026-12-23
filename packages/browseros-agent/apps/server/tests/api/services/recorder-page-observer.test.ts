import { expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { BrowserSession } from '@browseros/browser-core'
import type { BrowserOperation } from '@browseros/shared/schemas/recorded-replay'
import { RecorderPageObserver } from '../../../src/api/services/recorder-page-observer'
import type { SkillRecorderLauncher } from '../../../src/api/services/skill-recorder-launcher'

it('用历史记录 ID 判断前进后退，只报告录制期间的原生网页事件', async () => {
  const events = new EventEmitter()
  let index = 1
  let recording: string | null = 'active'
  const reported: BrowserOperation[] = []
  const browser = {
    pages: {
      resolveTabIds: async () => new Map([[9, 1]]),
      getInfo: () => ({ windowId: 2 }),
      getSession: async () => ({
        session: {
          Page: {
            enable: async () => {},
            getNavigationHistory: async () => ({
              entries: [{ id: 10 }, { id: 11 }],
              currentIndex: index,
            }),
            on: (type: string, handler: (...args: unknown[]) => void) => {
              events.on(type, handler)
              return () => events.off(type, handler)
            },
          },
        },
      }),
    },
  }
  const launcher = {
    activeReplaySessionFor: () => recording,
    recordReplayAction: async (session: string, event: BrowserOperation) => {
      if (session === recording) reported.push(event)
      return true
    },
  }
  const observer = new RecorderPageObserver(
    browser as unknown as BrowserSession,
    launcher as unknown as SkillRecorderLauncher,
  )
  await observer.watch(2, 9)
  const traverse = { tab: 9, operation: 'history_traverse' as const }
  index = 0
  expect((await observer.classify(2, traverse)).operation).toBe('go_back')
  index = 1
  expect((await observer.classify(2, traverse)).operation).toBe('go_forward')
  events.emit('javascriptDialogOpening', {
    type: 'confirm',
    message: 'private',
  })
  events.emit('javascriptDialogClosed', { result: true })
  events.emit('javascriptDialogOpening', { type: 'prompt', message: 'private' })
  events.emit('javascriptDialogClosed', { result: false })
  events.emit('downloadWillBegin', {
    suggestedFilename: 'nested/Excel_Statement.xlsx',
  })
  recording = null
  events.emit('javascriptDialogOpening', { type: 'alert' })
  events.emit('downloadWillBegin', { suggestedFilename: 'paused.txt' })
  recording = 'resumed'
  events.emit('javascriptDialogClosed', { result: true })
  observer.clear()
  events.emit('downloadWillBegin')
  expect(reported).toEqual([
    { tab: 9, operation: 'accept_dialog', details: { dialog: 'confirm' } },
    { tab: 9, operation: 'dismiss_dialog', details: { dialog: 'prompt' } },
    {
      tab: 9,
      operation: 'download_file',
      details: { files: ['Excel_Statement.xlsx'] },
    },
  ])
})
