/** 验证统一 Executor 通过 Core 适配写入真实 SQLite 调用、审批和公共投影。 */
import { expect, mock, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type {
  ToolExecutionResult,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { projectItemEvent } from '../../../core/src/events/projectors/item-projector'
import { createStartupRecovery } from '../../../core/src/recovery/startup-recovery'
import {
  caller,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import {
  fakeOutput,
  invocationId,
  openToolHarness,
  toolHost,
} from '../fixtures/sqlite-tool-ledger-harness'

async function collect(run: ToolRun) {
  let result: ToolExecutionResult | undefined
  for await (const event of run.events) {
    if (event.type === 'settled') result = event.result
  }
  await run.finished
  if (!result) throw new Error('缺少工具结算事件')
  return result
}

test('真实审批和唯一消费与授权提交，重开保留决定和完整工具效果', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    let waitFailure: unknown
    const harness = await openToolHarness(path, {
      execute,
      approvalRequired: true,
      async wait(
        ledger,
        { approvalId, invocationId, threadId, turnId },
        signal,
      ) {
        try {
          const pending = { approvalId, invocationId, threadId, turnId }
          expect(
            await ledger.readApproval({
              caller: caller(toolHost),
              invocationId,
              signal,
            }),
          ).toMatchObject({
            request: pending,
            decision: null,
            consumption: null,
          })
          const params = { ...pending, decision: 'approve_once' } as const
          const who = caller(toolHost)
          const receipt = await ledger.respondApproval(who, params, signal)
          if (receipt.status === 'failed' || receipt.status === 'indeterminate')
            throw receipt.cause
          if (receipt.status !== 'committed')
            throw new Error('审批答复未提交', { cause: receipt })
          expect(receipt.events.map((event) => event.type)).toEqual([
            'approval/decided',
            'item/completed',
          ])
          expect(await ledger.respondApproval(who, params, signal)).toEqual({
            status: 'rolled-back',
            value: receipt.value,
            events: [],
          })
          expect(
            await ledger.respondApproval(
              who,
              { ...params, decision: 'reject' },
              signal,
            ),
          ).toMatchObject({ status: 'rolled-back', value: null })
          return receipt.value
        } catch (cause) {
          waitFailure = cause
          throw cause
        }
      },
    })
    try {
      const result = await collect(harness.executor.execute(harness.request))
      if (waitFailure !== undefined) throw waitFailure
      expect(result).toMatchObject({
        status: 'recorded',
        snapshot: { status: 'succeeded', output: fakeOutput },
      })
      expect(execute).toHaveBeenCalledTimes(1)
      const snapshot = await harness.executor.read(harness.query)
      const approval = await harness.ledger.readApproval(harness.query)
      expect(approval?.consumption).toEqual(snapshot?.authorization?.approval)
      expect(approval).toMatchObject({
        consumption: { decision: approval?.decision },
      })
      expect(
        await harness.storage.persistence.read(
          scope(toolHost, 'read'),
          (view) =>
            view.items.read(
              harness.request.turn.threadId,
              harness.request.itemId,
            ),
        ),
      ).toMatchObject({
        payload: {
          status: 'succeeded',
          argumentsSummary: '计数请求',
          resultSummary: '',
        },
      })
      const duplicate = harness.executor.execute(harness.request)
      await expect(collect(duplicate)).rejects.toThrow('工具调用身份已存在')
      await duplicate.finished
      expect(execute).toHaveBeenCalledTimes(1)
    } finally {
      await harness.close()
    }

    const reopened = await createSqliteStorage(
      sqliteOptions(path, 'reopened-tool-host'),
    )
    try {
      const read = scope('reopened-tool-host', 'read')
      const durable = await reopened.persistence.read(read, async (view) => ({
        snapshot: await view.toolInvocations.read(invocationId),
        approval: await view.toolApprovals.read(invocationId),
      }))
      expect(durable.snapshot).toMatchObject({
        status: 'succeeded',
        output: fakeOutput,
      })
      expect(durable.approval).toMatchObject({
        consumption: { decision: durable.approval?.decision },
      })
    } finally {
      await reopened.owner.close()
    }
  })
})

