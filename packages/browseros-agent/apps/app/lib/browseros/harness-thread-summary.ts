import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  type BrowserTurnClient,
  readHarnessBrowserTurnSummary,
} from './harness-browser-turn'

/** 本面板原接纳的受控结果，不读取网页、历史正文、审批明细或最近回执。 */
export function bindThreadSummary(
  client: Pick<BrowserTurnClient, 'readResult'>,
  target: BrowserTurnInterruptParams,
  owner: AbortSignal,
  current: () => ThreadTurnView | undefined,
) {
  function confirmed() {
    const turn = current()
    if (
      turn?.status !== 'completed' ||
      turn.threadId !== target.threadId ||
      turn.turnId !== target.turnId ||
      turn.acceptedSeq !== target.acceptedSeq
    )
      throw new Error('原网页摘要执行未核实')
    return turn.throughSeq
  }
  return async (lifetime: AbortSignal) => {
    const signal = AbortSignal.any([
      owner,
      lifetime,
      AbortSignal.timeout(10_000),
    ])
    const summary = await readHarnessBrowserTurnSummary(
      client,
      target,
      confirmed(),
      signal,
    )
    signal.throwIfAborted()
    const minimum = confirmed()
    if (summary && summary.throughSeq < minimum)
      throw new Error('网页摘要水位已变化')
    return summary
  }
}
