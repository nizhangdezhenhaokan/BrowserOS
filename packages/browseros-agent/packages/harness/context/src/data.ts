/** 固定有限 JSON 数据及来源身份，供历史和贡献共用。 */
import { createHash } from 'node:crypto'
import type {
  ContextCompactionCheckpoint,
  ContextHistoryBoundary,
  ContextSource,
} from '@browseros/harness-core-api/ports/context'
import {
  modelCount,
  modelFields,
  modelRecord,
  modelString,
  parseModelCall,
  parseModelMessage,
} from '@browseros/harness-core-api/ports/model-data'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

/** 只在已物化的 JSON 上使用，迭代冻结避免递归遍历模型 Schema。 */
export function freezeData<T>(data: T): T {
  const pending: unknown[] = [data]
  while (pending.length > 0) {
    const value = pending.pop()
    if (
      value !== null &&
      typeof value === 'object' &&
      !Object.isFrozen(value)
    ) {
      for (const child of Object.values(value)) pending.push(child)
      Object.freeze(value)
    }
  }
  return data
}

export function captureJson(value: unknown): JsonValue {
  const encoded = JSON.stringify(JsonValueSchema.parse(value))
  return freezeData(JSON.parse(encoded) as JsonValue)
}

/** v1 摘要基于原紧凑 JSON，保留字段与数组顺序。 */
export function contextDigest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(JsonValueSchema.parse(value)), 'utf8')
    .digest('hex')
}

/** 提取 DeepSeek 展示摘要限长。正文、路径和执行许可均留在各自边界。 */
export function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, maxLength - 3)}...`
}

export function parseBoundary(raw: JsonValue): ContextHistoryBoundary {
  const data = modelFields(raw, [
    'profileId',
    'threadId',
    'throughSeq',
    'projectorVersion',
    'revision',
  ])
  modelString(data.profileId)
  modelString(data.threadId)
  modelCount(data.throughSeq)
  modelCount(data.projectorVersion, 1)
  modelString(data.revision)
  return data as ContextHistoryBoundary
}

function requireStrings(
  data: Record<string, JsonValue>,
  keys: readonly string[],
) {
  for (const key of keys) modelString(data[key])
}

/** 检查点生产者和私有仓储共用当前 revision 编码。 */
export function contextCheckpointRevision({
  compactionId,
  source,
  coveredUnitIds,
  strategyId,
  strategyRevision,
  digest,
}: Omit<ContextCompactionCheckpoint, 'revision' | 'summary'>): string {
  return contextDigest({
    compactionId,
    source,
    coveredUnitIds,
    strategyId,
    strategyRevision,
    digest,
  })
}

/** 解析检查点结构，并核对完整摘要消息的内容摘要。 */
export function parseContextCompactionCheckpoint(
  raw: JsonValue,
): ContextCompactionCheckpoint {
  const data = modelFields(raw, [
    'compactionId',
    'revision',
    'source',
    'coveredUnitIds',
    'strategyId',
    'strategyRevision',
    'summary',
    'digest',
  ])
  requireStrings(data, [
    'compactionId',
    'revision',
    'strategyId',
    'strategyRevision',
  ])
  parseBoundary(data.source)
  const summary = parseModelMessage(data.summary)
  if (
    !Array.isArray(data.coveredUnitIds) ||
    data.coveredUnitIds.length === 0 ||
    data.coveredUnitIds.some(
      (unitId) => typeof unitId !== 'string' || unitId.length === 0,
    ) ||
    new Set(data.coveredUnitIds).size !== data.coveredUnitIds.length ||
    summary.role !== 'user' ||
    summary.content.length === 0 ||
    summary.content.some((part) => part.text.length === 0) ||
    data.digest !== contextDigest(summary)
  )
    throw new Error('上下文检查点内容无效')
  return data as unknown as ContextCompactionCheckpoint
}

/** 只解析来源数据，不通过来源标签取得任何权限。 */
export function parseSource(raw: JsonValue): ContextSource {
  const source = modelRecord(raw)
  switch (source.type) {
    case 'events': {
      const { afterSeq, throughSeq } = modelFields(source, [
        'type',
        'afterSeq',
        'throughSeq',
      ])
      if (modelCount(afterSeq) >= modelCount(throughSeq, 1))
        throw new Error('上下文事件来源区间无效')
      break
    }
    case 'model-response': {
      const { turnId, call, status } = modelFields(source, [
        'type',
        'turnId',
        'call',
        'status',
      ])
      modelString(turnId)
      parseModelCall(call)
      if (
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'cancelled'
      )
        throw new Error('上下文模型来源状态无效')
      break
    }
    case 'tool-invocation':
      requireStrings(modelFields(source, ['type', 'turnId', 'invocationId']), [
        'turnId',
        'invocationId',
      ])
      break
    case 'platform-instruction':
    case 'skill':
      requireStrings(
        modelFields(source, ['type', 'sectionId', 'revision', 'digest']),
        ['sectionId', 'revision', 'digest'],
      )
      break
    case 'agent-definition': {
      const data = modelFields(source, [
        'type',
        'definition',
        'sectionId',
        'digest',
      ])
      requireStrings(
        modelFields(data.definition, ['agentDefinitionId', 'revision']),
        ['agentDefinitionId', 'revision'],
      )
      requireStrings(data, ['sectionId', 'digest'])
      break
    }
    case 'resource': {
      const data = modelFields(source, [
        'type',
        'resource',
        'revision',
        'digest',
      ])
      requireStrings(modelFields(data.resource, ['namespace', 'resourceId']), [
        'namespace',
        'resourceId',
      ])
      requireStrings(data, ['revision', 'digest'])
      break
    }
    case 'runtime-fact':
      requireStrings(
        modelFields(source, ['type', 'contributorId', 'revision', 'digest']),
        ['contributorId', 'revision', 'digest'],
      )
      break
    case 'tool-definition':
      requireStrings(
        modelFields(source, ['type', 'toolName', 'revision', 'digest']),
        ['toolName', 'revision', 'digest'],
      )
      break
    case 'compaction':
      parseContextCompactionCheckpoint(
        modelFields(source, ['type', 'checkpoint']).checkpoint,
      )
      break
    default:
      throw new Error('未知上下文来源')
  }
  return source as unknown as ContextSource
}
