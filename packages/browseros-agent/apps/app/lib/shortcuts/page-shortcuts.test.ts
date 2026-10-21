import { describe, expect, it } from 'bun:test'
import { SHORTCUTS_LIST } from '@/lib/constants/shortcuts'
import { getPageShortcut } from './page-shortcuts'

function keyEvent(
  overrides: Partial<Parameters<typeof getPageShortcut>[0]> = {},
) {
  return {
    key: 'n',
    code: 'KeyN',
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 78,
    defaultPrevented: false,
    ...overrides,
  }
}

describe('page shortcuts', () => {
  it('recognizes the advertised commands and keeps native Alt+A separate', () => {
    expect(getPageShortcut(keyEvent())).toBe('new-conversation')
    expect(getPageShortcut(keyEvent({ key: 'h', code: 'KeyH' }))).toBe(
      'search-history',
    )
    expect(
      getPageShortcut(
        keyEvent({
          key: 'S',
          code: 'KeyS',
          altKey: false,
          ctrlKey: true,
          shiftKey: true,
        }),
      ),
    ).toBe('toggle-sidebar')
    expect(
      getPageShortcut(
        keyEvent({
          key: 'S',
          code: 'KeyS',
          altKey: false,
          metaKey: true,
          shiftKey: true,
        }),
      ),
    ).toBe('toggle-sidebar')
    expect(
      getPageShortcut(keyEvent({ key: 'a', code: 'KeyA' })),
    ).toBeUndefined()
    expect(SHORTCUTS_LIST.map((item) => item.key)).toEqual(['A', 'N', 'H', 'S'])
  })

  it('does not take over typing, browser shortcuts, AltGr, or extra modifiers', () => {
    for (const overrides of [
      { altKey: false },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { key: 'l', code: 'KeyL', altKey: false, ctrlKey: true },
      { key: 's', code: 'KeyS', altKey: false, ctrlKey: true, shiftKey: false },
      {
        key: 'S',
        code: 'KeyS',
        altKey: false,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
      },
    ])
      expect(getPageShortcut(keyEvent(overrides))).toBeUndefined()
  })

  it('leaves composition and handled events alone', () => {
    for (const overrides of [
      { isComposing: true },
      { keyCode: 229 },
      { key: 'Dead' },
      { key: 'Process' },
      { defaultPrevented: true },
    ])
      expect(getPageShortcut(keyEvent(overrides))).toBeUndefined()
  })

  it('accepts physical keys on another keyboard layout and key-only events', () => {
    expect(getPageShortcut(keyEvent({ key: 'т' }))).toBe('new-conversation')
    expect(getPageShortcut(keyEvent({ code: '' }))).toBe('new-conversation')
  })
})
