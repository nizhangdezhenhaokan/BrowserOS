/** 提取 DeepSeek ConversationSession 和 PluginsSettingsSection，MIT 来源见 vendor/deepseek-harness。 */
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react'
import {
  expertTabId,
  type SlotRegistrar,
  type SlotRegistry,
} from '../slots/registry'
import {
  SlotErrorBoundary,
  SlotOutlet,
  useSlotEntries,
} from '../slots/SlotOutlet'
import type { ExpertTabSelection } from '../store/expert-tabs'

const name = 'sidebar.expert-tabs'
const overview = { id: 'overview', label: '概览' }

/** 只滚动目录内部。异步正文撑开后让首行随标签可见，用户已滚开时不抢回位置。 */
function revealTab(panel: HTMLDivElement | null) {
  const tabs = panel?.parentElement
  const body = tabs?.closest<HTMLElement>('.agent-list-body')
  if (!panel || !tabs || !body?.clientHeight) return
  const reveal = (initial: boolean) => {
    const bounds = body.getBoundingClientRect()
    const rect = tabs.getBoundingClientRect()
    if (!initial && rect.top >= bounds.bottom) return
    if (rect.bottom > bounds.bottom && rect.top > bounds.top + 4)
      body.scrollTop += rect.top - bounds.top - 4
  }
  reveal(true)
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => reveal(false))
  observer.observe(panel)
  return () => observer.disconnect()
}

export interface ExpertTabBinding {
  readonly pluginId: string
  readonly key?: string
  readonly expertId?: string
  readonly expertRevision?: string
  register(slots: SlotRegistrar, expertId: string): void
}

interface Shell {
  readonly registry: SlotRegistry
  readonly bindings: readonly ExpertTabBinding[]
  readonly onConflict: (error: unknown) => void
}

// 注册表只由 Shell 注入，业务组件只拿到当前版本的读取函数。
const Context = createContext<Shell | null>(null)
export const ExpertTabsShell = Context.Provider

type Props = ExpertTabSelection & { children: ReactNode }

const idleSubscribe = () => () => {}
const unmanaged = () => undefined
export function ExpertTabs(props: Props) {
  const dynamic = useSyncExternalStore(
    props.presentation?.subscribe ?? idleSubscribe,
    props.presentation?.getSnapshot ?? unmanaged,
  )
  const shell = useContext(Context)
  if (!shell) return props.children
  return (
    <SlotErrorBoundary fallback={props.children}>
      <BoundTabs
        {...props}
        {...shell}
        bindings={dynamic?.tabs ?? shell.bindings}
      />
    </SlotErrorBoundary>
  )
}

// 受管标签只认本次激活真正注册成功的入口。相同 ID 的占位项不能取得技能读取函数。
function registerTab(
  binding: ExpertTabBinding,
  slots: SlotRegistrar,
  registry: SlotRegistry,
  expertId: string,
  owned: WeakSet<object>,
) {
  if (!binding.key) throw new Error('缺少标签标识')
  const id = expertTabId(binding.pluginId, expertId, binding.key)
  binding.register(
    {
      register(entry) {
        if (entry.name !== name || entry.id !== id)
          throw new Error('标签与受信清单不符')
        const dispose = slots.register(entry)
        const installed = registry
          .entries(name)
          .find((e) => e.options.id === id)
        if (installed) owned.add(installed)
        return dispose
      },
      inject() {
        throw new Error('当前面板只接受已声明的专家标签')
      },
    },
    expertId,
  )
}
/** React 清理子按钮的 ref 早于父布局效果。实际撤下标签时才归还焦点。 */
function restoreSelectionOnRemoval(element: HTMLDivElement | null) {
  if (!element) return
  return () => {
    const doc = element.ownerDocument
    if (!element.contains(doc.activeElement)) return
    const fallback = element
      .closest('.agent-list-body')
      ?.querySelector<HTMLElement>('.agent-list-choices [aria-pressed=true]')
    queueMicrotask(() => {
      if (
        !element.isConnected &&
        fallback?.isConnected &&
        (!doc.activeElement || doc.activeElement === doc.body)
      )
        fallback.focus({ preventScroll: true })
    })
  }
}