test('没有真实决定的批准无法消费，拒绝审批不会派发', async () => {
  for (const mode of ['missing', 'reject'] as const) {
    await withSqliteFile(async (path) => {
      const execute = mock(async () => fakeOutput)
      const harness = await openToolHarness(path, {
        execute,
        approvalRequired: true,
        async wait(
          ledger,
          { approvalId, invocationId, threadId, turnId },
          signal,
        ) {
          const target = { approvalId, invocationId, threadId, turnId }
          if (mode === 'missing') {
            // 伪造合法形状的回执，底层仍须找到真正提交的原决定。
            return {
              ...target,
              decision: 'approve_once',
              status: 'recorded',
              decidedSeq: 7,
              decidedAt: Date.now(),
            }
          }
          const who = caller(toolHost)
          const receipt = await ledger.respondApproval(
            who,
            { ...target, decision: 'reject' },
            signal,
          )
          if (receipt.status !== 'committed')
            throw new Error('拒绝未提交', { cause: receipt })
          return receipt.value
        },
      })
      try {
        const result = await collect(harness.executor.execute(harness.request))
        expect(result).toMatchObject(
          mode === 'missing'
            ? { status: 'unconfirmed', dispatch: 'not-dispatched' }
            : {
                status: 'recorded',
                snapshot: {
                  status: 'failed',
                  dispatch: 'not-dispatched',
                  error: { code: 'approval-rejected' },
                },
              },
        )
        expect(execute).not.toHaveBeenCalled()
        expect(await harness.ledger.readApproval(harness.query)).toMatchObject({
          consumption: null,
          decision: mode === 'reject' ? { decision: 'reject' } : null,
        })
      } finally {
        await harness.close()
      }
    })
  }
})

test('规范输出校验失败时仍能从 SQLite 查询原派发和效果证据', async () => {
  await withSqliteFile(async (path) => {
    const harness = await openToolHarness(path, {
      execute: async () => ({ ...fakeOutput, value: '超出固定输出 Schema' }),
    })
    try {
      expect(
        await collect(harness.executor.execute(harness.request)),
      ).toMatchObject({
        status: 'unconfirmed',
        dispatch: 'dispatched',
      })
      const snapshot = await harness.executor.read(harness.query)
      if (!snapshot) throw new Error('缺少原调用')
      expect(snapshot.status).toBe('dispatched')
      expect(
        await harness.storage.persistence.read(
          scope(toolHost, 'read'),
          (view) =>
            view.toolInvocations.evidence(invocationId, snapshot.revision),
        ),
      ).toMatchObject({
        claimed: true,
        observation: {
          dispatch: 'dispatched',
          observedStatus: 'succeeded',
          effects: fakeOutput.effects,
        },
      })
    } finally {
      await harness.close()
    }
  })
})

test('授权投影失败时回滚同一事务内的审批消费', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    const harness = await openToolHarness(path, {
      execute,
      approvalRequired: true,
      projectItemEvent(current, event) {
        if (
          event.type === 'item/updated' &&
          event.payload.item.payload.type === 'tool_call' &&
          event.payload.item.payload.status === 'authorized'
        )
          throw new Error('测试中断授权投影')
        return projectItemEvent(current, event)
      },
      async wait(
        ledger,
        { approvalId, invocationId, threadId, turnId },
        signal,
      ) {
        const decision = await ledger.respondApproval(
          caller(toolHost),
          {
            approvalId,
            invocationId,
            threadId,
            turnId,
            decision: 'approve_once',
          },
          signal,
        )
        return decision.status === 'committed' ? decision.value : null
      },
    })
    try {
      expect(
        await collect(harness.executor.execute(harness.request)),
      ).toMatchObject({
        status: 'unconfirmed',
        dispatch: 'not-dispatched',
      })
      expect(execute).not.toHaveBeenCalled()
      expect(await harness.executor.read(harness.query)).toMatchObject({
        status: 'prepared',
        authorization: null,
      })
      expect(await harness.ledger.readApproval(harness.query)).toMatchObject({
        decision: { decision: 'approve_once' },
        consumption: null,
      })
    } finally {
      await harness.close()
    }
  })
})

test('结算未通过参数验证的调用，持久保留原身份', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    const harness = await openToolHarness(path, { execute })
    try {
      expect(
        await collect(
          harness.executor.execute({ ...harness.request, arguments: '非整数' }),
        ),
      ).toMatchObject({
        status: 'recorded',
        snapshot: { status: 'failed', intent: null },
      })
      expect(execute).not.toHaveBeenCalled()
      expect(await harness.executor.read(harness.query)).toMatchObject({
        status: 'failed',
        intent: null,
        authorization: null,
      })
    } finally {
      await harness.close()
    }
  })
})

test('Hook 变换后成为写入动作，真实策略按只读约束拒绝派发', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    const harness = await openToolHarness(path, {
      execute,
      transformArguments: () => -3,
    })
    try {
      expect(
        await collect(harness.executor.execute(harness.request)),
      ).toMatchObject({
        status: 'recorded',
        snapshot: {
          status: 'failed',
          dispatch: 'not-dispatched',
          intent: { arguments: -3, effects: ['write'] },
        },
      })
      expect(execute).not.toHaveBeenCalled()
    } finally {
      await harness.close()
    }
  })
})

