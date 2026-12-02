import {
  AGENT_METHODS,
  ClientSideConnection,
  type ContentBlock,
  PROTOCOL_VERSION,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import type { DriverTurnInput } from '@browseros/harness-core-api/execution-driver'
import type { StdioProcess } from '@browseros/harness-subprocess/api'
import { ACP_MAX_FRAME_BYTES, boundedAcpStdio } from './stdio'

export type AcpOutcome =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'cancelled' | 'interrupted' }
  | { readonly status: 'failed'; readonly code: string }

/** Turn 输入当前全是文本，按原序映射为 ACP 内容块。 */
export function acpPrompt(
  input: DriverTurnInput['input'],
): ContentBlock[] | null {
  const blocks = input.map(({ text }) => ({ type: 'text' as const, text }))
  // 为固定 envelope 和受限 session ID 预留空间。
  return Buffer.byteLength(JSON.stringify(blocks)) <= ACP_MAX_FRAME_BYTES - 4096
    ? blocks
    : null
}

/** 仅提取 ACP 助手消息的文本。取自 DeepSeek subagent-acp 的 acpContentText。 */
export function acpContentText(content: ContentBlock): string {
  return content.type === 'text' ? content.text : ''
}

function stopOutcome(reason: string, text: string): AcpOutcome {
  if (reason === 'end_turn') return { status: 'completed', text }
  if (reason === 'cancelled') return { status: 'cancelled' }
  return { status: 'failed', code: 'acp-stop-reason' }
}

/** 进程在会话建立失败、取消和成功路径上都由同一个关闭屏障回收。 */
export async function promptAcp(
  process: StdioProcess,
  prompt: ContentBlock[],
  maxTextLength: number,
  onText: (text: string) => Promise<void>,
): Promise<AcpOutcome> {
  let connection: ClientSideConnection | undefined
  let sessionId: string | undefined
  let submitted = false
  let acceptingUpdates = true
  let closing: Promise<unknown> | undefined
  let faulty = false
  let pending = 0
  let updates = Promise.resolve()
  const parts: string[] = []
  let textLength = 0

  function authorizeWrite(frame: Uint8Array) {
    if (process.authorized()) return true
    if (!process.signal.aborted || !submitted || !sessionId) return false
    // SDK 排队期间也可能已经撤权。只有原会话的取消通知可越过该边界。
    const message = JSON.parse(Buffer.from(frame).toString('utf8'))
    return (
      message?.method === AGENT_METHODS.session_cancel &&
      message.id === undefined &&
      message.params?.sessionId === sessionId
    )
  }

  function close(cancel: boolean) {
    closing ??= (async () => {
      if (
        cancel &&
        connection &&
        sessionId &&
        submitted &&
        !connection.signal.aborted
      )
        await Promise.race([
          connection.cancel({ sessionId }).catch(() => {}),
          process.finished,
        ])
      await process.close()
    })()
    void closing.catch(() => {})
    return closing
  }

  function onAbort() {
    void close(true)
  }

  function failProgress() {
    faulty = true
    void close(false)
  }

  function sessionUpdate(params: SessionNotification): Promise<void> {
    if (!acceptingUpdates || process.signal.aborted || faulty)
      return Promise.resolve()
    if (params.update.sessionUpdate !== 'agent_message_chunk')
      return Promise.resolve()
    const text = acpContentText(params.update.content)
    if (
      !sessionId ||
      params.sessionId !== sessionId ||
      !submitted ||
      pending >= 32 ||
      textLength + text.length > maxTextLength
    ) {
      failProgress()
      return Promise.resolve()
    }
    if (!text) return Promise.resolve()
    pending += 1
    textLength += text.length
    parts.push(text)
    updates = updates
      .then(() => onText(text))
      .catch(failProgress)
      .finally(() => {
        pending -= 1
      })
    return updates
  }

  try {
    connection = new ClientSideConnection(
      () => ({
        sessionUpdate,
        // 本片没有审批桥，Agent 不取得文件、终端或 MCP 客户端能力。
        async requestPermission() {
          return { outcome: { outcome: 'cancelled' } }
        },
      }),
      boundedAcpStdio(process, authorizeWrite),
    )
    process.signal.addEventListener('abort', onAbort, { once: true })
    if (process.signal.aborted) onAbort()
    if (!(await process.started) || !process.authorized())
      throw new Error('ACP 启动不可用')
    const initialized = await connection.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    })
    if (
      initialized.protocolVersion !== PROTOCOL_VERSION ||
      !process.authorized()
    )
      throw new Error('ACP 协议版本或授权无效')
    const remote = await connection.newSession({
      cwd: process.cwd,
      mcpServers: [],
    })
    if (
      !remote.sessionId ||
      Buffer.byteLength(JSON.stringify(remote.sessionId)) > 2048 ||
      !process.authorized()
    )
      throw new Error('ACP 会话或授权无效')
    sessionId = remote.sessionId
    // 写入开始后即视为可能已提交，断管及结果未知均不再发送。
    submitted = true
    const result = await connection.prompt({ sessionId, prompt })
    acceptingUpdates = false
    await updates
    if (process.signal.aborted) return { status: 'cancelled' }
    if (faulty) return { status: 'interrupted' }
    return stopOutcome(result.stopReason, parts.join(''))
  } catch {
    if (process.signal.aborted) return { status: 'cancelled' }
    return submitted
      ? { status: 'interrupted' }
      : { status: 'failed', code: 'acp-start-failed' }
  } finally {
    acceptingUpdates = false
    process.signal.removeEventListener('abort', onAbort)
    await close(false)
    await connection?.closed
    await updates
  }
}
