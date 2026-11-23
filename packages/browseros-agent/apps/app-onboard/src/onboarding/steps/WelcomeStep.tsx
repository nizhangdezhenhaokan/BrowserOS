import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DisplayHeading, Em, StepCopy } from '../components/DisplayHeading'
import { StepWrap } from '../components/StepWrap'

interface WelcomeStepProps {
  onPrimary: () => void
}

export function WelcomeStep({ onPrimary }: WelcomeStepProps) {
  return (
    <StepWrap>
      <DisplayHeading>
        欢迎使用 <Em>智慧小财神</Em>
      </DisplayHeading>
      <StepCopy>
        下一步可以选择是否导入其他浏览器的历史记录、书签和已保存的登录信息。
      </StepCopy>
      <Button type="button" size="lg" onClick={onPrimary}>
        导入浏览器数据
        <ArrowRight className="size-4" />
      </Button>
    </StepWrap>
  )
}
