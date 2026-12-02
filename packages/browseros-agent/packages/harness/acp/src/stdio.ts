import { ndJsonStream } from '@agentclientprotocol/sdk'
import type { LocalStdioProcess } from '@browseros/harness-subprocess/api'

export const ACP_MAX_FRAME_BYTES = 64 * 1024
const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const MAX_STDOUT_FRAMES = 1024

/** SDK 保留 NDJSON 与 JSON-RPC 所有权，先在字节层收紧跨块帧和整轮输出。 */
export function boundedAcpStdio(
  { stdin, stdout }: Pick<LocalStdioProcess, 'stdin' | 'stdout'>,
  authorizeWrite: (frame: Uint8Array) => boolean,
) {
  let lineBytes = 0
  let bytes = 0
  let frames = 0
  const input = stdout.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        if (bytes > MAX_STDOUT_BYTES) throw new Error('ACP stdout 超出本轮容量')
        for (const byte of chunk) {
          if (byte === 10) {
            lineBytes = 0
            frames += 1
            if (frames > MAX_STDOUT_FRAMES)
              throw new Error('ACP stdout 帧数超限')
          } else {
            lineBytes += 1
            if (lineBytes > ACP_MAX_FRAME_BYTES)
              throw new Error('ACP stdout 帧超限')
          }
        }
        controller.enqueue(chunk)
      },
      flush() {
        if (lineBytes !== 0) throw new Error('ACP stdout 帧未结束')
      },
    }),
  )
  const output = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (chunk.byteLength > ACP_MAX_FRAME_BYTES + 1)
        throw new Error('ACP stdin 帧超限')
      const writer = stdin.getWriter()
      try {
        if (!authorizeWrite(chunk)) throw new Error('ACP stdin 原授权已失效')
        await writer.write(chunk)
      } finally {
        writer.releaseLock()
      }
    },
  })
  return ndJsonStream(output, input)
}
