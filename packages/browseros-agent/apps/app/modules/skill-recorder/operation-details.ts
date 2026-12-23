import type { BrowserOperationDetails } from '@browseros/shared/schemas/recorded-replay'

type InputDetails = NonNullable<BrowserOperationDetails['input']>
const knownProtectedFields = new WeakSet<Element>()

function boundedLabel(text: string | null | undefined) {
  return text?.replace(/\s+/g, ' ').trim().slice(0, 160) || undefined
}

export function recordingLabel(target: Element): string | undefined {
  const root = target.getRootNode()
  const byIds = target.getAttribute('aria-labelledby')?.trim().split(/\s+/)
  const linkedText = byIds
    ?.map(
      (id) =>
        (root instanceof Document || root instanceof ShadowRoot
          ? root
          : target.ownerDocument
        ).getElementById(id)?.textContent,
    )
    .filter(Boolean)
    .join(' ')
  const aria =
    boundedLabel(linkedText) ?? boundedLabel(target.getAttribute('aria-label'))
  if (aria) return aria
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLButtonElement
  ) {
    const label = boundedLabel(
      Array.from(target.labels ?? [], (entry) => entry.textContent).join(' '),
    )
    if (label) return label
    if (
      target instanceof HTMLInputElement &&
      /^(button|submit|reset)$/.test(target.type)
    ) {
      return boundedLabel(target.value)
    }
  }
  if (target.matches('button,a,summary,[role=button],[role=link]')) {
    const text = boundedLabel(
      target instanceof HTMLElement ? target.innerText : target.textContent,
    )
    if (text) return text
  }
  return (
    boundedLabel(target.getAttribute('title')) ??
    boundedLabel(target.getAttribute('placeholder')) ??
    boundedLabel(target.getAttribute('alt'))
  )
}

function credentialHint(target: Element, label?: string) {
  return [
    label,
    target.id,
    target.getAttribute('name'),
    target.getAttribute('autocomplete'),
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
}

function isProtectedField(target: Element, hint: string) {
  if (knownProtectedFields.has(target)) return true
  const protectedField =
    (target instanceof HTMLInputElement && target.type === 'password') ||
    /password|passwd|pwd|passcode|(?:^|[^a-z])(?:pin|otp|cvv|cvc|token|secret|captcha)(?:[^a-z]|$)|verification[-_\s]*code|one[-_\s]*time[-_\s]*code|api[-_\s]*key|private[-_\s]*key|cc-(number|csc)|密码|口令|验证码|动态码|银行卡号|安全码|密钥|令牌/i.test(
      hint,
    )
  if (protectedField) knownProtectedFields.add(target)
  return protectedField
}

export function targetOperationDetails(
  target: Element,
): BrowserOperationDetails | undefined {
  const label = recordingLabel(target)
  const hint = credentialHint(target, label)
  if (isProtectedField(target, hint)) {
    const password =
      /password|passwd|pwd|密码/i.test(hint) ||
      target.getAttribute('type') === 'password'
    return { label: label ?? (password ? '密码' : '凭据') }
  }
  if (label) return { label }
  if (/login[-_\s]*name|user[-_\s]*name|account|账号|用户名/i.test(hint))
    return { label: '账号' }
}

function isLoginIdentifier(target: Element, label?: string) {
  if (!(target instanceof HTMLInputElement)) return false
  if (target.type === 'email' || target.type === 'tel') return true
  const hint = credentialHint(target, label)
  if (
    /login[-_\s]*(id|name)|user[-_\s]*(id|name)|account|e[-_\s]*mail|phone|mobile|账号|帐号|账户|用户名|邮箱|手机号/i.test(
      hint,
    )
  ) {
    return true
  }
  return (
    target.type === 'text' &&
    !!target.form?.querySelector('input[type="password"]')
  )
}

export function recordedInputDetails(
  target: Element,
  protectAccount = false,
): BrowserOperationDetails & { input: InputDetails } {
  const details = targetOperationDetails(target)
  const protectedField =
    knownProtectedFields.has(target) ||
    (protectAccount && isLoginIdentifier(target, details?.label))
  if (protectedField) {
    knownProtectedFields.add(target)
    return { ...details, input: { kind: 'protected' } }
  }
  const value =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
      ? target.value
      : (target.textContent ?? '')
  return { ...details, input: { kind: 'text', value: value.slice(0, 2048) } }
}
