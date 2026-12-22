import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ThreadProjectionCheckpoint } from '@browseros/harness-core-api/ports/persistence'
import {
  isTerminalTurnStatus,
  type ThreadTurnReadParams,
  type TurnStatus,
  TurnStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import {
  bindAgentExecutionRead,
  bindThreadTurnLocator,
  bindThreadTurnRead,
} from '../../../boot/src/factories/thread-turn-read'
import {
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  advanceProjectedTurn,
  seedThread,
} from '../fixtures/history-projection'
import { stageTranscriptAdmission } from '../fixtures/thread-transcript'

const threadId = 'root/原:会话'
async function fixture(
  path: string,
  identity: { subjectId?: string; profileId?: string } = {},
) {
  const principal = { ...scope('fixture', 'read').principal, ...identity }
  const { bootstrap } = createNativeProductOptions({
    database: path,
    extensionId: 'a'.repeat(32),
    identity: {
      profileBinding: principal,
      browserEpoch: crypto.randomUUID(),
      launchId: crypto.randomUUID(),
    },
  })
  const {
    hostEpoch,
    core: { callerAccess },
  } = bootstrap
  const caller = {
    type: 'connection',
    session: { ...principal, connectionId: 'one' },
    hostEpoch,
  } as const
  const writer = scope(hostEpoch, 'write')
  const { owner, persistence } = await createSqliteStorage({
    ...sqliteOptions(path, hostEpoch),
    resolveAccess: async (s) =>
      s.authorization.scopeId === writer.authorization.scopeId
        ? { type: 'profile' }
        : bootstrap.storage.resolveAccess(s),
  })
  let reads = 0
  const query = bindThreadTurnRead(callerAccess, {
    async read(...args) {
      const value = await persistence.read(...args)
      reads++
      return value
    },
  })
  let state = await seedThread(persistence, threadId, { scope: writer })
  async function admit(id: string) {
    const commit = await persistence.write(writer, async (tx) => ({
      action: 'commit',
      value: await stageTranscriptAdmission(tx, state.snapshot, hostEpoch, id),
    }))
    if (commit.status !== 'committed')
      throw new Error('测试接纳失败', { cause: commit })
    state = commit.value.state
    return {
      threadId,
      turnId: commit.value.start.turnId,
      throughSeq: state.snapshot.throughSeq,
    }
  }
  async function advance(status: TurnStatus) {
    const last = state.turns.find(
      (t) => t.turnId === state.snapshot.activeTurnId,
    )
    assert(last)
    const ended = isTerminalTurnStatus(status)
    const next = {
      ...last,
      status,
      startedAt: status === 'running' ? 1 : last.startedAt,
      completedAt: ended ? 2 : null,
      error:
        status === 'failed'
          ? { code: 'private', message: '内部错误摘要' }
          : null,
    }
    state = await advanceProjectedTurn(
      writer,
      persistence,
      state,
      next,
      ended
        ? 'turn/settled'
        : last.status === 'created'
          ? 'turn/started'
          : 'turn/status_changed',
    )
    return state
  }
  return {
    owner,
    persistence,
    caller,
    callerAccess,
    admit,
    advance,
    reads: () => reads,
    async read(target: ThreadTurnReadParams) {
      return requireSuccess(await query(caller, target, {}))
    },
    query,
  }
}

test('原根连续接纳的九种持久状态可独立核对，A 离槽后 B 不覆盖其实际终态', () =>
  withSqliteFile(async (path) => {
    const f = await fixture(path)
    try {
      const seen = new Set<TurnStatus>()
      for (const end of [
        'completed',
        'failed',
        'cancelled',
        'interrupted',
      ] as const) {
        const target = await f.admit(end)
        const receipt = await f.read(target)
        expect(receipt.status).toBe('created')
        seen.add(receipt.status)
        const steps: TurnStatus[] =
          end === 'completed'
            ? [
                'running',
                'waiting_approval',
                'running',
                'waiting_remote',
                'running',
                end,
              ]
            : end === 'cancelled'
              ? ['running', 'cancelling', end]
              : ['running', end]
        for (const status of steps) {
          const state: ThreadProjectionCheckpoint = await f.advance(status)
          const view = await f.read(target)
          expect(view).toMatchObject({
            ...target,
            status,
            throughSeq: state.snapshot.throughSeq,
            acceptedSeq: receipt.acceptedSeq,
          })
          expect(Object.keys(view).sort()).toEqual([
            'acceptedSeq',
            'completedAt',
            'createdAt',
            'startedAt',
            'status',
            'threadId',
            'throughSeq',
            'turnId',
          ])
          expect(view.completedAt).toBe(status === end ? 2 : null)
          seen.add(view.status)
        }
      }
      expect([...seen].sort()).toEqual([...TurnStatusSchema.options].sort())
      const active = await f.admit('new')
      expect((await f.read(active)).status).toBe('created')
      const original = { threadId, turnId: 'turn-completed', throughSeq: 2 }
      expect((await f.read(original)).status).toBe('completed')
      expect((await f.read(active)).status).toBe('created')
    } finally {
      await f.owner.close()
    }
  }))

test('精确读取拒绝未来、接纳前、另一执行和跨主体引用，授权不能读取历史、枚举或写入', () =>
  withSqliteFile(async (path) => {
    const f = await fixture(path)
    try {
      const params = await f.admit('a')
      for (const invalid of [
        { throughSeq: 1 },
        { throughSeq: params.throughSeq + 1 },
        { threadId: 'b' },
        { turnId: 'b' },
      ]) {
        expect(
          (await f.query(f.caller, { ...params, ...invalid }, {})).ok,
        ).toBe(false)
      }
      const reads = f.reads()
      for (const change of [{ profileId: 'other' }, { subjectId: 'other' }]) {
        const other = {
          ...f.caller,
          session: { ...f.caller.session, ...change },
        }
        expect((await f.query(other, params, {})).ok).toBe(false)
      }
      expect(f.reads()).toBe(reads)
      const { scope: grant } = requireSuccess(
        await f.callerAccess.resolve(f.caller, {
          method: 'thread/turn/read',
          params,
        }),
      )
      await f.persistence.read(grant, async (view) => {
        expect(await view.turns.read(threadId, 'b')).toBeNull()
        expect(await view.turns.read('b', params.turnId)).toBeNull()
        expect((await view.threads.list({})).items).toEqual([])
        expect(await view.threads.read('other')).toBeNull()
      })
      await expect(
        f.persistence.read(grant, (view) =>
          view.items.history({ threadId, throughSeq: params.throughSeq }),
        ),
      ).rejects.toThrow()
      await expect(
        f.persistence.read(grant, (view) =>
          view.events.read({ threadId, afterSeq: 0 }),
        ),
      ).rejects.toThrow()
      const write = mock(
        async () => ({ action: 'commit', value: null }) as const,
      )
      expect(
        (await f.persistence.write({ ...grant, access: 'write' }, write))
          .status,
      ).toBe('failed')
      expect(write).not.toHaveBeenCalled()
      for (const method of [
        'thread/read',
        'history/read',
        'history/watch',
      ] as const) {
        const request =
          method === 'thread/read'
            ? { method, params: { threadId } }
            : { method, params: { threadId, throughSeq: params.throughSeq } }
        const { scope: other } = requireSuccess(
          await f.callerAccess.resolve(f.caller, request),
        )
        await expect(
          f.persistence.read(other, (view) =>
            view.turns.read(threadId, params.turnId),
          ),
        ).rejects.toThrow()
      }
    } finally {
      await f.owner.close()
    }
  }))

test('事务期间撤权、授权版本轮转或关闭连接，均不交付已经读到的真实状态', () =>
  withSqliteFile(async (path) => {
    const f = await fixture(path)
    try {
      const target = await f.admit('a')
      for (const mode of ['deny', 'revision', 'abort']) {
        let reads = 0
        const lifetime = new AbortController()
        const query = bindThreadTurnRead(
          {
            ...f.callerAccess,
            async resolve(...args) {
              const result = await f.callerAccess.resolve(...args)
              if (++reads === 1 || !result.ok) return result
              if (mode === 'deny')
                return {
                  ok: false,
                  error: {
                    message: '已撤权',
                    data: { code: 'PERMISSION_DENIED', retryable: false },
                  },
                }
              const { scope } = result.value
              return {
                ok: true,
                value: {
                  ...result.value,
                  scope: {
                    ...scope,
                    authorization: {
                      ...scope.authorization,
                      policyRevision: 'next',
                    },
                  },
                },
              }
            },
          },
          {
            async read(...args) {
              const result = await f.persistence.read(...args)
              if (mode === 'abort') lifetime.abort()
              return result
            },
          },
        )
        const reply = query(f.caller, target, { signal: lifetime.signal })
        if (mode === 'abort') await expect(reply).rejects.toThrow()
        else expect((await reply).ok).toBe(false)
      }
    } finally {
      await f.owner.close()
    }
  }))

for (const principal of [
  { subjectId: 'another-user' },
  { profileId: 'another-profile' },
]) {
  test(
    '签名身份有效仍不得查询另一原主体或 Profile 的执行 ' +
      Object.keys(principal)[0],
    () =>
      withSqliteFile(async (path) => {
        const f = await fixture(path, principal)
        try {
          const original = await f.admit('private')
          const result = await f.query(f.caller, original, {})
          expect(f.reads()).toBe(1)
          expect(result.ok).toBe(false)
          if (!result.ok) expect(result.error.data.code).toBe('STALE_RESOURCE')
        } finally {
          await f.owner.close()
        }
      }),
  )
}

test('SQLite 原接纳损坏、缺失、内部委派和专家任务管理引用均不可从线程或执行仓储读到', () =>
  withSqliteFile(async (path) => {
    const f = await fixture(path)
    try {
      const params = await f.admit('exact')
      const { scope: grant } = requireSuccess(
        await f.callerAccess.resolve(f.caller, {
          method: 'thread/turn/read',
          params,
        }),
      )
      const readConfiguration = bindAgentExecutionRead(
        f.callerAccess,
        f.persistence,
      )
      const request = {
        ...params,
        acceptedSeq: (await f.read(params)).acceptedSeq,
      }
      expect(
        requireSuccess(await readConfiguration(f.caller, request, {})).execution
          .driver,
      ).toBe('native-loop')
      await f.persistence.read(grant, async (view) => {
        expect(await view.admissions.execution?.()).toBeNull()
      })
      const blocked = async () => {
        expect((await readConfiguration(f.caller, request, {})).ok).toBe(false)
        await f.persistence.read(grant, async (view) => {
          expect(await view.threads.read(threadId)).toBeNull()
          expect(await view.turns.read(threadId, params.turnId)).toBeNull()
        })
      }
      // 只在独占的临时库中逐项扰动同一条真实接纳，验证 SQL 在返回记录前按原引用收窄。
      using db = new Database(path)
      const admission = db
        .query<{ admission_json: string }, []>(
          'SELECT admission_json FROM harness_admissions',
        )
        .get()
      assert(admission)
      for (const field of [
        'request.threadId',
        'request.clientRequestId',
        'context.execution.threadId',
        'context.execution.turnId',
        'context.lineage.type',
        'receipt.threadId',
        'receipt.turnId',
        'receipt.acceptedSeq',
        'receipt.status',
      ]) {
        db.query(
          "UPDATE harness_admissions SET admission_json=json_set(?, ?, 'other')",
        ).run(admission.admission_json, `$.${field}`)
        await blocked()
      }
      db.query('UPDATE harness_admissions SET admission_json=?').run(
        admission.admission_json,
      )
      expect((await f.read(params)).status).toBe('created')
      db.run("UPDATE harness_threads SET origin_kind='delegation'")
      await blocked()
      for (const agent of [
        'native-expert-task-read',
        'native-expert-task-control',
      ]) {
        db.query(
          "UPDATE harness_threads SET origin_kind='root',thread_json=json_set(thread_json,'$.agentDefinitionId',?)",
        ).run(agent)
        await blocked()
      }
      db.run(
        "UPDATE harness_threads SET thread_json=json_set(thread_json,'$.agentDefinitionId','agent-1')",
      )
      expect((await f.read(params)).status).toBe('created')
      db.run('DELETE FROM harness_admissions')
      await blocked()
    } finally {
      await f.owner.close()
    }
  }))

test('显式执行定位按原接纳向前，跨身份或未来水位拒绝，定位授权不能读取状态和历史', () =>
  withSqliteFile(async (path) => {
    const f = await fixture(path)
    try {
      const locate = bindThreadTurnLocator(f.callerAccess, f.persistence)
      const first = await f.admit('first')
      await f.advance('running')
      await f.advance('completed')
      const last = await f.admit('next')
      const a = await f.read(first)
      const b = await f.read(last)
      for (const [throughSeq, reference] of [
        [
          last.throughSeq,
          { threadId, turnId: last.turnId, acceptedSeq: b.acceptedSeq },
        ],
        [
          b.acceptedSeq - 1,
          { threadId, turnId: first.turnId, acceptedSeq: a.acceptedSeq },
        ],
        [1, null],
      ] as const)
        expect(
          requireSuccess(await locate(f.caller, { threadId, throughSeq }, {})),
        ).toEqual({ reference })
      const params = { threadId, throughSeq: last.throughSeq }
      expect(
        (
          await locate(
            f.caller,
            { ...params, throughSeq: last.throughSeq + 1 },
            {},
          )
        ).ok,
      ).toBe(false)
      for (const patch of [{ profileId: 'another' }, { subjectId: 'another' }])
        expect(
          (
            await locate(
              { ...f.caller, session: { ...f.caller.session, ...patch } },
              params,
              {},
            )
          ).ok,
        ).toBe(false)
      const { scope } = requireSuccess(
        await f.callerAccess.resolve(f.caller, {
          method: 'thread/turn/locate',
          params,
        }),
      )
      await expect(
        f.persistence.read(scope, (view) =>
          view.turns.read(threadId, last.turnId),
        ),
      ).rejects.toThrow('SQLite Thread 超出授权范围')
      await f.persistence.read(scope, async (view) => {
        expect((await view.threads.list({})).items).toEqual([])
        expect(await view.threads.read('other')).toBeNull()
      })
      await expect(
        f.persistence.read(scope, (view) => view.items.history(params)),
      ).rejects.toThrow()
      await expect(
        f.persistence.read(scope, async (view) =>
          view.turns.locate?.(threadId, 1),
        ),
      ).rejects.toThrow()
    } finally {
      await f.owner.close()
    }
  }))
