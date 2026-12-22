import type {
  AgentExpertConfigCandidate,
  AgentExpertRegistration,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import type { AgentChoice } from '../store/agent-list'
import type { ExpertConfigChangeStatus } from '../store/expert-config-change'
import type { ExpertRemovalStatus } from '../store/expert-unregistration'
import {
  ExpertConfigChangeButton,
  ExpertConfigChangeNotice,
} from './ExpertConfigChange'
import {
  ExpertRemovalButton,
  ExpertRemovalNotice,
} from './ExpertUnregistration'

/** 提取上游 PluginInventorySettingsTab 的配置与实际运行状态分列。名称只来自已授权目录。 */
export function ExpertSettingsPanel({
  items,
  choices,
  busy,
  discovering,
  registrations,
  removal,
  configCandidates,
  configChange,
  changeConfig,
  checkConfigChange,
  remove,
  check,
  change,
}: {
  items: readonly AgentExpertSetting[] | null
  choices: readonly AgentChoice[]
  busy: boolean
  discovering: boolean
  registrations: readonly AgentExpertRegistration[] | undefined
  removal: ExpertRemovalStatus | undefined
  configCandidates: readonly AgentExpertConfigCandidate[] | undefined
  configChange: ExpertConfigChangeStatus | undefined
  changeConfig: (
    item: AgentExpertSetting,
    candidate: AgentExpertConfigCandidate,
  ) => void
  checkConfigChange: (release: boolean) => void
  remove: (
    item: AgentExpertSetting,
    registration: AgentExpertRegistration,
  ) => void
  check: (release: boolean) => void
  change: (item: AgentExpertSetting) => void
}) {
  if (!items) return <p role="status">当前连接无法管理专家。</p>
  const published = new Map(
    choices.flatMap((choice) =>
      choice.kind === 'expert'
        ? [[choice.expert.expertId, choice.expert.name] as const]
        : [],
    ),
  )
  return (
    <section className="agent-settings" aria-label="专家启停" aria-busy={busy}>
      <p className="agent-settings-note">
        仅对当前个人资料生效，不取消已有任务。
      </p>
      {configChange && (
        <ExpertConfigChangeNotice
          status={configChange}
          busy={busy}
          check={checkConfigChange}
        />
      )}
      {removal && (
        <ExpertRemovalNotice status={removal} busy={busy} check={check} />
      )}
      {!items.length && (
        <p>当前没有已注册的专家。可在设置页注册已授权的候选专家。</p>
      )}
      <ul>
        {items.map((item) => {
          const { expertId, configRevision, enabled } = item
          const registration = registrations?.find(
            (row) =>
              row.expertId === expertId &&
              row.configRevision === configRevision,
          )
          const candidate = configCandidates?.find(
            (row) =>
              row.expertId === expertId &&
              row.configRevision === configRevision,
          )
          const pending =
            configChange?.state === 'pending' || removal?.state === 'pending'
          const name = enabled ? published.get(expertId) : undefined
          const action = enabled ? '禁用' : '重新启用'
          const status = !enabled
            ? '已禁用'
            : name !== undefined
              ? '可用'
              : discovering
                ? '正在发现…'
                : '已启用，暂不可用'
          return (
            <li key={`${expertId}:${configRevision}:${item.revision}`}>
              <div>
                <strong title={name || undefined}>
                  <bdi>{name || expertId}</bdi>
                </strong>
                <span>
                  {name && name !== expertId && (
                    <>
                      <bdi>{expertId}</bdi> ·{' '}
                    </>
                  )}
                  {status}
                </span>
                {(registration || candidate) && (
                  <span className="agent-config-version">
                    <Pill>版本 {configRevision}</Pill>
                    {candidate && (
                      <span>
                        {' '}
                        → {candidate.targetConfigRevision}
                        {enabled ? '' : '（启用后可切换）'}
                      </span>
                    )}
                  </span>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`${action}专家 ${expertId}`}
                disabled={busy || (!enabled && discovering)}
                onClick={() => change(item)}
              >
                {action}
              </Button>
              {candidate && (
                <ExpertConfigChangeButton
                  key={`${candidate.registrationId}:${candidate.targetConfigRevision}`}
                  item={item}
                  candidate={candidate}
                  disabled={busy || pending || discovering}
                  change={changeConfig}
                />
              )}
              {registration && (
                <ExpertRemovalButton
                  key={registration.registrationId}
                  item={item}
                  registration={registration}
                  disabled={busy || pending}
                  remove={remove}
                />
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
