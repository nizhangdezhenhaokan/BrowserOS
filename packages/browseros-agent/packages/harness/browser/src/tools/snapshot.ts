import { isDeepStrictEqual } from 'node:util'
import { wrapUntrusted } from '@browseros/browser-mcp/tools/trust-boundary'
import {
  activeToolDispatch,
  toolBoundaryRejection,
} from '@browseros/harness-core/tools/tool-executor'
import type {
  ToolImplementation,
  ToolRegistrationDefinition,
} from '@browseros/harness-core/tools/tool-registry'
import type {
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  BROWSER_SNAPSHOT_CAPABILITY,
  BROWSER_TAB_NAMESPACE,
  BrowserSnapshotUncertainError,
} from '../api'
import type { BrowserService } from '../service'

export const BROWSER_SNAPSHOT = 'snapshot'
export const snapshotDefinition = {
  toolName: BROWSER_SNAPSHOT,
  revision: '1',
  namespace: BROWSER_TAB_NAMESPACE,
  schemaVersion: 1,
  description: '获取本次委派获准页面的只读无障碍快照。无需指定页面。',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  outputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: { text: { type: 'string' } },
  },
  effects: ['read'],
  requiredCapabilities: [BROWSER_SNAPSHOT_CAPABILITY],
  timeoutMs: 30_000,
  concurrencyKey: null,
  idempotency: 'none',
} satisfies Omit<ToolRegistrationDefinition, 'ownerId' | 'scopeId'>

function snapshotPayload(text: string): ToolOutput {
  return {
    value: { text },
    modelContent: [{ type: 'text', text }],
    artifactIds: [],
    delegation: null,
    effects: { coverage: 'complete', resources: [] },
  }
}

/** 复核同一份已封装文本，不重取网页或重新生成不可信内容的随机边界。 */
export function matchesSnapshotOutput(output: ToolOutput) {
  const { value } = output
  return (
    !!value &&
    typeof value === 'object' &&
    'text' in value &&
    typeof value.text === 'string' &&
    isDeepStrictEqual(output, snapshotPayload(value.text))
  )
}

/** 传输正文和模型可见的封装结果都受原工具额度约束。 */
function snapshotOutput(snapshot: string, maxBytes: number) {
  if (typeof snapshot !== 'string' || Buffer.byteLength(snapshot) > maxBytes)
    throw new Error('Browser 后端证据无效或超过输出容量')
  return snapshotPayload(wrapUntrusted(snapshot, 'authorized-tab'))
}

function bounded(output: ToolOutput, limits: ToolInvocationIntent['limits']) {
  if (
    Buffer.byteLength(JSON.stringify(output)) > limits.maxResultBytes ||
    Buffer.byteLength(JSON.stringify(output.modelContent)) >
      limits.maxModelContentBytes
  )
    throw new Error('Browser 后端证据超过输出容量')
  return output
}

/** 工具没有目标参数。后端只消费原派发和当前作用域交集中的租约。 */
export function createSnapshotTool(
  service: BrowserService,
): ToolImplementation {
  return createLeasedReadTool(service, snapshotOutput, () => true)
}

/** 只允许由本地只读工具选择投影，原租约、派发证明和退出语义不变。 */
export function createLeasedReadTool(
  service: BrowserService,
  project: (snapshot: string, maxBytes: number) => ToolOutput,
  valid: () => boolean,
): ToolImplementation {
  return {
    reportsDispatch: true,
    async execute(intent, signal) {
      const proof = activeToolDispatch(intent)
      const { origin, context } = intent
      const denied = () =>
        toolBoundaryRejection(intent, {
          status: 'failed',
          dispatch: 'not-dispatched',
          output: null,
          error: { code: 'browser-tab-denied', message: 'Tab 派发授权已失效' },
        })
      if (
        !valid() ||
        !proof ||
        origin.source !== 'model' ||
        origin.lineage.type !== 'delegation'
      )
        throw denied()
      const lease = service.lease({
        hostEpoch: context.hostEpoch,
        principal: context.principal,
        execution: origin.turn,
        resourceScopeId: context.resources.scopeId,
      })
      const [resource] = intent.resources
      if (
        !lease ||
        intent.resources.length !== 1 ||
        resource?.namespace !== BROWSER_TAB_NAMESPACE ||
        resource.resourceId !== lease.grant.reference.resourceId
      )
        throw denied()
      let entered = false
      try {
        const maxBytes = Math.min(
          intent.limits.maxResultBytes,
          intent.limits.maxModelContentBytes,
        )
        const snapshot = await lease.snapshot(
          maxBytes,
          signal,
          async () => {
            if (!(await proof.revalidate())) throw denied()
          },
          {
            invocationId: intent.invocationId,
            expiresAt: proof.expiresAt,
            markEntered() {
              entered = true
              proof.markEntered()
            },
          },
          valid,
        )
        return bounded(project(snapshot, maxBytes), intent.limits)
      } catch (error) {
        // 取消也不能把丢失的原退出回执改写成确定结算。
        if (error instanceof BrowserSnapshotUncertainError)
          throw toolBoundaryRejection(intent, {
            status: 'indeterminate',
            dispatch: entered ? 'dispatched' : 'unknown',
            output: null,
            error: {
              code: 'browser-snapshot-exit-unconfirmed',
              message: '原 Tab 快照的退出未确认',
            },
          })
        if (signal.aborted || lease.lifetime.aborted)
          throw toolBoundaryRejection(intent, {
            status: 'cancelled',
            dispatch: entered ? 'dispatched' : 'not-dispatched',
            output: null,
            error: null,
          })
        if (!entered) throw denied()
        // 只读后端退出后才拒绝 Promise，原派发位置可以确认。
        throw toolBoundaryRejection(intent, {
          status: 'failed',
          dispatch: 'dispatched',
          output: null,
          error: {
            code: 'browser-snapshot-failed',
            message: 'Tab 快照失败或证据超过容量',
          },
        })
      }
    },
  }
}
