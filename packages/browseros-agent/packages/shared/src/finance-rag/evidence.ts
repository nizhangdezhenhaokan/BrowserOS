/** Display-only evidence. Download fields must never enter this structure. */
export interface ExpertEvidenceSlice {
  file_name: string
  source_file: string
  chapter: string
  clause: string
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function uniqueEvidence(
  slices: ExpertEvidenceSlice[],
): ExpertEvidenceSlice[] {
  const seen = new Set<string>()
  return slices.filter((slice) => {
    const key = JSON.stringify([
      slice.file_name,
      slice.source_file,
      slice.chapter,
      slice.clause,
    ])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Parse all retrieved_slices parts, independently of the model-facing answer. */
export function extractExpertEvidence(output: unknown): ExpertEvidenceSlice[] {
  const result = record(output)
  const task = record(result.task ?? result.result)
  if (
    record(task.status).state !== 'TASK_STATE_COMPLETED' ||
    record(result.wait).status === 'pending'
  )
    return []
  const artifacts = Array.isArray(task.artifacts)
    ? task.artifacts.map(record)
    : []
  if (
    !artifacts.some(
      (artifact) =>
        artifact.name === 'answer' &&
        Array.isArray(artifact.parts) &&
        artifact.parts.some((part) => text(record(part).text).trim()),
    )
  )
    return []
  const slices: ExpertEvidenceSlice[] = []
  for (const artifact of artifacts) {
    if (artifact.name !== 'retrieved_slices' || !Array.isArray(artifact.parts))
      continue
    for (const rawPart of artifact.parts) {
      const part = record(rawPart)
      let data = part.data
      if (data === undefined && typeof part.text === 'string') {
        try {
          data = JSON.parse(part.text)
        } catch {
          continue
        }
      }
      const entries = record(data).slices
      if (!Array.isArray(entries)) continue
      for (const raw of entries) {
        const entry = record(raw)
        const slice = {
          file_name: text(entry.file_name),
          source_file: text(entry.source_file),
          chapter: text(entry.chapter),
          clause: text(entry.clause),
        }
        if (slice.file_name.trim() || slice.source_file.trim())
          slices.push(slice)
      }
    }
  }
  return uniqueEvidence(slices)
}

/** Read persisted message metadata through the same four-field allowlist. */
export function readExpertEvidence(metadata: unknown): ExpertEvidenceSlice[] {
  const entries = record(record(metadata).browseros).expertEvidence
  if (!Array.isArray(entries)) return []
  return uniqueEvidence(
    entries
      .map((raw) => {
        const entry = record(raw)
        return {
          file_name: text(entry.file_name),
          source_file: text(entry.source_file),
          chapter: text(entry.chapter),
          clause: text(entry.clause),
        }
      })
      .filter((slice) => slice.file_name.trim() || slice.source_file.trim()),
  )
}

export interface ExpertEvidenceFile {
  key: string
  file_name: string
  source_file: string
  slices: ExpertEvidenceSlice[]
}

export function groupExpertEvidence(
  slices: ExpertEvidenceSlice[],
): ExpertEvidenceFile[] {
  const files = new Map<string, ExpertEvidenceFile>()
  for (const slice of uniqueEvidence(slices)) {
    const key = JSON.stringify([slice.file_name, slice.source_file])
    let file = files.get(key)
    if (!file) {
      file = {
        key,
        file_name: slice.file_name,
        source_file: slice.source_file,
        slices: [],
      }
      files.set(key, file)
    }
    file.slices.push(slice)
  }
  return [...files.values()]
}
