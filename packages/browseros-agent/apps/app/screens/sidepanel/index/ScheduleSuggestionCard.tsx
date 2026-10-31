import { Clock, X } from 'lucide-react'
import { type FC, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  BREADCRUMB_SCHEDULE_CLICKED_EVENT,
  BREADCRUMB_SCHEDULE_DISMISSED_EVENT,
} from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import type { NudgeData } from './getMessageSegments'
import { getScheduleCardParams } from './schedule-card.helpers'

export interface ScheduleSuggestionCardProps {
  data: NudgeData
  isLastMessage: boolean
}

export const ScheduleSuggestionCard: FC<ScheduleSuggestionCardProps> = ({
  data,
  isLastMessage,
}) => {
  const isCreated = data.type === 'schedule_created'
  const [dismissed, setDismissed] = useState(!isCreated && !isLastMessage)

  const suggestedName = (data.suggestedName as string) ?? '定时任务'
  const scheduleType = (data.scheduleType as string) ?? 'daily'
  const scheduleTime = (data.scheduleTime as string) ?? '09:00'
  const interval = (data.scheduleInterval as number) ?? 1

  useEffect(() => {
    if (!isCreated && !isLastMessage) {
      setDismissed(true)
    }
  }, [isCreated, isLastMessage])

  const handleDismiss = () => {
    track(BREADCRUMB_SCHEDULE_DISMISSED_EVENT, {
      suggested_name: suggestedName,
    })
    setDismissed(true)
  }

  if (dismissed) return null

  const scheduleLabel =
    scheduleType === 'daily'
      ? `每天 ${scheduleTime}`
      : scheduleType === 'minutes'
        ? `每 ${interval} 分钟`
        : `每 ${interval} 小时`

  const handleSchedule = () => {
    track(BREADCRUMB_SCHEDULE_CLICKED_EVENT, {
      suggested_name: suggestedName,
      schedule_type: scheduleType,
    })

    const params = getScheduleCardParams(data)

    const url = chrome.runtime.getURL(
      `app.html#/scheduled?${params.toString()}`,
    )
    chrome.tabs.create({ url })
  }

  return (
    <div className="relative rounded-lg border border-border/50 bg-card p-4 shadow-sm">
      <button
        type="button"
        aria-label="关闭定时任务卡片"
        onClick={handleDismiss}
        className="absolute top-2 right-2 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>

      <div className="flex items-start gap-3 pr-6">
        <Clock className="h-5 w-5 shrink-0 text-[var(--accent-orange)]" />
        <div>
          <p className="font-medium text-sm">
            {isCreated ? '定时任务已创建' : '要自动执行此任务吗？'}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            “{suggestedName}”
            {isCreated
              ? data.enabled === false
                ? '已暂停，可在设置中启用。'
                : `将${scheduleLabel}自动执行。`
              : `可${scheduleLabel}自动执行。`}
          </p>
        </div>
      </div>

      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={handleSchedule}>
          设置定时任务
        </Button>
        <Button size="sm" variant="ghost" onClick={handleDismiss}>
          {isCreated ? '关闭' : '稍后再说'}
        </Button>
      </div>
    </div>
  )
}
