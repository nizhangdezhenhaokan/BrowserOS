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

/** Add source URLs to the expert's slices without changing its answer or other artifacts. */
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
