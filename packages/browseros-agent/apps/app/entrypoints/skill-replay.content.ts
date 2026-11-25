/** 只在活动录制中记录用户操作；标记保存回放位置，页面数据留到回放时读取。 */
import type { RecordedReplayEvent } from '@browseros/shared/schemas/recorded-replay'
import {
  onRuntimeMessage,
  type ReplayMarkerKind,
  RuntimeMessageType,
} from '@/lib/messaging/runtime/runtimeMessages'
import { sendServerMessage } from '@/lib/messaging/server/serverMessages'
import { replayMarkerShortcut } from '@/modules/skill-recorder/markers'
import {
  recordedInputDetails,
  targetOperationDetails,
} from '@/modules/skill-recorder/operation-details'
import {
  operationKey,
  type PageOperation,
  registerPageOperations,
} from '@/modules/skill-recorder/page-operations'

type WithoutLocation<T> = T extends RecordedReplayEvent
  ? Omit<T, 'url' | 'frame' | 'tab'>
  : never
type Action = WithoutLocation<RecordedReplayEvent> | PageOperation
type ListAnchor = { root: string; row: string; open?: string }
const rowType = 'tr,[role=row],li,[role=listitem],[data-row-key],.list-item'

/** 优先使用唯一的控件属性，行内相对路径用于替换示例行。 */
function selectorFor(element: Element, stop?: Element): string {
  const parts: string[] = []
  for (
    let node: Element | null = element;
    node && node !== stop;
    node = node.parentElement
  ) {
    if (!stop) {
      const unique = ['id', 'data-testid', 'name'].find((attr) => {
        const value = node?.getAttribute(attr)
        return (
          value &&
          document.querySelectorAll(`[${attr}=${CSS.escape(value)}]`).length ===
            1
        )
      })
      if (unique) {
        const value = CSS.escape(node.getAttribute(unique) ?? '')
        parts.unshift(
          unique === 'id' && !node.matches('input,select,textarea')
            ? `${node.localName}#${value}`
            : `[${unique}=${value}]`,
        )
        break
      }
    }
    const peers = [...(node.parentElement?.children ?? [])].filter(
      (peer) => peer.localName === node?.localName,
    )
    parts.unshift(
      peers.length > 1
        ? `${node.localName}:nth-of-type(${peers.indexOf(node) + 1})`
        : node.localName,
    )
  }
  return parts.join(' > ')
}

/** 用示例点击确定列表和行内入口，支持原生表格与会计处待办列表。 */
function listAnchor(element: Element): ListAnchor | undefined {
  const row = element.closest(rowType)
  const root = row?.parentElement
  if (!row || !root || row.closest('thead,nav,header')) return
  const rowSelector =
    [
      'tr',
      '[role=row]',
      '[role=listitem]',
      '[data-row-key]',
      '.list-item',
      'li',
    ].find((selector) => row.matches(selector)) ?? row.localName
  const open = selectorFor(element, row)
  return {
    root: selectorFor(root),
    row: rowSelector === 'tr' ? 'tr:has(td)' : rowSelector,
    ...(open && { open }),
  }
}

