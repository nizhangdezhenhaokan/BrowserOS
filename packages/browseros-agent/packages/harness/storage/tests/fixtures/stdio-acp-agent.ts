/**
 * ACP 握手、会话、文本更新和取消骨架取自 DeepSeek 的 mock-acp-server.ts。
 * MIT License, Copyright (c) 2026 DeepSeek. 来源与适配见 vendor/deepseek-harness/UPSTREAM.json。
 */
import { appendFileSync, existsSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import {
  AgentSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type StopReason,
} from '@agentclientprotocol/sdk'

export const ACP_FIXTURE_ARGUMENT = '--harness-acp-fixture'
export const ACP_FIXTURE_SESSION = 'fixture-private-acp-session'
export const ACP_FIXTURE_STDERR = 'fixture-acp-stderr-only'

/** 独立子进程通过真实 stdio 发协议消息，旁证只写临时文件。 */
export async function runStdioAcpAgent(tracePath: string) {
  const mode = process.env.HARNESS_FIXTURE_ACP_MODE ?? 'complete'
  const note = (event: string, data?: unknown) =>
    appendFileSync(tracePath, `${JSON.stringify({ event, data })}\n`)
  const never = new Promise<never>(() => {})
  const prompted = Promise.withResolvers<{ stopReason: StopReason }>()
  const eof = Promise.withResolvers<void>()
  note('spawn', process.pid)
  process.stderr.write(`${ACP_FIXTURE_STDERR}\n`)
  process.stdin.once('end', () => {
    note('stdin-eof')
    eof.resolve()
  })
  const agent = new AgentSideConnection(
    (connection) => ({
      async initialize(request) {
        note('initialize', request)
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: false },
        }
      },
      async authenticate() {},
      async newSession(request) {
        note('session/new', request)
        if (mode === 'handshake-hang') await never
        return { sessionId: ACP_FIXTURE_SESSION }
      },
      async prompt(request) {
        note('session/prompt', request)
        if (mode === 'crash') process.exit(7)
        if (mode === 'oversized') {
          process.stdout.write('x'.repeat(70 * 1024))
          await never
        }
        const permission = await connection.requestPermission({
          sessionId: request.sessionId,
          toolCall: { toolCallId: 'fixture-tool', title: 'fixture approval' },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        })
        note('permission', permission)
        for (const block of request.prompt) {
          if (block.type !== 'text') continue
          await connection.sessionUpdate({
            sessionId:
              mode === 'wrong-session' ? 'other-session' : request.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: block },
          })
        }
        if (mode === 'prompt-hang') return prompted.promise
        return { stopReason: 'end_turn' }
      },
      async cancel({ sessionId }) {
        note('session/cancel', { sessionId })
        prompted.resolve({ stopReason: 'cancelled' })
      },
    }),
    ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
    ),
  )
  await eof.promise
  if (mode === 'prompt-hang') {
    // 发送 cancel 响应后仍保持原进程，等验收方完成非终态检查。
    while (!existsSync(`${tracePath}.release`)) await Bun.sleep(10)
  }
  await agent.closed
  note('exit')
}

if (import.meta.main && process.argv[2] === ACP_FIXTURE_ARGUMENT) {
  const path = process.argv[3]
  if (!path) throw new Error('缺少 ACP 夹具旁证路径')
  await runStdioAcpAgent(path)
}
