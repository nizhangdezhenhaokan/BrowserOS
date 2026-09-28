import { DeepSeek, Qwen } from '@lobehub/icons'
import { ArrowRight } from 'lucide-react'
import type { ComponentType } from 'react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { DisplayHeading, Em, StepCopy } from '../components/DisplayHeading'
import { StepWrap } from '../components/StepWrap'

interface SetupAgentStepProps {
  onSetup: () => void
  onLater: () => void
}

type MonoIcon = ComponentType<{ size?: number }>
interface IconEntry {
  label: string
  Icon: MonoIcon
}

// Real brand marks from @lobehub/icons (the same source the app uses). The
// default export is the mono icon: a single-path currentColor SVG, so it carries
// no data: URLs or remote refs and stays inside the WebUI resource contract.
const LLM_PROVIDERS: IconEntry[] = [
  { label: 'DeepSeek', Icon: DeepSeek },
  { label: 'Qwen', Icon: Qwen },
]

function IconChip({ label, Icon }: IconEntry) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="grid size-[42px] place-items-center rounded-[10px] border border-border bg-card text-foreground transition-all duration-150 hover:-translate-y-0.5 hover:border-accent hover:shadow-[0_6px_14px_var(--color-accent-tint)]" />
        }
      >
        <Icon size={23} />
        <span className="sr-only">{label}</span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Final step. The actual provider / agent setup lives in the full BrowserOS app
 * at #/settings/ai; this screen shows the breadth of what is supported and hands
 * off. `bridge.complete()` lets the native first-run finish and open the app on
 * that screen. The two exits differ only in intent today; the landing route is
 * decided natively (see the onboarding plan).
 */
export function SetupAgentStep({ onSetup, onLater }: SetupAgentStepProps) {
  return (
    <TooltipProvider>
      <StepWrap>
        <DisplayHeading>
          设置你的<Em>智能体</Em>
        </DisplayHeading>
        <StepCopy>
          选择大模型服务提供商。随后将打开 GensideAI 以完成设置。
        </StepCopy>
        <div className="mb-6 flex max-w-[480px] flex-col gap-[18px]">
          <div>
            <div className="mb-2.5 font-bold text-[11px] text-ink-3 uppercase tracking-[0.08em]">
              支持的大模型服务提供商
            </div>
            <div className="flex flex-wrap gap-2">
              {LLM_PROVIDERS.map((entry) => (
                <IconChip key={entry.label} {...entry} />
              ))}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="lg" onClick={onSetup}>
            设置我的智能体
            <ArrowRight className="size-4" />
          </Button>
          <Button type="button" size="lg" variant="ghost" onClick={onLater}>
            稍后再设置
          </Button>
        </div>
      </StepWrap>
    </TooltipProvider>
  )
}
