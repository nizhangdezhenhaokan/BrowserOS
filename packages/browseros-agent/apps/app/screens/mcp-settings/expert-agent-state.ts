export type ExpertAction = 'connect' | 'disconnect' | 'health' | 'delete'

export interface ExpertFeedback {
  action: Exclude<ExpertAction, 'delete'>
  ok: boolean
  healthy?: boolean
  message: string
  checkedAt: number
}

interface ExpertState {
  action?: ExpertAction
  feedback?: ExpertFeedback
  deleteError?: string
}

export type ExpertStates = Record<string, ExpertState | undefined>

type ExpertEvent =
  | { type: 'start'; id: string; action: ExpertAction }
  | { type: 'reset'; id: string }
  | { type: 'clear-delete-error'; id: string }
  | {
      type: 'success'
      id: string
      action: ExpertAction
      checkedAt: number
    }
  | {
      type: 'failure'
      id: string
      action: ExpertAction
      checkedAt: number
      message: string
    }

export function expertAgentReducer(
  state: ExpertStates,
  event: ExpertEvent,
): ExpertStates {
  if (
    event.type === 'reset' ||
    (event.type === 'success' && event.action === 'delete')
  ) {
    const next = { ...state }
    delete next[event.id]
    return next
  }

  const current = state[event.id] ?? {}
  if (event.type === 'clear-delete-error') {
    return {
      ...state,
      [event.id]: { ...current, deleteError: undefined },
    }
  }
  if (event.type === 'start') {
    return {
      ...state,
      [event.id]: { ...current, action: event.action, deleteError: undefined },
    }
  }

  if (event.action === 'delete') {
    return {
      ...state,
      [event.id]: {
        ...current,
        action: undefined,
        deleteError: event.type === 'failure' ? event.message : undefined,
      },
    }
  }

  return {
    ...state,
    [event.id]: {
      action: undefined,
      feedback:
        event.type === 'success' && event.action === 'disconnect'
          ? undefined
          : {
              action: event.action,
              ok: event.type === 'success',
              healthy:
                event.action === 'disconnect'
                  ? current.feedback?.healthy
                  : event.type === 'success',
              message:
                event.type === 'success'
                  ? '检测通过 · 服务可访问，A2A 协议兼容'
                  : event.message,
              checkedAt: event.checkedAt,
            },
    },
  }
}