/** 独立列表标记可从页内当前聚焦区域或首个可见业务列表推断容器。 */
function visibleList(target: Element): ListAnchor | undefined {
  const candidates = document.querySelectorAll(
    'ul.todo-list[active-name=wait] > li.item,tbody > tr:has(td),[role=row]:has([role=cell]),[role=listitem],.list-item',
  )
  for (const node of [target, ...candidates]) {
    if (!node.getClientRects().length) continue
    const anchor = listAnchor(node)
    if (anchor) return { root: anchor.root, row: anchor.row }
  }
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  allFrames: true,
  runAt: 'document_start',
  main(ctx) {
    let session: string | null = null
    let updating = false
    let pendingFill:
      | {
          action: Extract<Action, { action: 'fill' }> | PageOperation
          session: string
        }
      | undefined
    let fillTimer: number | undefined
    let fillWrite: Promise<boolean> | undefined
    const status = async () => {
      if (updating || document.visibilityState !== 'visible') return
      updating = true
      try {
        const next = await sendServerMessage('replayRecordingSession')
        session = next
      } catch {
        session = null
      } finally {
        updating = false
      }
    }
    const submit = async (action: Action, currentSession = session) => {
      if (!currentSession) return false
      try {
        return await sendServerMessage('recordReplayAction', {
          session: currentSession,
          action,
        })
      } catch (error) {
        // biome-ignore lint/suspicious/noConsole: 录制错误仅写本机控制台，避免输出页面值。
        console.warn(new Date().toISOString(), '提交浏览器录制动作失败', {
          function: 'sendReplayAction',
          action: 'operation' in action ? action.operation : action.action,
          type: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        })
        return false
      }
    }
    const flushFill = () => {
      window.clearTimeout(fillTimer)
      const pending = pendingFill
      pendingFill = undefined
      if (pending && pending.session === session) {
        fillWrite = submit(pending.action, pending.session)
      }
      return fillWrite
    }
    const send = (action: Action, currentSession = session) => {
      void flushFill()
      return submit(action, currentSession)
    }
    ctx.onInvalidated(() => window.clearTimeout(fillTimer))
    const mark = async (
      kind: ReplayMarkerKind,
      target: Element,
      currentSession = session,
    ) => {
      const accepted = await send(
        {
          action: 'mark',
          kind,
          ...(kind === 'list' && { list: visibleList(target) }),
        },
        currentSession,
      )
      showMarker(kind, accepted)
      return accepted
    }
    ctx.onInvalidated(
      onRuntimeMessage(RuntimeMessageType.refreshRecordingSession, status),
    )
    ctx.onInvalidated(
      onRuntimeMessage(RuntimeMessageType.flushRecordingInput, async () => {
        await flushFill()
      }),
    )
    ctx.onInvalidated(
      onRuntimeMessage(
        RuntimeMessageType.markRecordingPage,
        async ({ data }) => {
          if (document.visibilityState !== 'visible') return false
          const currentSession = await sendServerMessage(
            'replayRecordingSession',
          ).catch(() => null)
          return mark(
            data,
            document.activeElement ?? document.documentElement,
            currentSession,
          )
        },
      ),
    )
    const eventTarget = (event: Event) =>
      event
        .composedPath()
        .find((item): item is Element => item instanceof Element)
    const listen = <K extends keyof WindowEventMap>(
      type: K,
      listener: (event: WindowEventMap[K]) => void,
    ) => {
      window.addEventListener(type, listener, true)
      ctx.onInvalidated(() => window.removeEventListener(type, listener, true))
    }
    registerPageOperations(
      listen,
      eventTarget,
      selectorFor,
      (operation) => {
        if (['hover', 'scroll', 'select_text'].includes(operation.operation))
          void submit(operation)
        else void send(operation)
      },
      () => session,
      (cleanup) => ctx.onInvalidated(cleanup),
    )
    listen('focus', status)
    listen('click', (event) => {
      const node = eventTarget(event)
      if (!session || !event.isTrusted || !node || event.button !== 0) return
      const target =
        node.closest(
          'a,button,[role=button],[role=link],input,select,textarea,summary,label,[onclick]',
        ) ?? node
      void send({
        action: 'click',
        selector: selectorFor(target),
        list: listAnchor(target),
        details: targetOperationDetails(target),
      })
    })
    listen('change', (event) => {
      const target = eventTarget(event)
      if (!event.isTrusted || !target || !session) return
      if (target instanceof HTMLSelectElement) {
        const details = recordedInputDetails(target)
        const optionLabel =
          target.selectedOptions[0]?.label.trim().slice(0, 160) || undefined
        if (details.input.kind === 'protected' || target.value.length > 512) {
          void send({
            operation: 'select_option',
            selector: selectorFor(target),
            details:
              details.input.kind === 'protected'
                ? details
                : { ...details, optionLabel },
          })
          return
        }
        void send({
          action: 'select',
          selector: selectorFor(target),
          value: target.value,
          details: { ...details, optionLabel },
        })
      }
    })
    listen('focusout', () => {
      void flushFill()
    })
    listen('pagehide', () => {
      void flushFill()
    })
    listen('blur', (event) => {
      if (event.target === window) void flushFill()
    })
    listen('input', (event) => {
      const target = eventTarget(event)
      if (
        !event.isTrusted ||
        !target ||
        !session ||
        !target.matches(
          'input:not([type=checkbox],[type=radio],[type=file],[type=hidden]),textarea,[contenteditable=true]',
        )
      )
        return
      if (event instanceof InputEvent && event.isComposing) return
      const details = recordedInputDetails(target)
      const selector = selectorFor(target)
      const action: NonNullable<typeof pendingFill>['action'] =
        details.input.kind === 'text' && details.input.value === ''
          ? { operation: 'clear', selector, details }
          : { action: 'fill', selector, details }
      if (pendingFill?.action.selector !== selector) void flushFill()
      pendingFill = { action, session }
      window.clearTimeout(fillTimer)
      fillTimer = window.setTimeout(flushFill, 260)
    })
    listen('keydown', (event) => {
      if (!session || !event.isTrusted || event.isComposing) return
      const target = eventTarget(event)
      if (!target) return
      const kind = replayMarkerShortcut(event)
      if (kind) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!event.repeat) void mark(kind, target)
      } else if (
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'Enter' ||
          event.key === 'Escape' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowUp')
      ) {
        void send({
          action: 'press',
          selector: selectorFor(target),
          key: event.key,
          details: targetOperationDetails(target),
        })
      } else {
        const key = operationKey(event, target)
        if (key)
          void send({
            operation: 'press_key',
            selector: selectorFor(target),
            key,
            details: targetOperationDetails(target),
          })
      }
    })
    const timer = window.setInterval(() => void status(), 500)
    ctx.onInvalidated(() => window.clearInterval(timer))
    void status()
  },
})

/** 标记反馈避免遮挡表单，关闭后不会作为回放操作保存。 */
function showMarker(kind: 'list' | 'detail', accepted: boolean) {
  if (!document.body) return
  const node = document.createElement('span')
  node.role = 'status'
  node.textContent = accepted
    ? kind === 'list'
      ? '已标记列表'
      : '已标记详情采集点'
    : '未能保存标记，请确认录制仍在进行'
  node.style.cssText =
    'position:fixed;bottom:20px;right:20px;z-index:2147483647;padding:10px;color:white;background:#152440;border-radius:6px;pointer-events:none'
  document.body.append(node)
  setTimeout(() => node.remove(), 1800)
}
