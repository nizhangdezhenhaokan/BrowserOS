import { expect, mock, test } from 'bun:test'
import { createCallerAccess } from '@browseros/harness-core/access/caller-access'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import { bindBrowserTurnInterrupt } from '../src/factories/browser-turn-interrupt'

const caller = {
  type: 'internal',
  hostEpoch: 'host',
  principal: { profileId: 'profile', subjectId: 'owner' },
} as const
const target = { threadId: 'thread', turnId: 'root' }
const params = { ...target, acceptedSeq: 3 }

test.each([true, false])(
  '网页取消先查原归属，只有持久化读接收控制优先级（允许读 %s）',
  async (allowed) => {
    const access = createCallerAccess(
      caller.hostEpoch,
      async (request, options) => {
        expect(options).toBeUndefined()
        expect(request).toEqual({
          caller,
          operation: { method: 'browser/turn/approval/read', target },
          access: 'read',
        })
        return allowed
          ? {
              allowed: true,
              authorization: { scopeId: 'scope', policyRevision: 'v1' },
            }
          : { allowed: false }
      },
    )
    const write = mock<RuntimeFacade['interruptTurn']>(async () => {
      throw new Error('尚未确认原根接纳')
    })
    const unavailable = new Error('存储不可读')
    let reads = 0
    const stop = bindBrowserTurnInterrupt(
      access,
      {
        async read(scope, _run, options) {
          expect(scope.principal).toEqual(caller.principal)
          expect(options).toEqual({ priority: 'control' })
          reads++
          throw unavailable
        },
      },
      write,
    )
    if (allowed) await expect(stop(caller, params)).rejects.toBe(unavailable)
    else
      expect(await stop(caller, params)).toMatchObject({
        ok: false,
        error: { data: { code: 'PERMISSION_DENIED' } },
      })
    expect(reads).toBe(allowed ? 1 : 0)
    expect(write).not.toHaveBeenCalled()
  },
)
