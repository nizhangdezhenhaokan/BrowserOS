import type {
  SkillVersionReference,
  TurnSkillBinding,
} from '@browseros/harness-core-api/configuration'
import { MAX_TURN_SKILLS } from '@browseros/harness-core-api/configuration-data'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import {
  matchesLocalFileVersion,
  type OpenWorkspaceFile,
  readLocalWorkspaceText,
} from '@browseros/harness-fs/backends/local-read'
import { parseSkillDocument } from './loaders/frontmatter'
import {
  discoverLocalSkills,
  type SkillRoot,
  skillDigest,
} from './loaders/local'

type Candidate = Awaited<ReturnType<typeof discoverLocalSkills>>[number]
type ProfileSnapshot = {
  readonly revision: number
  readonly entries: ReadonlyMap<string, Candidate>
}

export interface SkillAccess {
  readonly principal: ExecutionPrincipal
  readonly authorization: ExecutionAuthorization
}

export interface SkillCatalogOptions {
  readonly hostEpoch: string
  readonly profiles: readonly {
    readonly profileId: string
    readonly roots: readonly SkillRoot[]
  }[]
  /** 当前 Profile、主体与策略范围对这个具体版本的权威判断。 */
  readonly isAllowed: (
    access: SkillAccess,
    skill: SkillVersionReference,
  ) => boolean
  /** 可选的用户查看授权与发现白名单。模型不能借用用户查看权。 */
  readonly canInspect?: (
    access: SkillAccess,
    skill: SkillVersionReference,
  ) => boolean
  readonly include?: (profileId: string, id: string) => boolean
  readonly maxFileBytes?: number
  readonly openFile?: OpenWorkspaceFile
}

export type SkillReadFailure =
  | 'unavailable'
  | 'changed'
  | 'cancelled'
  | 'too-large'

/** 对外只传稳定错误类别。 */
export class SkillReadError extends Error {
  constructor(readonly code: SkillReadFailure) {
    super('技能版本无法读取')
  }
}

