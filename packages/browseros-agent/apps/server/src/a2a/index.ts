export {
  A2AClientService,
  type A2AClientServiceOptions,
  A2AConfigurationError,
  type A2AConnectOptions,
  type A2AExecutionLog,
  type A2AHttpProtocol,
  type A2AOperationOptions,
  type A2ATarget,
  type RemoteExpertConfig,
  type RemoteExpertConnection,
} from './client-service'
export { A2AClientError, normalizeA2AError } from './errors'
export type { A2ANetworkOptions } from './network-policy'
export type {
  AuthenticationHandler,
  CallInterceptor,
  RequestOptions,
} from './sdk/client'
export {
  AgentCard,
  CancelTaskRequest,
  GetTaskRequest,
  Message,
  SendMessageRequest,
  StreamResponse,
  Task,
} from './sdk/types'
