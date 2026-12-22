import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { createContext, useContext, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { ThreadExpertTask } from '../store/thread-expert-task'
import {
  ExpertResultPanel,
  type ExpertResultRenderers,
} from './ExpertResultPanel'
import { ExpertTaskProgress } from './ExpertTaskProgress'

export const ThreadExpertRenderers = createContext<
  ExpertResultRenderers | undefined
>(undefined)
const issues = {
  loading: '正在核对原专家任务…',
  unavailable: '暂时无法核对原专家任务。',
  unsupported: '当前 Host 不支持历史专家回执。',
  revoked: '原专家版本或授权已失效。',
}

/** 不挂载专家输入、审批或远端操作。原始请求字段和私有工具输出不进入显示组件。 */
export function ThreadExpertTaskPanel({
  source,
}: {
  source: ThreadExpertTask
}) {
  const renderers = useContext(ThreadExpertRenderers)
  const value = useSyncExternalStore(source.subscribe, source.getSnapshot)
  return (
    <section
      className="thread-expert-task"
      aria-label="原专家任务"
      aria-busy={value.state === 'loading'}
    >
      <div className="expert-turn-heading">
        <Pill>{value.state === 'ready' ? value.expertId : '专家任务'}</Pill>
        {value.state !== 'unsupported' && (
          <Button
            variant="outline"
            size="sm"
            disabled={value.state === 'loading'}
            onClick={source.refresh}
          >
            核对本地记录
          </Button>
        )}
      </div>
      {value.state === 'ready' ? (
        <>
          <small>原专家版本 · {value.expertRevision}</small>
          <span role="status">{value.first}</span>
          <ExpertTaskProgress source={source.progress} />
          {value.cancellation && (
            <span role="status">{value.cancellation}</span>
          )}
          <SlotErrorBoundary
            fallback={<span role="alert">专家结果暂不可用。</span>}
          >
            <ExpertResultPanel source={source.result} renderers={renderers} />
          </SlotErrorBoundary>
        </>
      ) : (
        <span role="status">{issues[value.state]}</span>
      )}
    </section>
  )
}
