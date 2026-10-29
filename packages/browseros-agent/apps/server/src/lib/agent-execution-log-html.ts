import { createHash } from 'node:crypto'
import type { AgentExecutionLogEvent } from './agent-execution-log'
import template from './agent-execution-log-viewer.html.txt' with {
  type: 'text',
}
import viewer from './agent-execution-log-viewer.js.txt' with { type: 'text' }

const viewerHash = createHash('sha256').update(viewer).digest('base64')

/** Static, offline viewer. Optional body/html end tags stay open for appended events. */
export const EXECUTION_LOG_HTML_HEADER = template
  .replace('__VIEWER_HASH__', () => viewerHash)
  .replace('__VIEWER_SCRIPT__', () => viewer)

/** JSON stays inert even when prompts, tool output or error text contain HTML. */
export function executionLogEventHtml(serializedEvent: string): string {
  const escaped = serializedEvent.replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
  return `<script type="application/json" data-agent-execution-event>${escaped}</script>\n`
}

/** Read complete events from finished logs or a snapshot of an in-progress file. */
export function readExecutionLogHtml(html: string): AgentExecutionLogEvent[] {
  return Array.from(
    html.matchAll(
      /<script type="application\/json" data-agent-execution-event>([\s\S]*?)<\/script>/g,
    ),
    (match) => JSON.parse(match[1]) as AgentExecutionLogEvent,
  )
}
