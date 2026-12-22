import type { AgentExpertConfigChangeReceipt } from '@browseros/harness-protocol/app/agent'

/** 只持久化可信版本及其私有摘要。启动恢复逐步核对，不从数据库取得端点或凭据。 */
export interface ExpertConfigVersion {
  readonly configRevision: string
  readonly configDigest: string
}
export interface ExpertConfigChange {
  readonly receipt: Readonly<AgentExpertConfigChangeReceipt>
  readonly configDigest: string
  readonly targetDigest: string
}
export interface ExpertConfigChangeReader {
  findRequest(requestId: string): Promise<ExpertConfigChange | null>
}
export interface ExpertConfigChangeWriter {
  /** 同一事务校验原注册、当前配置和启停版本，追加回执并迁移启停行。 */
  change(value: ExpertConfigChange): Promise<boolean>
}
