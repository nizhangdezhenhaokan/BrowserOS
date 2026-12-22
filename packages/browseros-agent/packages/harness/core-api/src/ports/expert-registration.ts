import type {
  AgentExpertCandidate,
  AgentExpertRegistrationReceipt,
  AgentExpertUnregistrationReceipt,
} from '@browseros/harness-protocol/app/agent'

/** 私有摘要固定原可信路线及认证引用，密钥轮换不改变注册。 */
export interface ExpertRegistration {
  readonly configDigest: string
  readonly receipt: Readonly<AgentExpertRegistrationReceipt>
}

export interface ActiveExpertRegistration extends ExpertRegistration {
  readonly successors?: readonly import('./expert-config-change').ExpertConfigVersion[]
}

export interface ExpertRegistrationReader {
  read(
    target: Readonly<AgentExpertCandidate>,
  ): Promise<ActiveExpertRegistration | null>
  findRequest(requestId: string): Promise<ExpertRegistration | null>
}

export interface ExpertRegistrationWriter {
  /** 同一主体的原请求或同一配置已存在时拒绝，绝不覆盖。 */
  insert(value: ExpertRegistration): Promise<boolean>
}

/** 移除权限只允许按原键核对，不能枚举已删除的历史条目或任意修改启停状态。 */
export interface ExpertUnregistration {
  readonly configDigest: string
  readonly receipt: Readonly<AgentExpertUnregistrationReceipt>
}
export interface ExpertUnregistrationReader {
  findRequest(requestId: string): Promise<ExpertUnregistration | null>
}
export interface ExpertUnregistrationWriter {
  /** 在同一写事务中核对原注册与启停版本、保存双回执、解除注册与旧设置。 */
  remove(value: ExpertUnregistration): Promise<boolean>
}
