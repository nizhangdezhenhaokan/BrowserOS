const financeIntent =
  /trigger-finance-audit|会计处|商旅|最晚付款|预算处|财务.*取数|取数.*财务/u
const credentialLabel =
  /(^|[\s,，;；])(?:登录)?(?:账号|用户名|密码|account|username|password)[ \t]*[:：=]/iu

export const retiredFinanceCredentialsNotice =
  '旧财务取数入口已停用。请移除消息中的账号和密码后再发送。'

/** 拦住过去要求内联填写账号密码的消息，避免把凭据送入普通聊天。 */
export function containsRetiredFinanceCredentials(text: string): boolean {
  return financeIntent.test(text) && credentialLabel.test(text)
}
