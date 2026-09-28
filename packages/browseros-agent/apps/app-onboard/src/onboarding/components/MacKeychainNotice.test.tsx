import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  MacKeychainPermissionNote,
  MacKeychainPreview,
  MacKeychainReminder,
} from './MacKeychainNotice'

describe('MacKeychainPreview', () => {
  it('illustrates the native prompt without collecting credentials or adding controls', () => {
    const html = renderToStaticMarkup(<MacKeychainPreview />)
    expect(html).toContain('macOS 弹窗示例')
    expect(html).toContain('Chrome 安全存储')
    expect(html).toContain('始终允许')
    expect(html.indexOf('Always Allow')).toBeLessThan(html.indexOf('Deny'))
    expect(html).not.toMatch(/<(img|input|button)\b/)
    expect(html).not.toContain('tabindex')
  })

  it('explains that Allow applies to this import', () => {
    expect(renderToStaticMarkup(<MacKeychainPermissionNote />)).toContain(
      'Allow gives access for this import.',
    )
  })

  it('keeps the progress reminder conditional because prompt state is unknown', () => {
    const html = renderToStaticMarkup(<MacKeychainReminder />)
    expect(html).toContain('如果 macOS 发出提示')
    expect(html).toContain('Mac 登录密码')
    expect(html).toContain('允许')
    expect(html).not.toContain('始终允许')
  })
})
