import { CircleAlert, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DisplayHeading, StepCopy } from '../components/DisplayHeading'

interface SetupStepProps {
  failed: boolean
  onRetry: () => void
}

/** Shows progress or recovery while Chromium opens the browser window. */
export function SetupStep({ failed, onRetry }: SetupStepProps) {
  return (
    <div className="flex flex-1 items-center">
      <div className="w-full max-w-[560px]">
        <div role={failed ? 'alert' : 'status'} aria-atomic="true">
          {failed ? (
            <CircleAlert
              aria-hidden="true"
              className="mb-6 size-8 text-accent"
            />
          ) : (
            <LoaderCircle
              aria-hidden="true"
              className="mb-6 size-8 text-accent motion-safe:animate-spin"
            />
          )}
          <DisplayHeading>
            {failed ? '暂时无法打开浏览器' : '正在打开浏览器'}
          </DisplayHeading>
          <StepCopy>{failed ? '请重试。' : '请稍候。'}</StepCopy>
        </div>
        {failed && (
          <Button type="button" size="lg" onClick={onRetry}>
            重试
          </Button>
        )}
      </div>
    </div>
  )
}
