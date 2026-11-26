/** WebSocket 下行分片只承载一条序列化 JSON。所有分片共享原 RPC 或事件身份。 */
const terminator = '\n'

/** 短消息保持文本格式，长消息发送有序二进制 UTF-8 分片，最后用单字节文本换行封口。 */
export function* websocketFrames(
  text: string,
  maxBytes: number,
): Generator<string | Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError('WebSocket 帧上限无效')
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= maxBytes) {
    yield text
    return
  }
  for (let start = 0; start < bytes.length; start += maxBytes)
    yield bytes.subarray(start, start + maxBytes)
  yield terminator
}

/** 客户端设置 socket.binaryType = 'arraybuffer'，每次连接建立独立解码器。
 * 返回 null 时继续收帧。只在完整 JSON 通过协议校验并应用后推进持久游标。 */
export function createWebSocketMessageDecoder(maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError('WebSocket 重组上限无效')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const pieces: string[] = []
  let size = 0
  return (frame: string | ArrayBuffer): string | null => {
    if (typeof frame !== 'string') {
      if (!frame.byteLength || frame.byteLength > maxBytes - size)
        throw new Error('WebSocket 分片长度无效')
      size += frame.byteLength
      pieces.push(decoder.decode(frame, { stream: true }))
      return null
    }
    if (!size && frame !== terminator) {
      if (new TextEncoder().encode(frame).length > maxBytes)
        throw new Error('WebSocket 消息超限')
      return frame
    }
    if (!size || frame !== terminator)
      throw new Error('WebSocket 分片缺少完整边界')
    pieces.push(decoder.decode())
    const text = pieces.join('')
    pieces.length = 0
    size = 0
    return text
  }
}
