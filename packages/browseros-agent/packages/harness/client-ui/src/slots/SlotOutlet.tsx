/** 适配 DeepSeek web-react/scoped-slots.tsx，MIT 许可及来源见 vendor/deepseek-harness。 */
import type {
  SlotComponent,
  StoredEntry,
} from '@deepseek-ai/dsh-client-ui-slots'
import {
  Component,
  type ReactNode,
  Suspense,
  useCallback,
  useSyncExternalStore,
} from 'react'
import type { SlotRegistry } from './registry'
import type { SlotMap, SlotName, SlotProps, SlotWithOwner } from './slot-map'

type SlotOutletProps = {
  [K in SlotName]: {
    registry: SlotRegistry
    name: K
    fallback?: ReactNode
  } & (K extends SlotWithOwner
    ? { ownerProps: SlotProps<K> }
    : { ownerProps?: never }) &
    (SlotMap[K]['kind'] extends 'keyed'
      ? { entryKey: string; schemaVersion: number }
      : { entryKey?: never; schemaVersion?: never }) &
    (K extends 'sidebar.expert-tabs' ? { only: string } : { only?: never })
}[SlotName]

// 同一 id 卸载再注册也必须重建组件状态和错误边界。
let nextEntryKey = 0
const entryKeys = new WeakMap<StoredEntry, number>()
function entryKeyOf(entry: StoredEntry) {
  let key = entryKeys.get(entry)
  if (key === undefined) {
    key = nextEntryKey++
    entryKeys.set(entry, key)
  }
  return key
}

export class SlotErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export function useSlotEntries(registry: SlotRegistry, name: SlotName) {
  const subscribe = useCallback(
    (listener: () => void) => registry.subscribe(name, listener),
    [registry, name],
  )
  // 适配层不开放 priority，同一位置的原始 entries 已经是稳定、有序的唯一快照。
  const getSnapshot = () => registry.entries(name)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function SlotOutlet(props: SlotOutletProps) {
  const { name, registry, ownerProps, fallback = null } = props
  const entries = useSlotEntries(registry, name)

  function render(entry: StoredEntry) {
    const Entry = entry.component as SlotComponent<object>
    return (
      <SlotErrorBoundary key={entryKeyOf(entry)} fallback={fallback}>
        <Suspense fallback={fallback}>
          <Entry {...ownerProps} />
        </Suspense>
      </SlotErrorBoundary>
    )
  }

  if (name === 'sidebar.expert-result') {
    const entry = entries.find((item) => item.options.key === props.entryKey)
    const { result } = props.ownerProps
    return entry &&
      result.schemaVersion === props.schemaVersion &&
      registry.matchesResult(entry, result.target, props.schemaVersion)
      ? render(entry)
      : fallback
  }
  // 适配上游 scoped-slots 的 only 过滤。未选中的业务组件不能取得读取函数。
  if (name === 'sidebar.expert-tabs') {
    if (
      typeof props.only !== 'string' ||
      props.only.split('/')[1] !== props.ownerProps.expertId
    )
      return fallback
    const entry = entries.find((item) => item.options.id === props.only)
    return entry ? render(entry) : fallback
  }
  return entries.length ? entries.map(render) : fallback
}
