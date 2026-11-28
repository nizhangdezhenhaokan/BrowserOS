/** 只物化固定关联字段。消息、URL、异常正文和额外属性都不交给 exporter。 */
import { createHash } from 'node:crypto'
import type {
  DiagnosticRecord,
  MetricSample,
  ObservationOperation,
} from '@browseros/harness-core-api/ports/observability'
import { DriverKindSchema } from '@browseros/harness-protocol/app/capabilities'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { z } from 'zod'

const operations = z.enum([
  'host/start',
  'host/shutdown',
  'turn/admit',
  'turn/execute',
  'turn/cancel',
  'turn/commit',
  'context/assemble',
  'context/compact',
  'model/prepare',
  'model/request',
  'tool/prepare',
  'tool/policy',
  'tool/approval',
  'tool/dispatch',
  'tool/commit',
  'native/request',
  'remote/wait',
  'events/deliver',
  'persistence/read',
  'persistence/write',
  'observer/export',
] satisfies ObservationOperation[])
const level = z.enum(['debug', 'info', 'warn', 'error'])
const outcome = z.enum(['ok', 'error', 'cancelled', 'indeterminate'])
const states = new Set([
  'created',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'requested',
  'faulted',
  'dispatched',
  'succeeded',
  'denied',
  'indeterminate',
  'unconfirmed',
])
const count = z.int().nonnegative()
const positive = z.int().positive()
// ID 来自已认证的执行边界。限制长度及字符集，拒绝路径、控制符及任意正文。
const id = z
  .string()
  .min(1)
  .max(160)
  .pipe(z.string().regex(/^[A-Za-z0-9_.:@-]+$/))
const principal = z.object({ profileId: id, subjectId: id })
const execution = z.object({ threadId: id, turnId: id, agentInstanceId: id })
const lineage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('root') }),
  z.object({
    type: z.literal('delegation'),
    delegationId: id,
    parentThreadId: id,
    parentTurnId: id,
    parentItemId: id,
    parentInvocationId: id,
  }),
])
const step = z.object({ type: z.literal('step'), step: positive })
const call = z.object({
  modelRequestId: id,
  attempt: positive,
  purpose: z.discriminatedUnion('type', [
    step,
    z.object({ type: z.literal('compaction') }),
  ]),
})
const origin = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('tool-task'),
    turn: execution,
    lineage,
    itemId: id,
  }),
  z.object({
    source: z.literal('model'),
    turn: execution,
    lineage,
    itemId: id,
    call: call.extend({ purpose: step }),
    // Provider 可自选提议 ID，只保留配对摘要。实际 invocationId 由 Core 分配。
    modelCallId: z
      .string()
      .min(1)
      .max(256)
      .transform(
        (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`,
      ),
  }),
  z.object({ source: z.literal('external-mcp'), clientId: id, auditId: id }),
])
const common = {
  hostEpoch: id,
  span: z
    .object({
      traceId: z
        .string()
        .length(32)
        .pipe(z.string().regex(/^(?!0+$)[0-9a-f]+$/)),
      spanId: z
        .string()
        .length(16)
        .pipe(z.string().regex(/^(?!0+$)[0-9a-f]+$/)),
      sampled: z.boolean(),
    })
    .nullable(),
}
const turn = { ...common, principal, execution, lineage }
const context = z.discriminatedUnion('scope', [
  z.object({ ...common, scope: z.literal('host') }),
  z.object({ ...common, scope: z.literal('profile'), principal }),
  z.object({ ...common, scope: z.literal('thread'), principal, threadId: id }),
  z.object({ ...turn, scope: z.literal('turn') }),
  z.object({ ...turn, scope: z.literal('model'), call }),
  z.object({
    ...common,
    scope: z.literal('tool'),
    principal,
    invocationId: id,
    origin,
  }),
])
const eventReference = z.object({
  schemaVersion: z.literal(HARNESS_EVENT_SCHEMA_VERSION),
  eventId: id,
  profileId: id,
  threadId: id,
  seq: positive,
})

export function diagnosticRecord(input: DiagnosticRecord): DiagnosticRecord {
  const operation = operations.parse(input.operation)
  const captured = context.parse(input.context)
  const event = eventReference.nullable().parse(input.event)
  if (event) {
    const threadId =
      captured.scope === 'thread'
        ? captured.threadId
        : captured.scope === 'model' || captured.scope === 'turn'
          ? captured.execution.threadId
          : captured.scope === 'tool' &&
              captured.origin.source !== 'external-mcp'
            ? captured.origin.turn.threadId
            : null
    if (
      captured.scope === 'host' ||
      captured.principal.profileId !== event.profileId ||
      threadId !== event.threadId
    )
      throw new Error('诊断事件与执行范围不一致')
  }
  const message = input.message
  return {
    observedAt: count.parse(input.observedAt),
    level: level.parse(input.level),
    operation,
    context: captured,
    event,
    message:
      typeof message === 'string' && message.length <= 16 && states.has(message)
        ? message
        : operation,
    error:
      input.error === null
        ? null
        : { code: 'operation-error', message: '操作异常' },
  }
}

// 每个名称只允许契约指定的单位、类型及枚举标签，输出的序列空间固定。
const latency = {
  kind: z.literal('histogram'),
  unit: z.literal('ms'),
  value: z.number().nonnegative(),
}
const counter = { kind: z.literal('counter'), value: count }
const metric = z.discriminatedUnion('name', [
  z.object({
    name: z.literal('operation.duration'),
    ...latency,
    labels: z.object({ operation: operations, outcome }),
  }),
  z.object({
    name: z.enum([
      'model.first-output.duration',
      'approval.wait.duration',
      'turn.cancel.duration',
    ]),
    ...latency,
    labels: z.object({ outcome }),
  }),
  z.object({
    name: z.literal('model.tokens'),
    ...counter,
    unit: z.literal('tokens'),
    labels: z.object({ direction: z.enum(['input', 'output']) }),
  }),
  z.object({
    name: z.literal('turn.active'),
    kind: z.literal('gauge'),
    unit: z.literal('turns'),
    value: count,
    labels: z.object({ driver: DriverKindSchema }),
  }),
  z.object({
    name: z.literal('turn.admission.rejected'),
    ...counter,
    unit: z.literal('requests'),
    labels: z.object({
      reason: z.enum([
        'busy',
        'unauthorized',
        'invalid',
        'unavailable',
        'budget',
      ]),
    }),
  }),
  z.object({
    name: z.literal('events.backpressure'),
    ...counter,
    unit: z.literal('events'),
    labels: z.object({ reason: z.enum(['queue-full', 'consumer-slow']) }),
  }),
  z.object({
    name: z.literal('observability.dropped'),
    ...counter,
    unit: z.literal('records'),
    labels: z.object({
      channel: z.enum(['trace', 'metric', 'diagnostic']),
      reason: z.enum(['capacity', 'invalid', 'closed', 'sink-unavailable']),
    }),
  }),
])

export function metricSample(input: MetricSample): MetricSample {
  return metric.parse(input)
}
