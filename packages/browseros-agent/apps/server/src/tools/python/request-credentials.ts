import { setTimeout as delay } from 'node:timers/promises'
import { abortable } from '@browseros/browser-mcp/tools/framework'
import { tool } from 'ai'
import { z } from 'zod/v4'
import { readSkill } from '../../lib/skills/registry'
import type { PythonCdp } from './run-python'

const requestState = z.object({
  requestId: z.string().optional(),
  status: z.enum(['pending', 'ready', 'cancelled', 'expired']),
  credentialRef: z.string().optional(),
})

export interface SkillCredentialContext {
  conversationId?: string
  credentialContextRef?: { current?: string }
  isScheduledTask?: boolean
}

export function createRequestCredentialsTool(
  options: SkillCredentialContext & {
    cdp: PythonCdp
    enabledSkillIds: ReadonlySet<string>
    loadedSkillIds: ReadonlySet<string>
  },
) {
  return tool({
    description:
      '获取指定技能的临时凭据。同一浏览器配置内可跨对话和定时任务复用，关闭浏览器后失效。没有凭据时通过扩展表单输入；定时任务只复用已有凭据，不等待输入。返回的 credential_ref 只供 run_python 使用，不含账号密码。先 load_skill。取消或过期时停止任务，不在聊天中索取明文凭据。',
    inputSchema: z.object({
      skill_id: z.literal('trigger-finance-audit'),
      replace: z
        .boolean()
        .default(false)
        .describe(
          '用户要求更换账号密码或确认登录失败时设为 true，清除旧凭据并重新显示表单。若本次消息标明登录凭据已通过本地安全通道更新，则保持 false，扩展已完成更新。',
        ),
    }),
    execute: async ({ skill_id, replace }, { abortSignal }) => {
      if (
        !options.enabledSkillIds.has(skill_id) ||
        !options.loadedSkillIds.has(skill_id)
      )
        throw new Error('请先 load_skill 加载该技能')
      if (!(await readSkill(skill_id)).enabled) throw new Error('技能已停用')
      if (options.isScheduledTask && replace)
        throw new Error(
          '定时任务不能更换凭据，请在普通聊天中重新输入账号和密码。',
        )
      const credentialContextId = options.credentialContextRef?.current
      const conversationId = options.conversationId
      if (!credentialContextId || !conversationId)
        throw new Error(
          '当前浏览器不支持临时凭据表单，请更新浏览器并从扩展界面发起任务。不要在聊天中发送账号密码。',
        )
      const signal = AbortSignal.any([
        ...(abortSignal ? [abortSignal] : []),
        AbortSignal.timeout(10 * 60_000 + 5000),
      ])
      signal.throwIfAborted()
      let requestId: string | undefined
      const cancel = () => {
        if (requestId)
          void options.cdp
            .cdp('Python.cancelCredentialRequest', {
              credentialContextId,
              requestId,
            })
            .catch(() => undefined)
      }
      const pending = options.cdp
        .cdp('Python.requestCredentials', {
          credentialContextId,
          conversationId,
          skillId: skill_id,
          replace,
          ...(options.isScheduledTask && { reuseOnly: true }),
        })
        .then((response) => {
          const state = requestState.parse(response)
          requestId = state.requestId
          // A native request can finish after the caller has already aborted.
          if (signal.aborted) cancel()
          return state
        })
      let ready = false
      try {
        let state = await abortable(pending, signal)
        if (
          options.isScheduledTask &&
          (state.status !== 'ready' || !state.credentialRef)
        )
          throw new Error(
            '定时任务没有可用凭据，请先在当前浏览器的普通聊天中输入账号和密码。关闭浏览器后凭据失效，需要重新输入。',
          )
        while (state.status === 'pending') {
          await delay(300, undefined, { signal })
          state = requestState.parse(
            await abortable(
              options.cdp.cdp('Python.getCredentialRequest', {
                credentialContextId,
                requestId,
              }),
              signal,
            ),
          )
        }
        if (state.status !== 'ready' || !state.credentialRef)
          return {
            status: state.status,
            message: '凭据输入已取消或过期，未提交业务任务。请停止本次操作。',
          }
        ready = true
        return {
          status: 'ready',
          skill_id,
          credential_ref: state.credentialRef,
        }
      } finally {
        if (!ready) cancel()
      }
    },
  })
}
