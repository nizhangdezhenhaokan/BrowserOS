/** 传输分片独立于 JSON、UTF-8 字符和持久游标边界。 */
import { expect, test } from 'bun:test'
import {
  createWebSocketMessageDecoder,
  websocketFrames,
} from '../../src/rpc/websocket-framing'

test('每片最多一个字节也能还原跨帧 Unicode，下一条短消息独立解析', () => {
  const message = JSON.stringify({ text: '中😀\n"\\' })
  const bytes = new TextEncoder().encode(message)
  const read = createWebSocketMessageDecoder(bytes.length)
  const frames = [...websocketFrames(message, 1)]
  const results = frames.map((frame) => {
    if (typeof frame === 'string') return read(frame)
    expect(frame.byteLength).toBe(1)
    return read(Uint8Array.from(frame).buffer)
  })
  expect(results.filter((value) => value !== null)).toEqual([message])
  expect([...websocketFrames('{}', 2)]).toEqual(['{}'])
  expect(read('{}')).toBe('{}')
})

test('超出重组预算、分片交错或截断 UTF-8 均明确失败', () => {
  const decode = createWebSocketMessageDecoder(2)
  expect(decode(new Uint8Array([0xe4]).buffer)).toBeNull()
  expect(() => decode(new Uint8Array(2).buffer)).toThrow()
  expect(() => decode('{}')).toThrow()
  expect(() => decode('\n')).toThrow()
  expect(() => createWebSocketMessageDecoder(2)('😀')).toThrow()
})
