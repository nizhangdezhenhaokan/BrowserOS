import type { AgentExpertSetting } from '@browseros/harness-protocol/app/agent'

/** 身份由本次持久化范围绑定，键只来自可信配置。未设置时按启动许可启用。 */
export type ExpertSettingKey = Readonly<
  Pick<AgentExpertSetting, 'expertId' | 'configRevision'>
>
export interface ExpertSettingsReader {
  read(target: ExpertSettingKey): Promise<Readonly<AgentExpertSetting>>
}

/** 只允许改变同一配置的原状态。比较未命中时不写入。 */
export interface ExpertSettingsWriter {
  set(
    previous: Readonly<AgentExpertSetting>,
    enabled: boolean,
  ): Promise<Readonly<AgentExpertSetting> | null>
}
