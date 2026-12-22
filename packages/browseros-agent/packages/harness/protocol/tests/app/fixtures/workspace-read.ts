import thread from './thread.json'
import turn from './turn.json'

const workspaceId = '298f38ad-9146-4b9e-bb42-218e68e011e0'
const startParams = {
  threadId: turn.start.request.params.threadId,
  clientRequestId: turn.start.request.params.clientRequestId,
  workspaceId,
  path: 'folder/file.txt',
}

/** 当前授予只携带原 ID，创建和提交沿用原回执。 */
export const workspaceReadFixture = {
  grant: {
    request: {
      jsonrpc: '2.0',
      id: 'grant',
      method: 'workspace/read/grant/current',
    },
    response: { jsonrpc: '2.0', id: 'grant', result: { workspaceId } },
  },
  unwatch: {
    request: {
      jsonrpc: '2.0',
      id: 'release',
      method: 'workspace/read/grant/unwatch',
      params: { watchId: '873f80db-443e-4b03-835f-d83744d803e1' },
    },
    response: {
      jsonrpc: '2.0',
      id: 'release',
      result: { status: 'unsubscribed' },
    },
  },
  watch: {
    request: {
      jsonrpc: '2.0',
      id: 'watch',
      method: 'workspace/read/grant/watch',
    },
    response: { jsonrpc: '2.0', id: 'watch', result: { status: 'watching' } },
    changed: {
      jsonrpc: '2.0',
      method: 'workspace/read/grant/changed',
    } as const,
  },
  create: {
    request: {
      jsonrpc: '2.0',
      id: thread.create.request.id,
      method: 'workspace/read/thread/create',
    },
    response: thread.create.response,
  },
  start: {
    request: {
      ...turn.start.request,
      method: 'workspace/read/start',
      params: startParams,
    },
    response: turn.start.response,
  },
  admission: {
    request: {
      jsonrpc: '2.0',
      id: 'admission',
      method: 'workspace/read/admission',
      params: startParams,
    },
    response: {
      jsonrpc: '2.0',
      id: 'admission',
      result: { receipt: turn.start.response.result },
    },
  },
  result: {
    request: { ...turn.read.request, method: 'workspace/read/result' },
    response: {
      jsonrpc: '2.0',
      id: turn.read.request.id,
      result: {
        ...turn.read.request.params,
        text: '正文',
        bytes: 6,
        omittedBytes: 0,
      },
    },
  },
}
