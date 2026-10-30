import { withFinanceRagDownloadUrl } from '@browseros/shared/finance-rag/source-links'
import type { Part, Task } from '../sdk/types'

function withSliceLinks(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const data = value as Record<string, unknown>
  if (!Array.isArray(data.slices)) return value
  return {
    ...data,
    slices: data.slices.map((slice: unknown) =>
      slice && typeof slice === 'object' && !Array.isArray(slice)
        ? withFinanceRagDownloadUrl(slice as Record<string, unknown>)
        : slice,
    ),
  }
}

function withPartLinks(part: Part): Part {
  if (part.content?.$case === 'data') {
    return {
      ...part,
      content: { $case: 'data', value: withSliceLinks(part.content.value) },
    }
  }
  // Some experts deliver their JSON artifact as a text part.
  if (part.content?.$case === 'text') {
    try {
      const data: unknown = JSON.parse(part.content.value)
      const linked = withSliceLinks(data)
      if (linked !== data) {
        return {
          ...part,
          content: { $case: 'text', value: JSON.stringify(linked) },
        }
      }
    } catch {
      // A plain-text artifact is still valid; leave it untouched.
    }
  }
  return part
}

/** Build fixed-origin download links from the provided suffix for every slice. */
export function withExpertSourceLinks(task: Task): Task {
  return {
    ...task,
    artifacts: task.artifacts.map((artifact) =>
      artifact.name === 'retrieved_slices' ||
      artifact.artifactId === 'retrieved_slices'
        ? { ...artifact, parts: artifact.parts.map(withPartLinks) }
        : artifact,
    ),
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** A compact, explicit reference per slice, including entries without a URL. */
export function getExpertSourceReferences(
  value: unknown,
): Record<string, string>[] {
  const references: Record<string, string>[] = []
  const artifacts = record(value).artifacts
  if (!Array.isArray(artifacts)) return references
  for (const artifact of artifacts) {
    const entry = record(artifact)
    if (
      entry.name !== 'retrieved_slices' &&
      entry.artifactId !== 'retrieved_slices'
    )
      continue
    if (!Array.isArray(entry.parts)) continue
    for (const part of entry.parts) {
      const fields = record(part)
      let data = fields.data
      if (data === undefined && typeof fields.text === 'string') {
        try {
          data = JSON.parse(fields.text)
        } catch {
          continue
        }
      }
      const slices = record(data).slices
      if (!Array.isArray(slices)) continue
      for (const slice of slices) {
        if (!slice || typeof slice !== 'object' || Array.isArray(slice))
          continue
        const source = withFinanceRagDownloadUrl(record(slice))
        references.push(
          Object.fromEntries(
            [
              'row_id',
              'file_name',
              'source_file',
              'chapter',
              'clause',
              'download_url',
            ]
              .filter((key) => typeof source[key] === 'string')
              .map((key) => [key, source[key] as string]),
          ),
        )
      }
    }
  }
  return references
}
