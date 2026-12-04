import { expect, test } from 'bun:test'
import { JsonlFramer } from '../src/rpc/jsonl-framing'

const bytes = (text: string) => new TextEncoder().encode(text)

test('按字节拼接跨块 UTF-8，并按序读取同块多帧', () => {
  const framer = new JsonlFramer(16)
  const input = bytes('{"id":"中"}\n{}\n')
  expect([...framer.push(input.subarray(0, 8))]).toEqual([])
  expect([...framer.push(input.subarray(8))]).toEqual(['{"id":"中"}', '{}'])
  expect(() => framer.finish()).not.toThrow()
})

test('字节限额包含所有块，在累积前检查', () => {
  const framer = new JsonlFramer(3)
  expect([...framer.push(bytes('中\n'))]).toEqual(['中'])
  expect([...framer.push(bytes('12'))]).toEqual([])
  expect(() => [...framer.push(bytes('34\n'))]).toThrow('byte limit')
})

test('半帧 EOF 失败，非法 UTF-8 不使用替换字符', () => {
  const partial = new JsonlFramer(16)
  expect([...partial.push(bytes('{}'))]).toEqual([])
  expect(() => partial.finish()).toThrow('Incomplete')
  const invalid = new JsonlFramer(16)
  expect(() => [...invalid.push(Uint8Array.of(0xe4, 0x0a))]).toThrow(TypeError)
})
