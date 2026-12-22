import type {
  PresentationExpert,
  UiContributions,
} from '@browseros/harness-protocol/app/ui-contributions'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { useState } from 'react'
import type { PluginPanelSource } from '../store/plugin-directory'
import { ExpertRiskConfirmation } from './ExpertRiskButton'

type Entry = UiContributions['modules'][number]
type Props = {
  source: PluginPanelSource
  data: UiContributions
  locked: boolean
}
function Choice({
  entry,
  expert,
  source,
  data,
  locked,
}: Props & { entry: Entry; expert: PresentationExpert }) {
  const [choice, open] = useState<{
    trigger: HTMLButtonElement
    data: UiContributions
  }>()
  const bound = expert.bindings.some(
    (b) => b.pluginId === entry.pluginId && b.slot === entry.slot,
  )
  const label = entry.slot === 'sidebar.expert-result' ? '结果视图' : '技能标签'
  const action = bound ? '解除绑定' : '绑定展示'
  const close = () => open(undefined)
  return (
    <div data-presentation={entry.key}>
      <p>
        {label} · {entry.key} · Schema {entry.schemaVersion}
      </p>
      <small>
        {entry.pluginId} · 版本 {entry.version}
      </small>
      <Pill>{bound ? '已绑定' : '未绑定'}</Pill>
      {!entry.enabled && <Pill>视图已停用</Pill>}
      {data.canBind && (
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          disabled={locked || (!entry.enabled && !bound)}
          onClick={(event) => open({ data, trigger: event.currentTarget })}
        >
          {action}
        </Button>
      )}
      {data.canBind && !locked && choice?.data === data && (
        <ExpertRiskConfirmation
          trigger={choice.trigger}
          copy={{
            title: action,
            description: `${expert.expertId} · 原版本 ${expert.expertRevision}。${label} ${entry.key} · ${entry.pluginId} @${entry.version}。${bound ? '解除后回到通用展示。' : '仅在已授权且本地兼容的面板生效。'}不会改变专家或派发任务。`,
            acknowledgeLabel:
              '我已核对专家版本和随包视图，了解此操作影响当前身份的所有面板。',
            confirmLabel: bound ? '确认解除' : '确认绑定',
          }}
          cancel={close}
          confirm={() => {
            close()
            void source.bind(expert, entry)
          }}
        />
      )}
    </div>
  )
}
export function ExpertPresentationPanel(props: Props) {
  const { data } = props
  return (
    <section aria-label="专家展示绑定">
      <h4>专家展示绑定</h4>
      <p>换版或重新注册后需重新确认。未绑定或不兼容时显示通用内容。</p>
      {!data.observable && <p>未获准持续观察，专属视图暂不可用。</p>}
      {!data.experts.length && <p>当前没有兼容的可用专家。</p>}
      {data.experts.map((e) => (
        <article key={e.expertRevision} data-presentation-expert={e.expertId}>
          <strong>{e.expertId}</strong>
          <small>原版本 {e.expertRevision}</small>
          {data.modules
            .filter((m) => m.expertId === e.expertId)
            .map((m) => (
              <Choice key={m.pluginId} {...props} expert={e} entry={m} />
            ))}
        </article>
      ))}
    </section>
  )
}
