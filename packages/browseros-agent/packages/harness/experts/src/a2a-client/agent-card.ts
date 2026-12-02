import { z } from 'zod'

/** 从旧 A2A 提取 wire 校验，在协议解码前校验实际类型。 */
const CommonSchema = z
  .object({
    name: z.string().trim().min(1),
    version: z.string().min(1),
    description: z.string(),
    capabilities: z
      .object({
        streaming: z.boolean().optional(),
        pushNotifications: z.boolean().optional(),
        extendedAgentCard: z.boolean().optional(),
        extensions: z
          .array(
            z
              .object({
                uri: z.string().min(1),
                required: z.boolean().optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
    defaultInputModes: z.array(z.string().min(1)),
    defaultOutputModes: z.array(z.string().min(1)),
    skills: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string().min(1),
          description: z.string(),
          tags: z.array(z.string()),
        })
        .passthrough(),
    ),
    securitySchemes: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional(),
  })
  .passthrough()
export const V1Schema = CommonSchema.extend({
  supportedInterfaces: z
    .array(
      z
        .object({
          url: z.url(),
          protocolBinding: z.string().min(1),
          protocolVersion: z.string().min(1),
          tenant: z.string().optional(),
        })
        .passthrough(),
    )
    .min(1),
})
export const LegacySchema = CommonSchema.extend({
  url: z.url(),
  protocolVersion: z.string().optional(),
  preferredTransport: z.string().optional(),
})

export class AgentCardError extends Error {}

/** 等待原 reader 取消完成后再释放；旧入口也使用同一读取器。 */
export async function readCardBytes(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
) {
  if (!response.body)
    throw new AgentCardError('Agent Card response has no body')
  const reader = response.body.getReader()
  let closing: Promise<void> | undefined
  const cancel = () => (closing ??= reader.cancel().catch(() => {}))
  const abort = () => {
    void cancel()
  }
  signal?.addEventListener('abort', abort, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    signal?.throwIfAborted()
    while (true) {
      const chunk = await reader.read()
      signal?.throwIfAborted()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes)
        throw new AgentCardError('Agent Card exceeds the size limit')
      chunks.push(chunk.value)
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    await cancel()
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
