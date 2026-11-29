import type {
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import { WorkspaceReadError, type WorkspaceReadService } from '../api'

const toolName = 'workspace_read_text'
const effects = ['read'] as const

/** 文件工具只接受路径。真实工作区引用来自 Executor 的可信执行上下文。 */
export function createWorkspaceReadTool(
  service: Pick<WorkspaceReadService, 'readText'>,
  reportRejection: (
    intent: ToolInvocationIntent,
    outcome: Extract<ToolInvocationOutcome, { status: 'failed' | 'cancelled' }>,
  ) => Error,
) {
  return Object.freeze({
    toolName,
    description: '读取当前工作区的有界 UTF-8 文本，请提供相对路径。',
    effects,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: { path: { type: 'string' } },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'bytes'],
      properties: {
        text: { type: 'string' },
        bytes: { type: 'integer' },
      },
    },
    resolveAction(context: ToolInvocationIntent['context']) {
      const workspace = context.resources.workspace
      return workspace ? { effects, resources: [workspace] } : undefined
    },
    async execute(
      intent: ToolInvocationIntent,
      signal: AbortSignal,
    ): Promise<ToolOutput> {
      const args = intent.arguments
      const result =
        args &&
        typeof args === 'object' &&
        'path' in args &&
        typeof args.path === 'string'
          ? await service.readText(intent, args.path, signal)
          : ({ status: 'rejected', reason: 'outside-workspace' } as const)
      if (result.status === 'rejected') {
        // 文件服务已完成原操作，向账本报告确定结果并丢弃原内容。
        throw reportRejection(
          intent,
          result.reason === 'cancelled'
            ? {
                status: 'cancelled',
                dispatch: 'dispatched',
                output: null,
                error: null,
              }
            : {
                status: 'failed',
                dispatch: 'dispatched',
                output: null,
                error: {
                  code: `workspace-read-${result.reason}`,
                  message: new WorkspaceReadError(result.reason).message,
                },
              },
        )
      }
      return {
        value: { text: result.text, bytes: result.bytes },
        modelContent: [{ type: 'text', text: result.text }],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'complete', resources: [] },
      }
    },
  })
}
