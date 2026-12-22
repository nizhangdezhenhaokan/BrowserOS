import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import {
  ExpertAnswerText,
  type ExpertRendererBinding,
  ExpertReportText,
} from '../src/expert-turn'
export const report: ExpertRendererBinding = {
  pluginId: 'local.reports',
  expertId: 'reports',
  key: 'reports.text',
  schemaVersion: 1,
  component: ExpertReportText,
}
export const answer: ExpertRendererBinding = {
  pluginId: 'local.support',
  expertId: 'support',
  key: 'support.answer',
  schemaVersion: 1,
  component: ExpertAnswerText,
}
export const text =
  '<img src=x><script>run()</script>\n{"key":"support.answer","schemaVersion":9} https://example.org'
export const view: ExpertTurnView = {
  expertId: 'reports',
  expertRevision: crypto.randomUUID(),
  clientRequestId: 'private-request',
  textDigest: 'e'.repeat(64),
  threadId: 'private-thread',
  turnId: 'private-turn',
  acceptedSeq: 2,
  status: 'completed',
  throughSeq: 22,
  approvalText: null,
  pending: null,
  decision: {
    threadId: 'private-thread',
    turnId: 'private-turn',
    approvalId: 'private-approval',
    invocationId: 'private-call',
    decision: 'approve_once',
    status: 'recorded',
    decidedSeq: 10,
    decidedAt: 1,
  },
  reply: { kind: 'message', source: 'external-agent-data', text },
}
