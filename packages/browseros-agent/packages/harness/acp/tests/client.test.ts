import { expect, test } from 'bun:test'
import { acpPrompt } from '../src/client'
import { ACP_MAX_FRAME_BYTES, boundedAcpStdio } from '../src/stdio'

const encoder = new TextEncoder()

function stdio(chunks: Uint8Array[]) {
  return boundedAcpStdio(
    {
      stdin: new WritableStream(),
      stdout: new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        },
      }),
    },
    () => true,
  )
}

/** 验证字节上限位于 SDK 解码之前，分片和 Unicode 不改写原内容。 */
test('用原 SDK 解析跨块的合法帧', async () => {
  const response = {
    jsonrpc: '2.0' as const,
    id: 1,
    result: { text: '文本🙂' },
  }
  const bytes = encoder.encode(`${JSON.stringify(response)}\n`)
  const reader = stdio([
    bytes.slice(0, bytes.length - 7),
    bytes.slice(bytes.length - 7),
  ]).readable.getReader()
  expect(await reader.read()).toEqual({ done: false, value: response })
  expect((await reader.read()).done).toBe(true)
})

test.each([
  [
    '无换行跨块超限',
    [new Uint8Array(ACP_MAX_FRAME_BYTES), encoder.encode('x')],
    '帧超限',
  ],
  ['半帧后 EOF', [encoder.encode('{"jsonrpc":"2.0"')], '帧未结束'],
] as const)('%s 在解码前终止', async (_name, chunks, error) => {
  const reader = stdio([...chunks]).readable.getReader()
  await expect(reader.read()).rejects.toThrow(error)
})

test('输入按编码后的 JSON 字节预算检查，保留全部文本项目及顺序', () => {
  const items = [
    { type: 'text', text: ' A' },
    { type: 'text', text: ' B🙂' },
  ] as const
  expect(acpPrompt(items)).toEqual([...items])
  expect(acpPrompt([{ type: 'text', text: '🙂'.repeat(20_000) }])).toBeNull()
})

test('SDK 已排队的写入在真实 stdin 边界仍能撤销', async () => {
  let writes = 0
  const stream = boundedAcpStdio(
    {
      stdin: new WritableStream({
        write() {
          writes += 1
        },
      }),
      stdout: new ReadableStream({
        start(controller) {
          controller.close()
        },
      }),
    },
    () => false,
  )
  const writer = stream.writable.getWriter()
  await expect(
    writer.write({ jsonrpc: '2.0', method: 'session/prompt', id: 1 }),
  ).rejects.toThrow('原授权已失效')
  expect(writes).toBe(0)
})
