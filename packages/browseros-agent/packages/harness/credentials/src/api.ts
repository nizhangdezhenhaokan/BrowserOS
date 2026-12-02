/**
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type {
  McpServerReference,
  ModelSelectionReference,
} from '@browseros/harness-core-api/configuration'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'

import type { ExpertTaskPurpose } from '@browseros/harness-core-api/ports/expert-task'

declare const credentialReference: unique symbol
export type CredentialRef = string & { readonly [credentialReference]: true }

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** 提取 DeepSeek 的环境引用语法。错误仅报告类别，避免误传的秘密进入日志。 */
export function credentialRef(value: string): CredentialRef {
  if (typeof value !== 'string' || !REF_PATTERN.test(value))
    throw new TypeError('凭据引用无效')
  return value as CredentialRef
}

export interface CredentialMaterial {
  readonly key: string
  /** 来源提供的不透明版本，不从秘密值计算。 */
  readonly revision: string
}

export type CredentialSource = (
  reference: CredentialRef,
  signal: AbortSignal,
) => Promise<CredentialMaterial | null>

interface CredentialOwner {
  readonly principal: ExecutionPrincipal
  readonly authorization: Pick<
    ExecutionAuthorization,
    'scopeId' | 'policyRevision'
  >
  readonly purpose: string
}

export interface CredentialAudience extends CredentialOwner {
  readonly model: ModelSelectionReference
}

export const MCP_CREDENTIAL_PURPOSE = 'mcp-request'

/** MCP 与模型分属不同受众，登记仅适用于同一 Server 配置版本。 */
export interface McpCredentialAudience extends CredentialOwner {
  readonly server: McpServerReference
  readonly purpose: typeof MCP_CREDENTIAL_PURPOSE
}

export interface ExpertTaskAudience
  extends Omit<ExpertDiscoveryAudience, 'purpose'> {
  readonly purpose: ExpertTaskPurpose
}

export const EXPERT_DISCOVERY_PURPOSE = 'a2a-card-discovery'

/** Card 发现用途独立于模型、MCP 及后续专家任务派发。 */
export interface ExpertDiscoveryAudience extends CredentialOwner {
  readonly expert: {
    readonly expertId: string
    readonly configRevision: string
  }
  readonly purpose: typeof EXPERT_DISCOVERY_PURPOSE
}

/** 解析结果仅供可信网络适配器在本次操作中使用。 */
export interface CredentialResolution extends CredentialMaterial {
  readonly isCurrent: () => boolean
}
