/** 从 DeepSeek Harness 提取 SSE 分帧和终止标记，持有缓冲及管道的退出屏障。 */
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { DeepSeekFailure } from './error'

export const DONE = '[DONE]'

export async function* parseSse(
  stream: ReadableStream<Uint8Array>,
  maxStreamBytes: number,
  onComment: () => void,
  stopTransport: () => void,
): AsyncGenerator<string> {
  let remaining = maxStreamBytes
  const limited = new TransformStream<Uint8Array, BufferSource>({
    transform(chunk, output) {
      remaining -= chunk.byteLength
      if (remaining < 0) throw new DeepSeekFailure('deepseek-capacity')
      const { buffer, byteOffset, byteLength } = chunk
      output.enqueue(
        buffer instanceof ArrayBuffer
          ? new Uint8Array(buffer, byteOffset, byteLength)
          : new Uint8Array(chunk),
      )
    },
  })
  const decoder = new TextDecoderStream('utf-8', { fatal: true })
  const events = new EventSourceParserStream({
    maxBufferSize: maxStreamBytes,
    onComment,
  })
  const closed = Promise.allSettled([
    stream.pipeTo(limited.writable),
    limited.readable.pipeTo(decoder.writable),
    decoder.readable.pipeTo(events.writable),
  ])
  const reader = events.readable.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new DeepSeekFailure('deepseek-truncated')
      const { data } = value
      yield data
      if (data === DONE) return
    }
  } finally {
    // [DONE] 可以先于 TCP 结束。中止本次 fetch，并等待各段管道实际退出。
    const cancelled = reader.cancel()
    stopTransport()
    await Promise.allSettled([cancelled, closed])
    reader.releaseLock()
  }
}
