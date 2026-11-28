/** 只规范化时间、随机 UUID 及其派生调用 ID，保留引用对应、seq 与业务字段。 */
export function normalizeTranscript(value: unknown) {
  const ids = new Map<string, string>()
  const times = new Set([
    'timestamp',
    'occurredAt',
    'createdAt',
    'updatedAt',
    'startedAt',
    'completedAt',
    'requestedAt',
    'expiresAt',
    'decidedAt',
    'recordedAt',
    'settledAt',
  ])
  return JSON.parse(
    JSON.stringify(value, (key, entry) => {
      if (entry !== null && times.has(key)) return '<time>'
      if (typeof entry !== 'string') return entry
      return entry.replace(
        /model-tool:v1:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        (id) => {
          const alias = ids.get(id) ?? `id-${ids.size + 1}`
          ids.set(id, alias)
          return alias
        },
      )
    }),
  )
}
