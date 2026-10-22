import { describe, expect, it } from 'bun:test'
import {
  DEFAULT_CARD_PATH,
  registrationInput,
  resolveCardPath,
} from './a2a-registration'

const form = {
  name: '',
  baseUrl: 'https://expert.example.com',
  token: '',
  clearCredentials: false,
  legacy: false,
  origins: '',
}
describe('A2A registration form', () => {
  it('discovers service URLs and full Agent Card URLs including query strings', () => {
    expect(registrationInput(form).cardPath).toBe(DEFAULT_CARD_PATH)
    expect(
      registrationInput({
        ...form,
        baseUrl: 'https://expert.example.com/cards/expert.json?version=1',
      }).cardPath,
    ).toBe('')
    expect(resolveCardPath('https://expert.example.com', '/custom/card')).toBe(
      '/custom/card',
    )
    expect(resolveCardPath('https://expert.example.com/card', '')).toBe('')
  })
  it('keeps saved authentication when the token is blank and clears it only explicitly', () => {
    expect(registrationInput(form).headers).toBeUndefined()
    expect(
      registrationInput({ ...form, clearCredentials: true }).headers,
    ).toEqual({})
    expect(
      registrationInput({ ...form, token: ' Bearer secret ' }).headers,
    ).toEqual({ Authorization: 'Bearer secret' })
  })
  it('keeps omitted connection defaults on name-only edits so existing tasks stay usable', () => {
    const input = registrationInput(
      { ...form, name: 'Renamed' },
      { baseUrl: form.baseUrl },
    )
    const body = JSON.parse(JSON.stringify(input))
    expect(body).toEqual({ baseUrl: form.baseUrl, name: 'Renamed' })
    expect(
      registrationInput(
        { ...form, cardPath: '/custom/card', legacy: true },
        { baseUrl: form.baseUrl },
      ),
    ).toMatchObject({ cardPath: '/custom/card', legacyCompat: true })
  })
  it('trims inputs and keeps compatibility opt-in', () => {
    expect(
      registrationInput({
        ...form,
        name: ' 专家 ',
        baseUrl: ' https://expert.example.com ',
        origins:
          'https://api.expert.example.com, , https://cdn.expert.example.com',
      }),
    ).toMatchObject({
      name: '专家',
      baseUrl: 'https://expert.example.com',
      legacyCompat: false,
      allowedOrigins: [
        'https://api.expert.example.com',
        'https://cdn.expert.example.com',
      ],
    })
  })
  it('rejects incomplete and non-HTTP URLs before attempting registration', () => {
    for (const baseUrl of [
      'expert.example.com',
      'file:///test.json',
      'javascript:alert(1)',
    ]) {
      expect(() => registrationInput({ ...form, baseUrl })).toThrow()
    }
  })
})
