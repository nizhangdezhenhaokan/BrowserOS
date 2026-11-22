/**
 * 登记活跃 Turn 的资源作用域。插入、冲突与幂等撤销适配 DeepSeek NamedEntries。
 *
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
import type { ExecutionResources } from '@browseros/harness-core-api/execution-context'
import type { DriverExecutionTarget } from '@browseros/harness-core-api/execution-driver'
import {
  captureExecution,
  capturePrincipal,
  freeze,
  identity,
  keys,
  record,
} from '../access/execution-data'

/** Host 确认的实际执行与资源作用域，resourceScopeId 来自 context.resources.scopeId。 */
export type TurnScopeBinding = DriverExecutionTarget & {
  readonly resourceScopeId: ExecutionResources['scopeId']
}

export interface ScopeRegistry {
  /** 仅由可信 owner 登记。每个 Profile 内的活跃资源作用域唯一。 */
  readonly register: (binding: TurnScopeBinding) => {
    readonly dispose: () => void
  }
  /** 精确查询当前登记。返回的冻结快照只说明查询当时的归属。 */
  readonly resolve: (binding: TurnScopeBinding) => TurnScopeBinding | undefined
}

function captureBinding(input: TurnScopeBinding): TurnScopeBinding {
  const data = record(input)
  keys(data, ['hostEpoch', 'principal', 'execution', 'resourceScopeId'])
  return {
    hostEpoch: identity(data.hostEpoch),
    principal: capturePrincipal(data.principal),
    execution: captureExecution(data.execution),
    resourceScopeId: identity(data.resourceScopeId),
  }
}

/** 元组编码保留不透明 ID 中的分隔符，跨 Profile 的同名 scope 可独立登记。 */
function scopeKey(binding: TurnScopeBinding): string {
  return JSON.stringify([binding.principal.profileId, binding.resourceScopeId])
}

/** 一次 Host 启动持有一个注册表，关闭时 owner 依次释放自己的登记。 */
export function createScopeRegistry(
  hostEpoch: DriverExecutionTarget['hostEpoch'],
): ScopeRegistry {
  identity(hostEpoch)
  const entries = new Map<string, TurnScopeBinding>()
  return Object.freeze<ScopeRegistry>({
    register(input) {
      const binding = freeze(captureBinding(input))
      if (binding.hostEpoch !== hostEpoch)
        throw new Error('作用域属于其他 Host')
      const key = scopeKey(binding)
      if (entries.has(key)) throw new Error('同一 Profile 的资源作用域已登记')
      entries.set(key, binding)
      let active = true
      return Object.freeze({
        dispose() {
          if (!active) return
          active = false
          entries.delete(key)
        },
      })
    },
    resolve(input) {
      const query = captureBinding(input)
      if (query.hostEpoch !== hostEpoch) return undefined
      const binding = entries.get(scopeKey(query))
      if (
        binding?.principal.subjectId !== query.principal.subjectId ||
        binding.execution.threadId !== query.execution.threadId ||
        binding.execution.turnId !== query.execution.turnId ||
        binding.execution.agentInstanceId !== query.execution.agentInstanceId
      )
        return undefined
      return binding
    },
  })
}
