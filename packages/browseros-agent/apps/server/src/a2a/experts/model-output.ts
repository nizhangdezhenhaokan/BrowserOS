import { getExpertSourceReferences } from './source-links'

export function expertRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function expertKnowledgeTask(output: unknown) {
  const result = expertRecord(output)
  const task = expertRecord(result.task ?? result.result)
  const artifacts = Array.isArray(task.artifacts)
    ? task.artifacts.map(expertRecord)
    : []
  return artifacts.some(isRetrievedSlices)
    ? { result, task, artifacts }
    : undefined
}

function isRetrievedSlices(artifact: Record<string, unknown>) {
  return (
    artifact.name === 'retrieved_slices' ||
    artifact.artifactId === 'retrieved_slices'
  )
}

export function expertSourceSummary(task: unknown) {
  return getExpertSourceReferences(task).map(
    ({ download_url: _url, ...source }) => source,
  )
}

export function stripExpertSourceSection(text: string): string {
  const match =
    /(?:^|\n)[ \t]{0,3}(?:#{1,6}[ \t]*)?(?:\*\*|__)?(?:依据来源|检索来源|参考来源)(?:\*\*|__)?[ \t]*(?:[：:]|(?=\r?\n))/u.exec(
      text,
    )
  return match ? text.slice(0, match.index).trimEnd() : text
}

/** Retain the raw result for diagnostics; send only answer/state/source summaries to the model. */
export function expertResultForModel(output: unknown): unknown {
  const knowledge = expertKnowledgeTask(output)
  if (!knowledge) return output
  const { result, task, artifacts } = knowledge
  const urls = getExpertSourceReferences(task)
    .map((source) => source.download_url)
    .filter((url): url is string => Boolean(url))
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') {
      let text = value
      for (const url of urls) {
        text = text
          .replaceAll(`(<${url}>)`, '')
          .replaceAll(`(${url})`, '')
          .replaceAll(url, '')
      }
      return text
    }
    if (Array.isArray(value)) return value.map(clean)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key]) =>
              !['download_url', 'download_url_suffix', 'file_key'].includes(
                key,
              ),
          )
          .map(([key, field]) => [key, clean(field)]),
      )
    }
    return value
  }
  const answers = artifacts.filter(
    (artifact) =>
      artifact.name === 'answer' || artifact.artifactId === 'answer',
  )
  const answerParts = answers.flatMap((artifact) =>
    Array.isArray(artifact.parts) ? artifact.parts.map(expertRecord) : [],
  )
  const textAnswer =
    answerParts.length > 0 &&
    answerParts.every((part) => typeof part.text === 'string')
  const remaining = artifacts.filter(
    (artifact) =>
      !isRetrievedSlices(artifact) &&
      !(textAnswer && answers.includes(artifact)),
  )
  return {
    agentId: result.agentId,
    [result.task !== undefined ? 'task' : 'result']: {
      id: task.id,
      contextId: task.contextId,
      status: clean(task.status),
      ...(textAnswer
        ? {
            answer: clean(
              stripExpertSourceSection(
                answerParts.map((part) => part.text).join('\n\n'),
              ),
            ),
          }
        : {}),
      ...(remaining.length ? { artifacts: clean(remaining) } : {}),
    },
    sourceReferences: expertSourceSummary(task),
    ...(result.wait ? { wait: result.wait } : {}),
    source: result.source,
  }
}
