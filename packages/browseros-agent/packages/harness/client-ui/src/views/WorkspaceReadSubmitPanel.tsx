/** 提取 DeepSeek WorkspacePicker 的选取、忙碌和重试交互。MIT 来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import { type Ref, useId } from 'react'
import {
  AdmissionDismissConfirmation,
  type AdmissionDismissPrompt,
  useAdmissionDismissFocus,
} from './AdmissionDismissConfirmation'

/** 目录、连接和完整请求都留在扩展。核对动作只绑定本次展示的原记录。 */
export type WorkspaceReadForm = {
  readonly grant: string
  readonly notice: string
  readonly path: string
  readonly busy: boolean
  readonly prepared: boolean
  readonly hasGrant: boolean
  readonly locked: boolean
  readonly canSubmit: boolean
  readonly confirmation?: AdmissionDismissPrompt | undefined
  readonly requestDismiss?: () => void
  readonly retryList?: (() => void) | undefined
  readonly checks: readonly {
    key: string
    path: string
    check: () => void
    requestDismiss?: () => void
  }[]
  readonly edit: (path: string) => void
  readonly submit: () => void
  readonly choose: () => void
  readonly refresh?: () => void
  readonly revoke?: () => void
  readonly check?: () => void
  readonly back?: () => void
}

type Props = {
  form: WorkspaceReadForm | undefined
  receipt: { turnId: string; hint: string } | undefined
  toggleRef?: Ref<HTMLDivElement>
  onToggle: () => void
}

function WorkspaceReadFields({ form }: { form: WorkspaceReadForm }) {
  const { busy, prepared, hasGrant, refresh, revoke } = form
  if (form.confirmation)
    return (
      <AdmissionDismissConfirmation
        confirmation={form.confirmation}
        busy={busy}
      />
    )
  return (
    <>
      <div className="workspace-read-grant">
        <span role="status">{form.grant}</span>
        {refresh ? (
          <Button size="sm" variant="outline" onClick={refresh} disabled={busy}>
            重新查询授权
          </Button>
        ) : (
          <>
            {!prepared && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={form.choose}
              >
                {hasGrant ? '更换工作区' : '选择工作区'}
              </Button>
            )}
            {revoke && (
              <Button
                size="sm"
                onClick={revoke}
                disabled={busy}
                aria-label="撤销工作区授权"
              >
                撤销授权
              </Button>
            )}
          </>
        )}
      </div>
      {(hasGrant || (prepared && !!form.path)) && (
        <div className="workspace-read-input">
          <Input
            aria-label="文件相对路径"
            placeholder="文件相对路径，如 docs/readme.txt"
            autoComplete="off"
            spellCheck={false}
            value={form.path}
            onChange={(event) => form.edit(event.currentTarget.value)}
            disabled={busy || form.locked}
          />
          <Button
            size="sm"
            variant="primary"
            onClick={form.submit}
            disabled={busy || !form.canSubmit}
          >
            {prepared ? '重试原请求' : '提交读取'}
          </Button>
        </div>
      )}
      {form.notice && <p role="status">{form.notice}</p>}
      {form.retryList && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={form.retryList}
        >
          重新读取待核对记录
        </Button>
      )}
      {form.check && (
        <div className="workspace-read-checks">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={form.check}
          >
            核对原回执
          </Button>
          {form.back && (
            <Button size="sm" disabled={busy} onClick={form.back}>
              返回待核对列表
            </Button>
          )}
          {form.requestDismiss && (
            <Button
              size="sm"
              variant="ghost"
              data-dismiss-order="current"
              disabled={busy}
              onClick={form.requestDismiss}
            >
              移除待核对记录
            </Button>
          )}
        </div>
      )}
      {form.checks.map(({ key, path, check, requestDismiss }, index) => (
        <div className="workspace-read-checks" key={key}>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            title={path}
            onClick={check}
          >
            <span className="truncate">
              {form.checks.length === 1
                ? '核对上次未确认的读取'
                : `核对第 ${index + 1} 条读取 · ${path}`}
            </span>
          </Button>
          {requestDismiss && (
            <Button
              size="sm"
              variant="ghost"
              data-dismiss-order={key}
              disabled={busy}
              aria-label={
                form.checks.length > 1
                  ? `移除第 ${index + 1} 条待核对记录`
                  : undefined
              }
              onClick={requestDismiss}
            >
              移除待核对记录
            </Button>
          )}
        </div>
      ))}
    </>
  )
}

export function WorkspaceReadSubmitPanel({
  form,
  receipt,
  toggleRef,
  onToggle,
}: Props) {
  const id = useId()
  const list = useAdmissionDismissFocus(form?.confirmation?.key)
  return (
    <section
      className="workspace-read-submit"
      aria-label="工作区读取快捷操作"
      onKeyDown={(event) => {
        if (form && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onToggle()
          event.currentTarget
            .querySelector('button')
            ?.focus({ preventScroll: true })
        }
      }}
    >
      <div ref={toggleRef} className="workspace-submit-bar">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={!!form}
          aria-controls={id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggle}
        >
          工作区读取
        </Button>
        <span role="status" aria-atomic="true" title={receipt?.turnId}>
          {receipt ? `已接纳 · ${receipt.hint}` : null}
        </span>
      </div>
      <div
        ref={list}
        id={id}
        hidden={!form}
        className="workspace-submit-body"
        aria-busy={form?.busy}
      >
        {form && <WorkspaceReadFields form={form} />}
      </div>
    </section>
  )
}