test.each(['revoked', 'changed'] as const)(
  '占用后策略 %s 时不进入工具适配器',
  async (outcome) => {
    await withSqliteFile(async (path) => {
      const execute = mock(async () => fakeOutput)
      const revalidate = mock(async () => outcome)
      const harness = await openToolHarness(path, { execute, revalidate })
      try {
        expect(
          await collect(harness.executor.execute(harness.request)),
        ).toMatchObject({
          status: 'recorded',
          snapshot: { status: 'failed', dispatch: 'not-dispatched' },
        })
        expect(revalidate).toHaveBeenCalledTimes(1)
        expect(execute).not.toHaveBeenCalled()
      } finally {
        await harness.close()
      }
    })
  },
)

test('占用事务的运行 owner 或预算核验失败时撤销占用', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    const verifyDispatchClaim = mock(async () => false)
    const harness = await openToolHarness(path, {
      execute,
      verifyDispatchClaim,
    })
    try {
      expect(
        await collect(harness.executor.execute(harness.request)),
      ).toMatchObject({
        status: 'unconfirmed',
        dispatch: 'unknown',
      })
      expect(execute).not.toHaveBeenCalled()
      expect(verifyDispatchClaim).toHaveBeenCalledTimes(1)
      const snapshot = await harness.executor.read(harness.query)
      if (snapshot?.status !== 'authorized') throw new Error('缺少原授权')
      expect(
        await harness.storage.persistence.read(
          scope(toolHost, 'read'),
          (view) =>
            view.toolInvocations.evidence(invocationId, snapshot.revision),
        ),
      ).toEqual({ claimed: false, observation: null })
    } finally {
      await harness.close()
    }
  })
})

const toolCrashChild = fileURLToPath(
  new URL('../fixtures/sqlite-tool-crash-child.ts', import.meta.url),
)

for (const [boundary, expected] of [
  ['after-claim', 'authorized'],
  ['before-result', 'dispatched'],
] as const) {
  test(`跨进程 ${boundary} 崩溃后保留原占用并中断原 Turn`, async () => {
    await withSqliteFile(async (path) => {
      await killSqliteHostAt(toolCrashChild, boundary, path)
      const newHost = 'tool-recovery-host'
      const config = sqliteOptions(path, newHost)
      await expect(createSqliteStorage(config)).rejects.toThrow('已有 Host')
      const verify = mock(
        async ({
          hostEpoch,
          generation,
        }: {
          hostEpoch: string
          generation: bigint
        }) => hostEpoch === toolHost && generation === 1n,
      )
      const storage = await createSqliteStorage({
        ...config,
        verifyPreviousHost: verify,
      })
      try {
        expect(verify).toHaveBeenCalledTimes(1)
        const read = scope(newHost, 'read')
        const write = scope(newHost, 'write')
        const original = await storage.persistence.read(read, async (view) => {
          const snapshot = await view.toolInvocations.read(invocationId)
          if (
            snapshot?.status !== expected ||
            snapshot.origin.source === 'external-mcp'
          )
            throw new Error('崩溃前的原工具版本未保留')
          const { threadId } = snapshot.origin.turn
          const admission = await view.admissions.find(
            threadId,
            'tool-turn-request',
          )
          if (!admission) throw new Error('缺少原 Turn 接纳')
          expect(
            await view.toolInvocations.evidence(
              invocationId,
              snapshot.revision,
            ),
          ).toEqual({ claimed: true, observation: null })
          return { admission, snapshot }
        })
        const { snapshot, admission } = original
        if (snapshot.status === 'authorized') {
          expect(
            await storage.persistence.write(write, async (tx) => ({
              action: 'rollback',
              value: await tx.toolInvocations.claim(snapshot),
            })),
          ).toMatchObject({ status: 'rolled-back', value: false })
        }
        const recovery = createStartupRecovery({
          hostEpoch: newHost,
          persistence: storage.persistence,
          clock: { now: Date.now },
          maxOwnedRecoveries: 1,
          maxRecoveryFacts: 4,
          // 测试以已退出的子进程和真实保留的占用为恢复证据。
          async verifyRecovery(_check, signal) {
            const seen = await storage.persistence.read(
              read,
              (view) =>
                view.toolInvocations.evidence(invocationId, snapshot.revision),
              { signal },
            )
            if (seen?.claimed !== true) throw new Error('恢复缺少原派发占用')
            return { ok: true, value: null }
          },
        })
        expect(
          await recovery.recoverTurn(
            write,
            {
              hostEpoch: toolHost,
              principal: admission.context.principal,
              request: admission.request,
              proposedExecution: admission.context.execution,
            },
            { signal: new AbortController().signal },
          ),
        ).toMatchObject({
          status: 'recovered',
          snapshot: { turn: { status: 'interrupted' } },
        })
        expect(
          await storage.persistence.read(read, (view) =>
            view.toolInvocations.read(invocationId),
          ),
        ).toEqual(snapshot)
      } finally {
        await storage.owner.close()
      }
    })
  }, 20_000)
}
