import { describe, expect, it } from 'bun:test'
import { devAgentServerUrl } from './dev-agent-server'

describe('development agent server routing', () => {
  it('uses the configured Bun port only in development', () => {
    expect(devAgentServerUrl(true, '9105')).toBe('http://127.0.0.1:9105')
    expect(devAgentServerUrl(false, '9105')).toBeNull()
    expect(devAgentServerUrl(true, undefined)).toBeNull()
    expect(devAgentServerUrl(true, '')).toBeNull()
  })
  it('rejects invalid ports without selecting another service', () => {
    for (const port of [
      '0',
      '65536',
      '-1',
      '9105.5',
      'https://example.com',
      'invalid',
    ]) {
      expect(() => devAgentServerUrl(true, port)).toThrow(
        'BROWSEROS_SERVER_PORT',
      )
    }
  })
})
