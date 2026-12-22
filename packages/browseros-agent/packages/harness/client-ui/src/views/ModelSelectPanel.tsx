import {
  type ChatPresetSelection,
  sameCatalogModel,
  sameChatSelection,
} from '@browseros/harness-protocol/app/preset'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import type { ModelPresets } from '../store/model-preset'

export function ConfigIdentity({ value }: { value: ChatPresetSelection }) {
  return (
    <span className="native-config-identity">
      {value.presetId} · v{value.revision} · Agent v{value.agentRevision} ·{' '}
      {value.model.modelId} · {value.model.providerId} ·{' '}
      {value.model.providerRevision}
    </span>
  )
}

/** ModelSelect 只展示 Host 已联结的组合。没有任意 Provider 输入、指令或跨组合选择。 */
export function ModelSelectPanel({
  directory,
  staged,
  locked,
  choose,
}: {
  directory: ModelPresets
  staged?: ChatPresetSelection | undefined
  locked?: boolean
  choose?: (selection: ChatPresetSelection) => void
}) {
  return (
    <div className="native-model-choices">
      <small>
        模型目录 v{directory.catalogRevision} · 预设目录 v
        {directory.presetRevision}
      </small>
      {directory.presets.length === 0 && <p>暂无获准的原生对话配置。</p>}
      {directory.presets.map(({ selection, isDefault }) => {
        const model = directory.models.find((item) =>
          sameCatalogModel(item, selection.model),
        )
        if (!model) return null
        const selected = sameChatSelection(staged, selection)
        return (
          <div key={selection.presetId} className="native-model-choice">
            <strong>{model.displayName}</strong>{' '}
            {isDefault && <Pill>默认</Pill>}
            <small>
              上下文 {model.capabilities.contextWindowTokens} · 最多输出{' '}
              {model.capabilities.maxOutputTokens} Token · 纯文本
            </small>
            <ConfigIdentity value={selection} />
            {choose && (
              <Button
                size="sm"
                variant={selected ? 'primary' : 'outline'}
                aria-pressed={selected}
                data-preset={selection.presetId}
                disabled={locked || selected}
                onClick={() => choose(selection)}
              >
                {selected ? '已选本轮配置' : '本轮使用'}
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
