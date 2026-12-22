import type {
  BindThreadInterrupt,
  ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import { EXPERT_TURN_AGENT } from '@browseros/harness-protocol/app/expert-turn'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { matchesHarnessReceiptBinding } from './harness-session-receipt'
import type { ThreadDetailSlot } from './harness-thread-detail-watch'
import { bindThreadExpert } from './harness-thread-expert'
import { bindHarnessThreadInterrupt } from './harness-thread-interrupt'
import { bindThreadWorkspace } from './harness-thread-workspace'

export type ThreadClient = ReturnType<typeof createBrowserOSHarnessClient>
/** 同一面板只向当前已核实的根执行借出专用控制器，各自再取本业务的独立证明。 */
export function bindThreadControls(
  client: ThreadClient,
  scope: ThreadDirectoryScope,
  originalThread: string | undefined,
  slot?: ThreadDetailSlot,
): BindThreadInterrupt {
  const browser = bindHarnessThreadInterrupt(
    client,
    scope,
    originalThread,
    slot,
  )
  return (context) => {
    const {
      snapshot: { thread },
      turn,
      signal,
    } = context
    if (
      signal.aborted ||
      thread.profileId !== scope.profileId ||
      thread.threadId !== turn.threadId ||
      (originalThread !== undefined && originalThread !== turn.threadId) ||
      thread.archived ||
      thread.origin.type !== 'root'
    )
      return
    if (
      thread.agentDefinitionId === 'native-workspace-read' &&
      thread.driver === 'tool-task'
    ) {
      if (!matchesHarnessReceiptBinding(scope, client.initialization)) return
      return bindThreadWorkspace(context, client, scope, slot)
    }
    if (
      thread.agentDefinitionId === EXPERT_TURN_AGENT &&
      thread.driver === 'native-loop'
    ) {
      if (!matchesHarnessReceiptBinding(scope, client.initialization)) return
      return bindThreadExpert(context, client, scope, slot)
    }
    return browser(context)
  }
}
