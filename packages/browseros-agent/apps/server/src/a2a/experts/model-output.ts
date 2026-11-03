import {
  stripSourceFileDownloads,
  stripSourceSections,
} from '@browseros/shared/finance-rag/source-downloads'

export function expertRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function expertArtifactTask(output: unknown) {
  const result = expertRecord(output)
  const task = expertRecord(result.task ?? result.result)
  return Array.isArray(task.artifacts) ||
    (typeof task.id === 'string' &&
      typeof expertRecord(task.status).state === 'string')
    ? {
        result,
        task,
        artifacts: Array.isArray(task.artifacts)
          ? task.artifacts.map(expertRecord)
          : [],
      }
    : undefined
}

export function stripExpertSourceSection(text: string): string {
  return stripSourceSections(text)
}

/** Only name="answer" contributes task content to the model; retain raw artifacts for diagnostics. */
export function expertResultForModel(output: unknown): unknown {
  const artifactTask = expertArtifactTask(output)
  if (!artifactTask) return output
  const { result, task, artifacts } = artifactTask
  const answerText = artifacts
    .filter((artifact) => artifact.name === 'answer')
    .flatMap((artifact) =>
      Array.isArray(artifact.parts) ? artifact.parts : [],
    )
    .map(expertRecord)
    .flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
    .filter((text) => text.trim())
    .join('\n\n')
  const answer = stripSourceFileDownloads(stripSourceSections(answerText))
  const status = expertRecord(task.status)
  const wait = expertRecord(result.wait)
  return {
    agentId: result.agentId,
    [result.task !== undefined ? 'task' : 'result']: {
      id: task.id,
      contextId: task.contextId,
      status: { state: status.state, timestamp: status.timestamp },
      ...(answer ? { answer } : {}),
    },
    ...(result.wait
      ? {
          wait: {
            status: wait.status,
            taskId: wait.taskId,
            reason: wait.reason,
            retryAfterMs: wait.retryAfterMs,
            errorCode: wait.errorCode,
          },
        }
      : {}),
    source: result.source,
  }
}
