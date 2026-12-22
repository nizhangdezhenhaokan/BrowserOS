import {
  EXPERT_ID,
  EXPERT_REVISION,
} from '@browseros/harness-protocol/app/agent'
import {
  type PropsRenderSlots,
  type SlotComponent,
  SlotCore,
  type StoredEntry,
} from '@deepseek-ai/dsh-client-ui-slots'
import type { ExpertResultTarget } from '../store/expert-result'
import {
  type SlotContribution,
  type SlotName,
  type SlotProps,
  sidebarSlots,
} from './slot-map'

type Dispose = () => void
export interface SlotRegistrar {
  register(entry: SlotContribution): Dispose
  inject(entry: SlotContribution, onConflict: (error: unknown) => void): Dispose
}

function assertSlot(name: SlotName) {
  if (typeof name !== 'string' || !Object.hasOwn(sidebarSlots, name))
    throw new Error(`未知侧边栏位置 ${name}`)
}

function checkId(value: string) {
  if (typeof value !== 'string' || !value || value.trim() !== value)
    throw new Error('Slot 标识不能为空或带首尾空格')
}

/** 标签身份只由本地注册者、已选专家 ID 和本地视图组成，版本不参与占位。 */
export function expertTabId(
  pluginId: string,
  expertId: string,
  viewId: string,
) {
  const localId = /^[A-Za-z0-9_.-]{1,128}$/u
  checkId(pluginId)
  checkId(expertId)
  checkId(viewId)
  if (
    !localId.test(pluginId) ||
    !EXPERT_ID.test(expertId) ||
    !localId.test(viewId)
  )
    throw new Error('专家标签标识无效')
  return `${pluginId}/${expertId}/${viewId}`
}

function validate(owner: string, entry: SlotContribution) {
  assertSlot(entry.name)
  if (typeof entry.component !== 'function') throw new Error('需要本地组件')
  if (entry.name === 'sidebar.expert-result') {
    checkId(entry.key)
    const { target } = entry
    if (
      !target ||
      typeof target.expertId !== 'string' ||
      !EXPERT_ID.test(target.expertId) ||
      typeof target.expertRevision !== 'string' ||
      !EXPERT_REVISION.test(target.expertRevision) ||
      !['first', 'query', 'cancel'].includes(target.origin) ||
      !Number.isSafeInteger(target.version) ||
      target.version < 1
    )
      throw new Error('无效的专家结果绑定')
    if (!Number.isSafeInteger(entry.schemaVersion) || entry.schemaVersion < 1)
      throw new Error('无效的 renderer schemaVersion')
  } else {
    checkId(entry.id)
    if (entry.name === 'sidebar.expert-tabs') {
      const [, expertId, viewId] = entry.id.split('/')
      if (
        !expertId ||
        !viewId ||
        entry.id !== expertTabId(owner, expertId, viewId)
      )
        throw new Error('专家标签与注册者不匹配')
      checkId(entry.label)
    }
    if (entry.order !== undefined && !Number.isFinite(entry.order))
      throw new Error('无效的 Slot order')
  }
}

// root 只绑定声明的生命周期。布局由扩展直接渲染，业务贡献无权替换。
function SidebarRoot(_props: PropsRenderSlots<SlotName>) {
  return null
}

/** 每个 Shell 实例独立持有一个 SlotCore，插件只拿到当前实例的注册面。 */
export class SlotRegistry {
  readonly #core = new SlotCore()
  readonly #renderers = new WeakMap<
    StoredEntry,
    {
      target: ExpertResultTarget
      schemaVersion: number
    }
  >()

  declare(...names: [SlotName, ...SlotName[]]): Dispose {
    const children: Partial<typeof sidebarSlots> = {}
    for (const name of names) {
      assertSlot(name)
      if (Object.hasOwn(children, name)) throw new Error(`重复声明 ${name}`)
      Object.assign(children, { [name]: sidebarSlots[name] })
    }
    return this.#core.register(
      { name: 'root', registrant: 'sidebar', children },
      SidebarRoot,
    )
  }

  /** 同步激活失败时一并撤销本次已注册的贡献和等待中的声明。 */
  activate(owner: string, apply: (slots: SlotRegistrar) => void): Dispose {
    checkId(owner)
    const releases = new Set<Dispose>()
    let active = true
    const dispose = () => {
      active = false
      for (const release of releases) release()
    }
    const track = (setup: () => Dispose) => {
      if (!active) throw new Error('Slot 注册实例已释放')
      const release = setup()
      const remove = () => {
        if (releases.delete(remove)) release()
      }
      releases.add(remove)
      return remove
    }
    try {
      apply({
        register: (entry) =>
          track(() => {
            const contribution = { ...entry }
            validate(owner, contribution)
            return this.#register(owner, contribution)
          }),
        inject: (entry, onConflict) =>
          track(() => this.#inject(owner, { ...entry }, onConflict)),
      })
    } catch (error) {
      dispose()
      throw error
    }
    return dispose
  }

  #register(owner: string, entry: SlotContribution): Dispose {
    // 固定使用默认 priority。只拷贝允许的字段，动态调用也不能覆盖或声明子位置。
    const { name, component } = entry
    if (name === 'sidebar.expert-result') {
      const release = this.#core.register(
        { name, key: entry.key, registrant: owner },
        component,
      )
      const stored = this.#core
        .entries(name)
        .find((e) => e.options.key === entry.key)
      if (stored)
        this.#renderers.set(stored, {
          target: entry.target,
          schemaVersion: entry.schemaVersion,
        })
      return release
    }
    // SlotContribution 已按 name 逐项约束组件，调用上游泛型时合并同为 list 的分支。
    return this.#core.register(
      {
        name,
        id: entry.id,
        order: entry.order ?? 0,
        registrant: owner,
        ...(entry.name === 'sidebar.expert-tabs' && { label: entry.label }),
      },
      component as SlotComponent<SlotProps<typeof name>>,
    )
  }

  // 沿用 DeepSeek SlotRegistry.inject 的同步声明订阅。迟到冲突只撤销该等待，
  // 不从 SlotCore 的声明通知中抛出，确保 Shell 能取得 root 的撤销句柄。
  #inject(
    owner: string,
    entry: SlotContribution,
    onConflict: (error: unknown) => void,
  ): Dispose {
    validate(owner, entry)
    const { name } = entry
    let release: Dispose | undefined
    let stopped = false
    const reconcile = () => {
      release?.()
      release = undefined
      if (this.#core.spec(name)) release = this.#register(owner, entry)
    }
    reconcile()
    const unsubscribe = this.#core.subscribeDeclaration(name, () => {
      try {
        reconcile()
      } catch (error) {
        unsubscribe()
        queueMicrotask(() => {
          if (!stopped) onConflict(error)
        })
      }
    })
    return () => {
      stopped = true
      unsubscribe()
      release?.()
    }
  }

  subscribe(name: SlotName, listener: () => void): Dispose {
    assertSlot(name)
    return this.#core.subscribe(name, listener)
  }

  entries(name: SlotName) {
    assertSlot(name)
    return this.#core.entries(name)
  }

  schemaVersion(entry: StoredEntry) {
    return this.#renderers.get(entry)?.schemaVersion
  }

  /** 只有本次注册的对象能接收快照。同名、同版本的冲突占位也不能取得正文。 */
  matchesResult(
    entry: StoredEntry,
    target: ExpertResultTarget,
    schemaVersion: number,
  ) {
    const registered = this.#renderers.get(entry)
    return (
      !!registered &&
      registered.target === target &&
      registered.schemaVersion === schemaVersion
    )
  }
}
