import { LockKeyhole } from 'lucide-react'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export function TemporaryCredentialsPrompt({
  conversationId,
  active,
}: {
  conversationId: string
  active: boolean
}) {
  const [request, setRequest] =
    useState<chrome.browserOS.TemporaryCredentialRequest>()
  useEffect(() => {
    setRequest(undefined)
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
          setRequest(failed ? undefined : pending)
          timer = setTimeout(poll, 750)
        },
      )
    poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [conversationId, active])

  const cancel = () => {
    if (!request) return
    chrome.browserOS.cancelTemporaryCredentialRequest(request.requestId, () => {
      void chrome.runtime.lastError
      setRequest(undefined)
    })
  }

  return (
    <Dialog
      open={!!request}
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      {request && (
        <DialogContent
          className="ph-no-capture max-w-sm"
          data-sentry-mask
          data-private
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LockKeyhole className="h-5 w-5 text-teal-600" />
              需要账号和密码
            </DialogTitle>
            <DialogDescription>
              用于{request.serviceName}
              。仅供本次对话使用，关闭浏览器后清除，不保存到聊天记录。
            </DialogDescription>
          </DialogHeader>
          <CredentialForm
            key={request.requestId}
            requestId={request.requestId}
            onSubmitted={() => setRequest(undefined)}
            onCancel={cancel}
          />
        </DialogContent>
      )}
    </Dialog>
  )
}

function CredentialForm({
  requestId,
  onSubmitted,
  onCancel,
}: {
  requestId: string
  onSubmitted: () => void
  onCancel: () => void
}) {
  const account = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const id = useId()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const clear = () => {
    if (account.current) account.current.value = ''
    if (password.current) password.current.value = ''
  }
  useEffect(() => {
    const accountInput = account.current
    const passwordInput = password.current
    return () => {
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
      requestId,
      accountValue,
      passwordValue,
      (accepted) => {
        const failed = !!chrome.runtime.lastError
        setSubmitting(false)
        if (!failed && accepted) onSubmitted()
        else setError('本次输入未被接受，请重新输入或取消。')
      },
    )
  }
  return (
    <form
      autoComplete="off"
      onSubmit={submit}
      className="ph-no-capture space-y-4"
      data-sentry-mask
      data-private
    >
      <div className="space-y-2">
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
      <div className="space-y-2">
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
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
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
        <Button type="submit" disabled={submitting}>
          {submitting ? '正在提交…' : '提交并继续'}
        </Button>
      </div>
    </form>
  )
}
