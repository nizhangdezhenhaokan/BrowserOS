import { watch } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { catalogDescription } from '@browseros/harness-context/data'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  SKILL_PREVIEW_BYTES,
  type SkillListItem,
  type SkillListParams,
  type SkillListResult,
  type SkillReadParams,
} from '@browseros/harness-protocol/app/skill'
import {
  createSkillCatalog,
  type SkillCatalogOptions,
} from '@browseros/harness-skill/registry'

export interface SkillDirectoryOptions {
  principal: ExecutionPrincipal
  roots: SkillCatalogOptions['profiles'][number]['roots']
  grants: readonly { skillId: string; read: boolean }[]
  valid: () => boolean
  onRevoke: (revoke: () => void) => () => void
  openFile?: SkillCatalogOptions['openFile']
}

export const skillListScope = {
  scopeId: 'native-skill-list',
  policyRevision: '1',
} as const
export const skillReadScope = {
  scopeId: 'native-skill-read',
  policyRevision: '1',
} as const

// 文件内容不参与认证。允许显示的文档也先去除常见凭据字段、绝对位置，再计算截断预算。
export function publicSkillText(value: string) {
  return value
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
      '[已隐藏]',
    )
    .replace(
      /(?:authorization|api[_-]?key|(?:access|refresh|oauth|id)[_-]?token|password|secret|cookie|endpoint|base[_-]?url)["']?\s*[:=]\s*[^\r\n]*|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}/giu,
      '[已隐藏]',
    )
    .replace(
      /(?:\b[a-z][\w+.-]*:(?:\\?\/){2}|[a-z]:[\\/]|\\\\|(?<![\w<])\/(?=[\p{L}\p{N}._/-])|\b(?:localhost|(?:\d{1,3}\.){3}\d{1,3})\b|\[[\da-f:]*:[\da-f:]+\])[^\r\n"'<>]*/giu,
      '[位置已隐藏]',
    )
}

// 目录上限按 UTF-16 计，不能在表情的代理对中间交付残缺字符。
function label(text: string, limit: number) {
  return catalogDescription(publicSkillText(text), limit).replace(
    /\p{Cs}/gu,
    '',
  )
}

function preview(value: string) {
  const input = publicSkillText(value)
  if (Buffer.byteLength(JSON.stringify(input)) <= SKILL_PREVIEW_BYTES)
    return { body: input, truncated: false }
  let remaining = SKILL_PREVIEW_BYTES - 2
  let length = 0
  for (const char of input) {
    remaining -= Buffer.byteLength(JSON.stringify(char)) - 2
    if (remaining < 0) break
    length += char.length
  }
  return { body: input.slice(0, length), truncated: true }
}

/** 文件观察只触发原目录的有界重建。失败不替换已发布快照，旧文件仍须通过实时身份检查。 */
export function createSkillDirectory(
  hostEpoch: string,
  options: SkillDirectoryOptions,
) {
  const { profileId, subjectId } = options.principal
  const grants = new Map(
    options.grants
      .filter((item) => item.skillId !== 'trigger-finance-audit')
      .map((item) => [item.skillId, item.read]),
  )
  const listeners = new Set<() => void>()
  const lifetime = new AbortController()
  const releases: Array<() => void> = []
  let pending: Promise<void> | undefined
  let dirty = false
  let generation = 0
  const enabled = () => !lifetime.signal.aborted && options.valid()
  const catalog = createSkillCatalog({
    hostEpoch,
    profiles: [{ profileId, roots: options.roots }],
    ...(options.openFile && { openFile: options.openFile }),
    include: (_, id) => grants.has(id),
    isAllowed: () => false,
    canInspect: ({ principal, authorization }, ref) =>
      enabled() &&
      principal.profileId === profileId &&
      principal.subjectId === subjectId &&
      authorization.readOnly &&
      authorization.policyRevision === '1' &&
      (authorization.scopeId === skillListScope.scopeId
        ? grants.has(ref.skillId)
        : authorization.scopeId === skillReadScope.scopeId &&
          grants.get(ref.skillId) === true),
  })
  function invalidate() {
    generation++
    for (const listener of [...listeners]) listener()
  }
  function stop() {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    for (const close of releases.splice(0)) close()
    invalidate()
    listeners.clear()
  }
  function refresh() {
    if (!enabled()) return Promise.resolve()
    dirty = true
    if (pending) return pending
    pending = (async () => {
      while (dirty && enabled()) {
        dirty = false
        try {
          await catalog.refresh(profileId, lifetime.signal)
        } catch {
          // 坏更新保留上一个完整目录。每个旧条目还须核对原授权与文件版本。
        }
      }
    })().finally(() => {
      pending = undefined
      if (dirty && enabled()) void refresh()
      if (enabled()) invalidate()
    })
    return pending
  }
  async function start() {
    if (!enabled() || releases.length) return
    try {
      releases.push(options.onRevoke(stop))
      for (const { path } of options.roots) {
        const watcher = watch(path, { recursive: true }, (_event, name) => {
          // 根本身或平台未提供文件名时保守失效。其他技能和文档附件不得产生跨页可见提示。
          if (name) {
            const [id, file, extra] = name.toLowerCase().split(/[\\/]/u)
            if (id && id !== 'skill.md' && !grants.has(id)) return
            if (extra !== undefined || (file && file !== 'skill.md')) return
          }
          if (!enabled()) {
            stop()
            return
          }
          invalidate()
          void refresh()
        })
        watcher.on('error', stop)
        releases.push(() => watcher.close())
      }
      await refresh()
    } catch {
      stop()
    }
  }
  function allowed(
    scope: PersistenceScope,
    policy: typeof skillListScope | typeof skillReadScope,
  ) {
    return (
      enabled() &&
      scope.hostEpoch === hostEpoch &&
      scope.access === 'read' &&
      scope.principal.profileId === profileId &&
      scope.principal.subjectId === subjectId &&
      scope.authorization.scopeId === policy.scopeId &&
      scope.authorization.policyRevision === policy.policyRevision
    )
  }
  function page(
    scope: PersistenceScope,
    params: SkillListParams,
  ): SkillListResult | undefined {
    if (!allowed(scope, skillListScope)) return
    const access = {
      principal: scope.principal,
      authorization: { ...scope.authorization, readOnly: true },
    }
    const snapshot = catalog.capture(access, 'viewer')
    if (
      !snapshot ||
      (params.catalogRevision !== undefined &&
        snapshot.catalogRevision !== params.catalogRevision)
    )
      return
    const offset = params.offset ?? 0
    if (offset > 0 && offset >= snapshot.entries.length) return
    const refs = snapshot.entries.slice(offset, offset + 3)
    const descriptions = catalog.describe(
      access,
      { ...snapshot, entries: refs },
      'viewer',
    )
    const items: SkillListItem[] = []
    for (const ref of refs) {
      const entry = descriptions.find((row) => row.skillId === ref.skillId)
      if (!entry) return
      items.push({
        ...ref,
        readable: grants.get(ref.skillId) === true,
        modelDisabled: entry.modelDisabled === true,
        name: label(entry.name, 80),
        description: label(entry.description, 160),
      })
    }
    return {
      catalogRevision: snapshot.catalogRevision,
      offset,
      items,
      nextOffset:
        offset + items.length < snapshot.entries.length
          ? offset + items.length
          : null,
    }
  }
  return {
    hostEpoch,
    start,
    enabled,
    refresh,
    stop,
    async drain() {
      await pending
    },
    canRead: () => enabled() && [...grants.values()].some(Boolean),
    watch(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    async list(
      scope: PersistenceScope,
      params: SkillListParams,
      signal?: AbortSignal,
    ) {
      await pending
      const epoch = generation
      if (signal?.aborted) return
      const data = page(scope, params)
      if (!data) return
      return {
        data,
        canDeliver: () =>
          !signal?.aborted &&
          epoch === generation &&
          isDeepStrictEqual(data, page(scope, params)),
      }
    },
    async read(
      scope: PersistenceScope,
      params: SkillReadParams,
      signal?: AbortSignal,
    ) {
      if (!allowed(scope, skillReadScope) || !grants.get(params.skillId)) return
      const epoch = generation
      const access = {
        principal: scope.principal,
        authorization: { ...scope.authorization, readOnly: true },
      }
      const active = () => !signal?.aborted && epoch === generation && enabled()
      if (
        !active() ||
        catalog.capture(access, 'viewer')?.catalogRevision !==
          params.catalogRevision
      )
        return
      const owner = () => {
        if (!active()) throw new Error('技能已失效')
      }
      try {
        const loaded = await catalog.load(access, params, owner, 'viewer')
        const canDeliver = () => {
          try {
            loaded.assertCurrent()
            return active()
          } catch {
            return false
          }
        }
        if (canDeliver())
          return { data: { ...params, ...preview(loaded.body) }, canDeliver }
      } catch {
        // 不将文件系统错误或文件名投影到协议。
      }
      return undefined
    },
  }
}

export type SkillDirectory = ReturnType<typeof createSkillDirectory>
