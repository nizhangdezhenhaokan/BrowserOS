import { useLayoutEffect, useRef } from 'react'
import { cycleDialogFocus } from './dialog-focus'

function closeLabel(title: string | undefined) {
  switch (title) {
    case '启用可信插件':
    case '停用可信插件':
      return '关闭插件确认'
    case '绑定展示':
    case '解除绑定':
      return '关闭展示绑定确认'
    case '导出诊断':
    case '导出会话日志':
      return '关闭导出确认'
    case '取消远端任务':
    case '取消后台任务':
    case '取消工作流':
      return '关闭取消确认'
    case '切换专家配置':
      return '关闭换版确认'
    default:
      return '关闭移除确认'
  }
}

/** 上游 Modal 挂在当前文档的 body。约束键盘焦点并返回触发按钮。 */
export function useExpertDialogFocus(
  restore?: HTMLButtonElement,
  title?: string,
) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const dialog = restore
      ? restore.ownerDocument.querySelector<HTMLElement>(
          `[role="dialog"][aria-label="${title}"]`,
        )
      : body.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const previous = restore ?? (document.activeElement as HTMLElement | null)
    if (restore) {
      // Portal 不继承来源面板的令牌。在测量窄屏滚动区前应用风险确认主题。
      dialog.setAttribute('data-harness-risk', '')
      const close = dialog.querySelector<HTMLButtonElement>('button')
      close?.setAttribute('aria-label', closeLabel(title))
      const content = dialog.firstElementChild
      // 小窗口的自动聚焦可能将原专家和配置版本卷出视口。先显示开头，按 Tab 到确认框。
      if (content && content.scrollHeight > content.clientHeight) {
        close?.focus({ preventScroll: true })
        content.scrollTop = 0
      } else
        dialog
          .querySelector<HTMLInputElement>('input[type="checkbox"]')
          ?.focus()
    } else
      dialog.querySelector<HTMLElement>('button:enabled,input:enabled')?.focus()
    // 组字中的 Escape 留给输入法。正常 Escape 仍由上游 Modal 在 document
    // 冒泡阶段处理，标记已消费以免同时关闭底层面板。
    function onDialogKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (event.isComposing || event.keyCode === 229) event.stopPropagation()
      else event.preventDefault()
    }
    function onKey(event: KeyboardEvent) {
      // Modal 的 document 监听负责关闭，阻止同一次 Esc 连带关闭底层会话。
      if (
        event.key === 'Escape' &&
        (title === '导出诊断' || title === '导出会话日志')
      )
        event.preventDefault()
      if (dialog) cycleDialogFocus(dialog, event)
    }
    dialog.addEventListener('keydown', onDialogKey)
    document.addEventListener('keydown', onKey)
    return () => {
      dialog.removeEventListener('keydown', onDialogKey)
      document.removeEventListener('keydown', onKey)
      if (restore) dialog.removeAttribute('data-harness-risk')
      previous?.focus()
    }
  }, [restore, title])
  return body
}
