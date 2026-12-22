import { readExpertTaskBindings } from './expert-catalog'

export function expertSendFixture(read = false, cancel = false) {
  const cancelKey = cancel ? crypto.randomUUID() : undefined
  const readKey = read ? crypto.randomUUID() : undefined
  const reads: {
    id: string
    method: string
    params: { tenant: string; id: string }
  }[] = []
  const cancels: typeof reads = []
  let initial = 'TASK_STATE_SUBMITTED'
  let state = 'TASK_STATE_WORKING'
  let queryText = '进度 <i>外部文本</i>'
  const key = crypto.randomUUID()
  const requests: {
    id: string
    method: string
    params: {
      tenant: string
      message: { messageId: string; parts: { text: string }[] }
    }
  }[] = []
  let mode: 'message' | 'task' | 'lost' = 'message'
  let beforeReply: (() => Promise<void>) | undefined
  return {
    key,
    requests,
    readKey,
    cancelKey,
    cancels,
    reads,
    firstState(value: string) {
      initial = value
    },
    answer(next: string, text = '进度 <i>外部文本</i>') {
      state = next
      queryText = text
    },
    mode: (next: typeof mode) => {
      mode = next
    },
    hold: (wait: typeof beforeReply) => {
      beforeReply = wait
    },
    async handle(request: Request) {
      const rpc = (await request.json()) as (typeof requests)[number]
      if (rpc.method === 'GetTask' || rpc.method === 'CancelTask') {
        const cancelling = rpc.method === 'CancelTask'
        const credential = cancelling ? cancelKey : readKey
        const query = rpc as unknown as (typeof reads)[number]
        if (cancelling) cancels.push(query)
        else reads.push(query)
        if (
          !credential ||
          request.headers.get('authorization') !== `Bearer ${credential}`
        )
          return new Response(null, { status: 401 })
        await beforeReply?.()
        if (state === 'lost') return new Response(null, { status: 503 })
        const message = {
          role: 'ROLE_AGENT',
          messageId: 'remote-reply',
          parts: [
            {
              text:
                queryText +
                ' ' +
                credential +
                ' remote-task remote-context fixture-tenant',
            },
          ],
        }
        return Response.json({
          jsonrpc: '2.0',
          id: query.id,
          result: {
            id: state === 'wrong-id' ? 'other' : 'remote-task',
            contextId: state === 'wrong-context' ? 'other' : 'remote-context',
            status: {
              state: state.startsWith('wrong-')
                ? 'TASK_STATE_COMPLETED'
                : state,
              message,
            },
          },
        })
      }
      if (request.headers.get('authorization') !== `Bearer ${key}`)
        return new Response(null, { status: 401 })
      requests.push(rpc)
      await beforeReply?.()
      if (mode === 'lost') return new Response(null, { status: 503 })
      const message = {
        role: 'ROLE_AGENT',
        messageId: 'remote-message',
        parts: [
          {
            text: `专家已收到 <b>原文</b> ${key} ${rpc.params.message.messageId} fixture-tenant`,
          },
        ],
      }
      const result =
        mode === 'message'
          ? { message }
          : {
              task: {
                id: 'remote-task',
                contextId: 'remote-context',
                status: { state: initial, message },
              },
            }
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    },
    recorded(path: string) {
      const bindings = readExpertTaskBindings(path)
      return requests.every(
        (rpc, index) =>
          rpc.method === 'SendMessage' &&
          rpc.params.tenant === 'fixture-tenant' &&
          bindings[index]?.messageId === rpc.params.message.messageId,
      )
    },
  }
}