function BoundTabs({
  registry,
  presentation,
  bindings,
  onConflict,
  expertId,
  expertRevision,
  readSkills,
  selectedId,
  select,
  children,
}: Props & Shell) {
  const tabsId = useId()
  const owned = useRef(new WeakSet<object>())
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  useLayoutEffect(() => {
    const disposers: Array<() => void> = []
    const activated = new WeakSet<object>()
    owned.current = activated
    const release = () => {
      for (const dispose of disposers) dispose()
    }
    for (const binding of bindings) {
      if (
        (binding.expertId !== undefined && binding.expertId !== expertId) ||
        (binding.expertRevision !== undefined &&
          binding.expertRevision !== expertRevision)
      )
        continue
      try {
        disposers.push(
          registry.activate(binding.pluginId, (slots) =>
            presentation
              ? registerTab(binding, slots, registry, expertId, activated)
              : binding.register(slots, expertId),
          ),
        )
      } catch (error) {
        try {
          onConflict(error)
        } catch (reportError) {
          // 错误边界接管前，本轮挂载尚未向 React 返回清理函数。
          release()
          throw reportError
        }
      }
    }
    return release
  }, [registry, bindings, expertId, expertRevision, onConflict, presentation])
  const entries = useSlotEntries(registry, name)
  const rows = [overview]
  for (const entry of entries) {
    const { id, label } = entry.options
    if (
      id?.split('/')[1] !== expertId ||
      (presentation && !owned.current.has(entry))
    )
      continue
    const text = resolveSlotLabel(label)
    if (text) rows.push({ id, label: text })
  }
  // 概览按固定 ID 回退，迟到或排序靠前的贡献不能抢走选择。
  const active = rows.find((row) => row.id === selectedId) ?? overview
  useEffect(() => {
    // 首次渲染可能早于上面的注册。只有真实撤销才放弃此前选中的标签。
    if (
      selectedId &&
      entries === registry.entries(name) &&
      !entries.some((entry) => entry.options.id === selectedId)
    )
      select(undefined)
  }, [entries, registry, selectedId, select])
  if (rows.length === 1) return children
  return (
    <div
      key="expert-tabs"
      className="expert-tabs"
      ref={restoreSelectionOnRemoval}
    >
      <div role="tablist" aria-label="专家能力">
        {rows.map((row, index) => {
          const selected = row === active
          return (
            <button
              key={row.id}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              id={`${tabsId}-tab-${row.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${tabsId}-panel-${row.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(row === overview ? undefined : row.id)}
              onKeyDown={(event) => {
                let nextIndex: number
                switch (event.key) {
                  case 'ArrowRight':
                    nextIndex = (index + 1) % rows.length
                    break
                  case 'ArrowLeft':
                    nextIndex = (index - 1 + rows.length) % rows.length
                    break
                  case 'Home':
                    nextIndex = 0
                    break
                  case 'End':
                    nextIndex = rows.length - 1
                    break
                  default:
                    return
                }
                event.preventDefault()
                const nextRow = rows[nextIndex]
                select(nextRow === overview ? undefined : nextRow?.id)
                tabRefs.current[nextIndex]?.focus()
              }}
            >
              {row.label}
            </button>
          )
        })}
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          ref={row === active ? revealTab : null}
          id={`${tabsId}-panel-${row.id}`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-tab-${row.id}`}
          hidden={row !== active}
        >
          {row === active &&
            (row === overview ? (
              children
            ) : (
              <SlotOutlet
                registry={registry}
                name={name}
                only={row.id}
                ownerProps={{ expertId, expertRevision, readSkills }}
                fallback={children}
              />
            ))}
        </div>
      ))}
    </div>
  )
}
