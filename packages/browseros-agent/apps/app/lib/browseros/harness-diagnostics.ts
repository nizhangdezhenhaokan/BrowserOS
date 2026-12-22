import type { InspectionReader } from '@browseros/harness-client-ui/diagnostics'
import {
  type InspectionTarget,
  InspectionTargetSchema,
} from '@browseros/harness-protocol/app/inspection'
import { readArtifact } from './harness-artifact'
import type { HarnessReceiptBinding } from './harness-session-receipt'
import type { TaskClient } from './harness-task-actions'

function same(original: InspectionTarget, actual: InspectionTarget) {
  if (
    original.threadId !== actual.threadId ||
    (original.throughSeq !== undefined &&
      actual.throughSeq !== original.throughSeq) ||
    original.execution?.turnId !== actual.execution?.turnId ||
    original.execution?.acceptedSeq !== actual.execution?.acceptedSeq
  )
    throw Error('原会话、执行或水位变化')
}
/** 只借用本面板当前签名连接。关闭或换代后不在新连接上重放任何导出或下载。 */
export function bindDiagnostics(
  client: TaskClient,
  binding: HarnessReceiptBinding,
  connected: AbortSignal,
): InspectionReader {
  async function run<T>(
    input: InspectionTarget,
    lifetime: AbortSignal,
    read: (target: InspectionTarget, signal: AbortSignal) => Promise<T>,
  ) {
    const signal = AbortSignal.any([
      connected,
      lifetime,
      AbortSignal.timeout(15000),
    ])
    signal.throwIfAborted()
    const result = await read(InspectionTargetSchema.parse(input), signal)
    signal.throwIfAborted()
    return result
  }
  return {
    connected,
    async access(input, lifetime) {
      return run(input, lifetime, async (target, signal) => {
        const response = await client.request('diagnostics/access', target, {
          signal,
        })
        same(target, response)
        return response
      })
    },
    async diagnostics(input, lifetime) {
      return run(input, lifetime, async ({ threadId, execution }, signal) => {
        const response = await client.request(
          'diagnostics/read',
          { threadId, ...(execution && { execution }) },
          { signal },
        )
        if (
          response.threadId !== threadId ||
          response.entries.some(
            (entry) => execution && entry.turnId !== execution.turnId,
          )
        )
          throw Error('诊断目标不匹配')
        return response
      })
    },
    context(input, lifetime) {
      return run(input, lifetime, async (target, signal) => {
        const value = await client.request('context/read', target, { signal })
        same(target, value)
        return value
      })
    },
    create(input, kind, lifetime) {
      return run(
        input,
        lifetime,
        async ({ threadId, throughSeq, execution }, signal) => {
          if (kind === 'thread-diagnostics') {
            const { artifact } = await client.request(
              'diagnostics/export',
              { threadId, ...(execution && { execution }) },
              { signal },
            )
            return artifact
          }
          if (throughSeq === undefined || execution)
            throw Error('缺少固定会话水位')
          const response = await client.request(
            'rollout/export',
            { threadId, throughSeq },
            { signal },
          )
          if (response.throughSeq !== throughSeq) throw Error('会话前缀不匹配')
          return response.artifact
        },
      )
    },
    release({ threadId }, { artifactId }) {
      if (connected.aborted) return
      // 仅本连接一次释放，不重连、不重试。已经断开的连接由 Host 统一释放。
      void client
        .request(
          'artifact/release',
          { threadId, artifactId },
          { signal: AbortSignal.any([connected, AbortSignal.timeout(3000)]) },
        )
        .catch(() => {})
    },
    download(input, artifact, lifetime, progress) {
      return run(input, lifetime, (target, signal) =>
        readArtifact(
          client,
          binding.profileId,
          target,
          artifact,
          signal,
          progress,
        ),
      )
    },
  }
}