export function createSkillCatalog({
  hostEpoch,
  profiles,
  isAllowed,
  canInspect,
  include,
  maxFileBytes = 16_384,
  openFile,
}: SkillCatalogOptions) {
  if (
    !hostEpoch ||
    typeof isAllowed !== 'function' ||
    profiles.length > 128 ||
    !Number.isSafeInteger(maxFileBytes) ||
    maxFileBytes < 1 ||
    maxFileBytes > 65_536
  )
    throw new Error('技能目录选项无效')
  const roots = new Map<string, readonly SkillRoot[]>()
  for (const { profileId, roots: input } of profiles) {
    if (!profileId || roots.has(profileId) || input.length > 8)
      throw new Error('技能根目录配置无效')
    roots.set(
      profileId,
      input
        .map(({ source, path }) => {
          if ((source !== 'user' && source !== 'bundled') || !path)
            throw new Error('技能根目录无效')
          return { source, path }
        })
        .sort(
          (left, right) =>
            Number(left.source === 'bundled') -
            Number(right.source === 'bundled'),
        ),
    )
  }
  const snapshots = new Map<string, ProfileSnapshot>()
  const refreshing = new Set<string>()

  function visible(access: SkillAccess, entry: Candidate, viewer?: 'viewer') {
    if (viewer === 'viewer')
      return (
        canInspect?.(access, entry.reference) === true &&
        matchesLocalFileVersion(
          entry.root,
          entry.relativePath,
          entry.fileVersion,
        )
      )
    return entry.modelInvocable && isAllowed(access, entry.reference) === true
  }
  function current(
    access: SkillAccess,
    reference: SkillVersionReference,
    viewer?: 'viewer',
  ) {
    const candidate = snapshots
      .get(access.principal.profileId)
      ?.entries.get(reference.skillId)
    if (
      candidate?.reference.revision === reference.revision &&
      candidate.reference.digest === reference.digest &&
      visible(access, candidate, viewer)
    )
      return candidate
    return undefined
  }

  return Object.freeze({
    hostEpoch,
    /** 显式刷新按 Profile 原子发布。用户根优先，随后为随包根，同级按宿主声明顺序。 */
    async refresh(profileId: string, signal: AbortSignal) {
      const profileRoots = roots.get(profileId)
      if (!profileRoots || refreshing.has(profileId))
        throw new Error('技能目录无法刷新')
      signal.throwIfAborted()
      refreshing.add(profileId)
      try {
        const previous = snapshots.get(profileId)
        const entries = new Map<string, Candidate>()
        for (const [index, root] of profileRoots.entries()) {
          const candidates = await discoverLocalSkills(
            root,
            index,
            maxFileBytes,
            signal,
            openFile,
            include ? (id) => include(profileId, id) : undefined,
          )
          for (const candidate of candidates) {
            const { skillId, revision } = candidate.reference
            if (entries.has(skillId)) continue
            const old = previous?.entries.get(skillId)
            entries.set(
              skillId,
              old?.reference.revision === revision ? old : candidate,
            )
            if (entries.size > MAX_TURN_SKILLS)
              throw new Error('技能目录超出容量')
          }
        }
        signal.throwIfAborted()
        if (
          previous &&
          previous.entries.size === entries.size &&
          [...entries].every(
            ([id, entry]) => previous.entries.get(id) === entry,
          )
        )
          return previous.revision
        const revision = (previous?.revision ?? 0) + 1
        if (!Number.isSafeInteger(revision))
          throw new Error('技能目录版本超出容量')
        snapshots.set(profileId, { revision, entries })
        return revision
      } finally {
        refreshing.delete(profileId)
      }
    },
    /** 接纳时捕获非秘密引用，执行时通过同一 Profile 重新核对当前授权。 */
    capture(
      access: SkillAccess,
      viewer?: 'viewer',
    ): TurnSkillBinding | undefined {
      const snapshot = snapshots.get(access.principal.profileId)
      if (!snapshot) return undefined
      const entries = [...snapshot.entries.values()]
        .filter((entry) => visible(access, entry, viewer))
        .map((entry) => entry.reference)
      return Object.freeze({
        catalogRevision: snapshot.revision,
        entries: Object.freeze(entries),
      })
    },
    describe(
      access: SkillAccess,
      binding: TurnSkillBinding,
      viewer?: 'viewer',
    ) {
      return binding.entries.flatMap((reference) => {
        const entry = current(access, reference, viewer)
        return entry
          ? [
              {
                skillId: reference.skillId,
                name: entry.name,
                description: entry.description,
                ...(viewer && { modelDisabled: !entry.modelInvocable }),
              },
            ]
          : []
      })
    },
    /** 文件读取全程核对原目录项和活跃调用，换版后的条目不能接手原读取。 */
    async load(
      access: SkillAccess,
      reference: SkillVersionReference,
      assertOwner: () => void,
      viewer?: 'viewer',
    ) {
      assertOwner()
      const entry = current(access, reference, viewer)
      if (!entry) throw new SkillReadError('unavailable')
      const assertCurrent = () => {
        assertOwner()
        if (current(access, reference, viewer) !== entry)
          throw new SkillReadError('unavailable')
      }
      try {
        const { text } = await readLocalWorkspaceText(
          entry.root,
          entry.relativePath,
          maxFileBytes,
          assertCurrent,
          openFile,
          entry.fileVersion,
        )
        const digest = skillDigest(text)
        assertCurrent()
        if (digest !== reference.digest) throw new SkillReadError('changed')
        return { body: parseSkillDocument(text).body, assertCurrent }
      } catch (error) {
        assertCurrent()
        if (error instanceof SkillReadError) throw error
        throw new SkillReadError('changed')
      }
    },
  })
}

export type SkillCatalog = ReturnType<typeof createSkillCatalog>
