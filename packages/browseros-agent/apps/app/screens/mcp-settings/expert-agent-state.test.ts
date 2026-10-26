import { describe, expect, it } from 'bun:test'
import { type ExpertStates, expertAgentReducer } from './expert-agent-state'

const message = '无法连接专业智能体服务，请检查服务地址和认证信息。'

function failed(action: 'connect' | 'health'): ExpertStates {
  return expertAgentReducer(
    {},
    {
      type: 'failure',
      id: 'expert',
      action,
      checkedAt: 1,
      message,
    },
  )
}

describe('expert action feedback', () => {
  it('retains the last failure throughout repeated connection and health retries', () => {
    for (const initial of ['connect', 'health'] as const) {
      let state = failed(initial)
      for (const action of [
        'connect',
        'health',
        'health',
        'connect',
      ] as const) {
        const previous = state.expert?.feedback
        state = expertAgentReducer(state, {
          type: 'start',
          id: 'expert',
          action,
        })
        expect(state.expert?.action).toBe(action)
        expect(state.expert?.feedback).toBe(previous)
        state = expertAgentReducer(state, {
          type: 'failure',
          id: 'expert',
          action,
          checkedAt: 2,
          message,
        })
        expect(state.expert?.action).toBeUndefined()
        expect(state.expert?.feedback).toEqual({
          action,
          ok: false,
          healthy: false,
          checkedAt: 2,
          message,
        })
      }
    }
  })

  it('replaces a failure with the completed successful result', () => {
    const state = expertAgentReducer(failed('connect'), {
      type: 'success',
      id: 'expert',
      action: 'health',
      checkedAt: 3,
    })
    expect(state.expert?.feedback?.ok).toBe(true)
    expect(state.expert?.feedback?.checkedAt).toBe(3)
    expect(state.expert?.feedback?.message).not.toBe(message)
    expect(state.expert?.action).toBeUndefined()
  })

  it('keeps deletion errors in the dialog without overwriting connection feedback', () => {
    const previous = failed('health')
    const state = expertAgentReducer(previous, {
      type: 'failure',
      id: 'expert',
      action: 'delete',
      checkedAt: 2,
      message: '删除失败',
    })
    expect(state.expert?.feedback).toBe(previous.expert?.feedback)
    expect(state.expert?.deleteError).toBe('删除失败')
    const reopened = expertAgentReducer(state, {
      type: 'clear-delete-error',
      id: 'expert',
    })
    expect(reopened.expert?.deleteError).toBeUndefined()
    expect(reopened.expert?.feedback).toBe(previous.expert?.feedback)
  })

  it('clears stale health results after disconnecting, editing or deleting an expert', () => {
    const previous = failed('health')
    expect(
      expertAgentReducer(previous, {
        type: 'success',
        id: 'expert',
        action: 'disconnect',
        checkedAt: 2,
      }).expert?.feedback,
    ).toBeUndefined()
    expect(
      expertAgentReducer(previous, { type: 'reset', id: 'expert' }).expert,
    ).toBeUndefined()
    expect(
      expertAgentReducer(previous, {
        type: 'success',
        id: 'expert',
        action: 'delete',
        checkedAt: 2,
      }).expert,
    ).toBeUndefined()
  })

  it('does not treat a failed disconnect as a new health check', () => {
    for (const healthy of [true, false]) {
      const previous = expertAgentReducer(
        {},
        {
          type: healthy ? 'success' : 'failure',
          id: 'expert',
          action: 'health',
          checkedAt: 1,
          message,
        },
      )
      const state = expertAgentReducer(previous, {
        type: 'failure',
        id: 'expert',
        action: 'disconnect',
        checkedAt: 2,
        message: '断开失败',
      })
      expect(state.expert?.feedback?.healthy).toBe(healthy)
      expect(state.expert?.feedback?.message).toBe('断开失败')
    }
  })

  it('isolates in-flight state and results for different experts', () => {
    const previous = failed('health')
    const next = expertAgentReducer(previous, {
      type: 'start',
      id: 'other',
      action: 'connect',
    })
    expect(next.expert).toBe(previous.expert)
    expect(next.other?.action).toBe('connect')
    expect(previous.other).toBeUndefined()
  })
})
