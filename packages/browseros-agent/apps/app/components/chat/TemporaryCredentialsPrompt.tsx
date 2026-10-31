import { LockKeyhole, X } from 'lucide-react'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function TemporaryCredentialsPrompt({
  conversationId,
  active,
}: {
  conversationId: string
  active: boolean
}) {
  const [pending, setPending] = useState<{
    conversationId: string
    request: chrome.browserOS.TemporaryCredentialRequest
  }>()
  const settledRequest = useRef<string | undefined>(undefined)
  const request =
    active && pending?.conversationId === conversationId
      ? pending.request
      : undefined
  useEffect(() => {
    setPending(undefined)
    settledRequest.current = undefined
    if (
      !active ||
      typeof chrome === 'undefined' ||
      typeof chrome.browserOS?.getTemporaryCredentialRequest !== 'function'
    )
      return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = () =>
      chrome.browserOS.getTemporaryCredentialRequest(
        conversationId,
        (pending) => {
          const failed = !!chrome.runtime.lastError
          if (disposed) return
          setPending(
            !failed && pending && pending.requestId !== settledRequest.current
              ? { conversationId, request: pending }
              : undefined,
          )
          timer = setTimeout(poll, 750)
        },
      )
    poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [conversationId, active])

  const dismiss = (requestId: string) => {
    settledRequest.current = requestId
    setPending((current) =>
      current?.request.requestId === requestId ? undefined : current,
    )
  }

  const cancel = () => {
    if (!request) return
    dismiss(request.requestId)
    chrome.browserOS.cancelTemporaryCredentialRequest(request.requestId, () => {
      void chrome.runtime.lastError
    })
  }

  if (!request) return null
  return (
    <CredentialForm
      key={`${conversationId}/${request.requestId}`}
      request={request}
      onSubmitted={() => dismiss(request.requestId)}
      onCancel={cancel}
    />
  )
}

function CredentialForm({
  request,
  onSubmitted,
  onCancel,
}: {
  request: chrome.browserOS.TemporaryCredentialRequest
  onSubmitted: () => void
  onCancel: () => void
}) {
  const account = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const id = useId()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  const clear = () => {
    if (account.current) account.current.value = ''
    if (password.current) password.current.value = ''
  }
  useEffect(() => {
    mounted.current = true
    const accountInput = account.current
    const passwordInput = password.current
    return () => {
      mounted.current = false
      if (accountInput) accountInput.value = ''
      if (passwordInput) passwordInput.value = ''
    }
  }, [])
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    const accountValue = account.current?.value.trim() ?? ''
    const passwordValue = password.current?.value ?? ''
    if (!accountValue || !passwordValue) {
      setError('请输入账号和密码')
      return
    }
    setSubmitting(true)
    setError('')
    clear()
    // Dedicated extension IPC only: no fetch, chat message, storage or analytics.
    chrome.browserOS.submitTemporaryCredentials(
      request.requestId,
      accountValue,
      passwordValue,
      (accepted) => {
        const failed = !!chrome.runtime.lastError
        if (!mounted.current) return
        setSubmitting(false)
        if (!failed && accepted) onSubmitted()
        else setError('本次输入未被接受，请重新输入或取消。')
      },
    )
  }
  return (
    <section
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="ph-no-capture mb-3 max-h-[min(24rem,calc(100dvh-14rem))] w-full overflow-y-auto rounded-2xl border border-border/70 bg-card text-card-foreground"
      data-temporary-credentials
      data-sentry-mask
      data-private
    >
      <div className="flex items-start gap-3 px-4 pt-4 pb-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <LockKeyhole className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id={`${id}-title`}
            className="font-semibold text-sm leading-5"
            aria-live="polite"
          >
            需要账号和密码
          </h2>
          <p
            id={`${id}-description`}
            className="mt-0.5 text-muted-foreground text-xs leading-5"
          >
            用于{request.serviceName}，提交后自动继续。
          </p>
        </div>
        <button
          type="button"
          aria-label="取消凭据输入"
          disabled={submitting}
          onClick={() => {
            clear()
            onCancel()
          }}
          className="shrink-0 rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <form
        autoComplete="off"
        onSubmit={submit}
        className="ph-no-capture px-4 pb-4"
        data-sentry-mask
        data-private
      >
        <div className="grid @lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] grid-cols-1 @lg:items-end gap-3">
          <div className="space-y-1.5">
            <label htmlFor={`${id}-account`} className="font-medium text-xs">
              账号
            </label>
            <Input
              ref={account}
              id={`${id}-account`}
              name="temporary-account"
              required
              maxLength={1024}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              disabled={submitting}
              placeholder="请输入账号"
              className="h-10 rounded-lg bg-background shadow-none"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${id}-password`} className="font-medium text-xs">
              密码
            </label>
            <Input
              ref={password}
              id={`${id}-password`}
              name="temporary-password"
              type="password"
              required
              maxLength={4096}
              autoComplete="off"
              disabled={submitting}
              placeholder="请输入密码"
              className="h-10 rounded-lg bg-background shadow-none"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => {
                clear()
                onCancel()
              }}
              disabled={submitting}
              className="h-10 rounded-lg px-3 text-muted-foreground"
            >
              取消
            </Button>
            <Button
              size="sm"
              type="submit"
              disabled={submitting}
              className="h-10 rounded-lg px-4"
            >
              {submitting ? '正在提交…' : '提交并继续'}
            </Button>
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-destructive text-sm">
            {error}
          </p>
        )}
      </form>
    </section>
  )
}
