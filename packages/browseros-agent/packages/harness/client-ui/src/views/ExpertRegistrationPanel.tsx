import type { AgentExpertCandidate } from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/modal'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { useMemo, useState, useSyncExternalStore } from 'react'
import {
  createExpertRegistration,
  type ExpertRegistrationActions,
} from '../store/expert-registration'
import { useExpertDialogFocus } from './useExpertDialogFocus'

const message = {
  loading: '正在核对当前配置和注册记录…',
  unavailable: '暂时无法核对。请检查当前窗口和本机服务，再重新读取。',
  unsupported: '当前配置未开放候选专家注册。',
  stale: '目录或配置已更新，请重新读取候选并确认版本。',
  failed: '验证或保存失败，原目录保持不变。请重新选择后再试。',
} as const

function Identity({ expert }: { expert: AgentExpertCandidate }) {
  return (
    <>
      <bdi>{expert.expertId}</bdi>
      <Pill>版本 {expert.configRevision}</Pill>
    </>
  )
}

/** Modal 只在用户打开设置页入口后挂载。关闭时释放观察，不取消 Host 已接纳的操作。 */
export function ExpertRegistrationPanel({
  actions,
  onClose,
}: {
  actions: ExpertRegistrationActions
  onClose: () => void
}) {
  const store = useMemo(() => createExpertRegistration(actions), [actions])
  const view = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const [filter, setFilter] = useState('')
  const [choice, setChoice] = useState<AgentExpertCandidate>()
  const body = useExpertDialogFocus()
  const ready = view.state === 'ready' && !view.candidates.discovering
  const available = ready ? view.candidates.items : []
  const filtered = available.filter((item) =>
    item.expertId.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const selected = choice && filtered.includes(choice) ? choice : undefined

  function content() {
    switch (view.state) {
      case 'ready':
        if (!ready)
          return <p role="status">正在更新专家目录，完成后可重新读取。</p>
        if (!available.length)
          return (
            <p role="status">
              当前没有可注册的候选专家。已注册的专家可在侧栏管理。
            </p>
          )
        return (
          <>
            <Input
              aria-label="筛选候选专家"
              placeholder="按专家 ID 筛选"
              value={filter}
              maxLength={64}
              autoComplete="off"
              onInput={(event) => {
                setFilter(event.currentTarget.value)
                setChoice(undefined)
              }}
            />
            <fieldset
              className="expert-registration-items"
              aria-label="已授权的候选专家"
            >
              {filtered.map((item) => (
                <button
                  key={item.expertId}
                  type="button"
                  aria-pressed={selected === item}
                  onClick={() => setChoice(item)}
                >
                  <Identity expert={item} />
                </button>
              ))}
              {!filtered.length && (
                <p role="status">没有匹配的专家，请调整筛选条件。</p>
              )}
            </fieldset>
            <p role="status">
              {selected
                ? `已选择 ${selected.expertId}，请核对版本。`
                : '请选择一个专家并核对配置版本。'}
            </p>
          </>
        )
      case 'submitting':
        return (
          <div role="status">
            <Identity expert={view.expert} />
            <p>正在验证并注册。关闭后可重新打开核对结果。</p>
          </div>
        )
      case 'registered':
        return (
          <div role="status">
            <Identity expert={view.expert} />
            <p>注册已确认。当前可用状态请查看侧栏的专家目录。</p>
          </div>
        )
      case 'pending':
        return (
          <div role="status">
            <Identity expert={view.original.request} />
            <p>
              {view.missing
                ? '暂未查到原请求的回执。重新选择会结束本次核对，已提交的请求仍可能完成。'
                : '注册结果尚未确认。可以继续核对原请求，无需重新提交。'}
            </p>
            {view.missing && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFilter('')
                  store.refresh(view, true)
                }}
              >
                结束核对并重新选择
              </Button>
            )}
          </div>
        )
      default:
        return (
          <p role={view.state === 'loading' ? 'status' : 'alert'}>
            {message[view.state]}
          </p>
        )
    }
  }
  const closeLabel = ready && available.length ? '取消' : '关闭'
  return (
    <Modal
      open
      title="注册 A2A 专家"
      closeLabel="关闭注册窗口"
      onClose={onClose}
      className="harness-expert-registration"
      contentClassName="expert-registration-scroll"
      description={
        selected
          ? '确认后将联网校验所选专家和现有目录，通过后保存并启用该版本。'
          : '仅可选择当前浏览器配置已授权的专家。'
      }
      footer={
        <>
          <Button onClick={onClose}>{closeLabel}</Button>
          {ready && available.length > 0 ? (
            <Button
              variant="primary"
              disabled={!selected}
              onClick={() => {
                if (selected) store.confirm(view, selected)
              }}
            >
              验证并注册
            </Button>
          ) : view.state === 'pending' ? (
            <Button variant="primary" onClick={() => store.refresh(view)}>
              核对原请求
            </Button>
          ) : (
            view.state !== 'loading' &&
            view.state !== 'submitting' &&
            view.state !== 'unsupported' && (
              <Button
                variant="primary"
                onClick={() => {
                  setFilter('')
                  store.refresh(view)
                }}
              >
                {view.state === 'registered' ? '继续注册' : '重新读取'}
              </Button>
            )
          )}
        </>
      }
    >
      <div ref={body} className="expert-registration-body">
        {content()}
      </div>
    </Modal>
  )
}
