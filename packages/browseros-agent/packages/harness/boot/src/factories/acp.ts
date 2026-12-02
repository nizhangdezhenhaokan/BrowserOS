import { createAcpDriver } from '@browseros/harness-acp/driver'
import type { AcpAgentSelectionReference } from '@browseros/harness-core-api/configuration'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { PresetRegistry } from '@browseros/harness-preset/registry'
import { resolveFixedPreset } from '@browseros/harness-preset/resolver'
import type { SandboxRequirement } from '@browseros/harness-sandbox/api'
import type { SubprocessService } from '@browseros/harness-subprocess/api'

export interface AcpOptions {
  /** 当前 Host 解析私有命令授予，公共请求只选择已发布的 AgentDefinition。 */
  readonly resolveCommand: (
    reference: AcpAgentSelectionReference,
    principal: ExecutionPrincipal,
  ) =>
    | {
        readonly commandId: string
        readonly isolation: SandboxRequirement
      }
    | undefined
}

/** 两种装配借用同一固定版本解析和受控进程 owner。 */
export function bindAcpDriver(
  options: AcpOptions,
  presets: PresetRegistry,
  subprocess: Pick<SubprocessService, 'openStdio'>,
  nextItemId: () => string,
  maxAssistantTextLength: number,
) {
  return createAcpDriver({
    hostEpoch: presets.hostEpoch,
    nextItemId,
    maxAssistantTextLength,
    resolveLaunch({ context, configuration }) {
      const { principal } = context
      const preset = resolveFixedPreset(
        presets,
        principal.profileId,
        configuration,
      )
      if (preset?.definition.agent.creation !== 'root') return
      const command = options.resolveCommand(
        configuration.driver.acp,
        principal,
      )
      if (!command) return
      return {
        lifetime: preset.lifetime,
        open: (signal) =>
          subprocess.openStdio(
            context,
            command.commandId,
            command.isolation,
            signal,
          ),
      }
    },
  })
}
