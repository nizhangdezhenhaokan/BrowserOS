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
      className="ph-no-capture absolute bottom-full left-0 z-10 mb-2 max-h-[min(24rem,calc(100dvh-8rem))] w-full max-w-md overflow-y-auto rounded-xl border border-border bg-card p-3 text-card-foreground shadow-md"
      data-temporary-credentials
      data-sentry-mask
      data-private
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={`${id}-title`}
            className="flex items-center gap-2 font-medium text-sm"
            aria-live="polite"
          >
            <LockKeyhole
              className="h-4 w-4 shrink-0 text-teal-600"
              aria-hidden="true"
            />
            需要账号和密码
          </h2>
          <p
            id={`${id}-description`}
            className="mt-1 text-muted-foreground text-xs leading-5"
          >
            用于{request.serviceName}
            。当前浏览器内的其他对话和定时任务可复用，关闭浏览器后清除，不保存到聊天记录。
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
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <form
        autoComplete="off"
        onSubmit={submit}
        className="ph-no-capture space-y-3"
        data-sentry-mask
        data-private
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor={`${id}-account`} className="font-medium text-sm">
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
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${id}-password`} className="font-medium text-sm">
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
            />
          </div>
        </div>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              clear()
              onCancel()
            }}
            disabled={submitting}
          >
            取消
          </Button>
          <Button size="sm" type="submit" disabled={submitting}>
            {submitting ? '正在提交…' : '提交并继续'}
          </Button>
        </div>
      </form>
    </section>
  )
}
