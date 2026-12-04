/** 按字节切分，完整帧才解码，避免跨块 UTF-8 损坏。 */
export class JsonlFramer {
  readonly #pending: Uint8Array
  readonly #decoder = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  })
  #length = 0

  constructor(maxFrameBytes: number) {
    if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1)
      throw new RangeError('JSONL byte limit must be a positive safe integer')
    this.#pending = new Uint8Array(maxFrameBytes)
  }

  /** 逐帧交给消费者，单块内多条消息也遵循下游背压。 */
  *push(chunk: Uint8Array): Generator<string> {
    for (let start = 0; start < chunk.length; ) {
      const newline = chunk.indexOf(0x0a, start)
      const end = newline === -1 ? chunk.length : newline
      const size = end - start
      if (size > this.#pending.length - this.#length)
        throw new Error('JSONL frame exceeds byte limit')
      this.#pending.set(chunk.subarray(start, end), this.#length)
      this.#length += size
      if (newline === -1) return
      const line = this.#decoder.decode(this.#pending.subarray(0, this.#length))
      this.#length = 0
      start = end + 1
      yield line
    }
  }

  /** 半帧 EOF 属于传输失败，不派发最后一段。 */
  finish(): void {
    if (this.#length !== 0) throw new Error('Incomplete JSONL frame at EOF')
  }
}
