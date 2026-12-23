import {
  isCalendarSchedule,
  isIntervalSchedule,
  MAX_REPEAT_INTERVAL_MINUTES,
} from '@browseros/shared/schedules'
import dayjs from 'dayjs'
import { Info, Repeat } from 'lucide-react'
import { useFormContext, useWatch } from 'react-hook-form'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { previewScheduledTriggers } from '@/lib/schedules/createAlarmFromJob'
import {
  type ScheduledTaskFormValues,
  scheduledTaskInput,
  scheduledTaskLabel,
  weekdayNames,
} from './scheduled-task-form'

const compactSelect =
  'rounded border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900'
const hourOptions = Array.from({ length: 24 }, (_, i) =>
  String(i).padStart(2, '0'),
)
const minuteOptions = Array.from({ length: 60 }, (_, i) =>
  String(i).padStart(2, '0'),
)
const weekdayOptions = [1, 2, 3, 4, 5, 6, 0].map((value) => ({
  value,
  label: weekdayNames[value],
}))
const monthDayOptions = Array.from({ length: 31 }, (_, i) => ({
  value: i + 1,
  label: `${i + 1}日`,
}))

function CalendarFields({
  type,
  monthDay,
}: {
  type: 'daily' | 'weekly' | 'monthly'
  monthDay: number
}) {
  const { control } = useFormContext<ScheduledTaskFormValues>()
  const weekly = type === 'weekly'

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        {type !== 'daily' && (
          <FormField
            control={control}
            name={weekly ? 'scheduleWeekday' : 'scheduleMonthDay'}
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center gap-2">
                  <FormLabel className="text-slate-500 text-xs dark:text-slate-400">
                    {weekly ? '星期' : '日期'}
                  </FormLabel>
                  <FormControl>
                    <select
                      {...field}
                      className={compactSelect}
                      onChange={(event) =>
                        field.onChange(Number(event.currentTarget.value))
                      }
                    >
                      {(weekly ? weekdayOptions : monthDayOptions).map(
                        ({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </FormControl>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
        )}
        <FormField
          control={control}
          name="scheduleTime"
          render={({ field }) => {
            const [hour, minute] = field.value.split(':')
            return (
              <FormItem>
                <div className="flex items-center gap-2">
                  <FormLabel className="text-slate-500 text-xs dark:text-slate-400">
                    时间
                  </FormLabel>
                  <FormControl>
                    <select
                      aria-label="执行小时"
                      className={compactSelect}
                      value={hour}
                      onBlur={field.onBlur}
                      ref={field.ref}
                      onChange={(event) =>
                        field.onChange(`${event.currentTarget.value}:${minute}`)
                      }
                    >
                      {hourOptions.map((value) => (
                        <option key={value} value={value}>
                          {value}时
                        </option>
                      ))}
                    </select>
                  </FormControl>
                  <span aria-hidden="true" className="font-bold text-slate-400">
                    :
                  </span>
                  <select
                    aria-label="执行分钟"
                    className={compactSelect}
                    value={minute}
                    onBlur={field.onBlur}
                    onChange={(event) =>
                      field.onChange(`${hour}:${event.currentTarget.value}`)
                    }
                  >
                    {minuteOptions.map((value) => (
                      <option key={value} value={value}>
                        {value}分
                      </option>
                    ))}
                  </select>
                </div>
                <FormMessage />
              </FormItem>
            )
          }}
        />
      </div>
      {type === 'monthly' && monthDay > 28 && (
        <p className="text-slate-500 text-xs dark:text-slate-400">
          当月没有所选日期时，顺延到下一个有该日期的月份。
        </p>
      )}
    </div>
  )
}

function IntervalField({ hourly }: { hourly: boolean }) {
  const { control } = useFormContext<ScheduledTaskFormValues>()

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
      <FormField
        control={control}
        name="scheduleInterval"
        render={({ field }) => (
          <FormItem>
            <FormLabel className="text-xs">
              执行间隔（{hourly ? '小时' : '分钟'}）
            </FormLabel>
            <FormControl>
              <Input
                {...field}
                type="number"
                min={1}
                max={hourly ? 24 : 60}
                className={scheduledTaskInput}
                value={field.value ?? ''}
                onChange={(event) =>
                  field.onChange(
                    event.currentTarget.value
                      ? event.currentTarget.valueAsNumber
                      : undefined,
                  )
                }
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}

function RepeatIntervalField() {
  const { control } = useFormContext<ScheduledTaskFormValues>()
  return (
    <div
      id="trigger-condition-loop-field"
      className="rounded-lg border border-blue-100/80 bg-blue-50/40 p-2.5 text-slate-700 text-xs dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-slate-200"
    >
      <FormField
        control={control}
        name="repeatInterval"
        render={({ field }) => (
          <FormItem>
            <div className="flex flex-wrap items-center gap-2">
              <Repeat
                aria-hidden="true"
                className="size-3.5 shrink-0 text-blue-500"
              />
              <FormLabel className="text-xs">每隔</FormLabel>
              <FormControl>
                <input
                  {...field}
                  type="number"
                  aria-label="循环执行间隔（分钟）"
                  min={1}
                  max={MAX_REPEAT_INTERVAL_MINUTES}
                  value={field.value ?? ''}
                  onChange={(event) =>
                    field.onChange(
                      event.currentTarget.value
                        ? event.currentTarget.valueAsNumber
                        : undefined,
                    )
                  }
                  className="w-16 rounded border border-slate-200 bg-white px-2 py-1 text-center font-mono text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950"
                />
              </FormControl>
              <span className="font-medium">min 循环执行</span>
            </div>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}

function TriggerPreview({
  type,
  time,
  day,
  repeat,
}: {
  type: 'startup' | 'daily' | 'weekly' | 'monthly'
  time: string
  day?: number
  repeat?: number
}) {
  const triggers = previewScheduledTriggers({
    scheduleType: type,
    scheduleTime: time,
    scheduleDay: day,
    repeatInterval: repeat,
  })
  if (type !== 'startup' && !triggers.length) return null
  return (
    <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-950">
      <div className="flex flex-wrap justify-between gap-1 font-medium text-slate-500 dark:text-slate-400">
        <span>触发预览</span>
        {triggers.length > 0 && (
          <span className="text-emerald-700 dark:text-emerald-400">
            本地时区
          </span>
        )}
      </div>
      {type === 'startup' ? (
        <p>下次冷启动时执行{repeat ? `，之后每隔 ${repeat} 分钟执行` : ''}。</p>
      ) : (
        <ol
          aria-label="未来 5 次触发时间"
          className="grid grid-cols-3 gap-1.5 text-center font-mono text-[10px] sm:grid-cols-5"
        >
          {triggers.map((timestamp) => (
            <li
              key={timestamp}
              className="rounded-md border border-slate-200 bg-white px-1.5 py-1 dark:border-slate-800 dark:bg-slate-900"
            >
              <time
                dateTime={new Date(timestamp).toISOString()}
                className="block text-slate-500 dark:text-slate-400"
              >
                {dayjs(timestamp).format('MM-DD')}
                <strong className="block text-blue-700 dark:text-blue-300">
                  {dayjs(timestamp).format('HH:mm')}
                </strong>
              </time>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function ScheduledTaskTriggerFields() {
  const { control, register } = useFormContext<ScheduledTaskFormValues>()
  const [type, time, weekday, monthDay, repeatEnabled, repeatInterval] =
    useWatch({
      control,
      name: [
        'scheduleType',
        'scheduleTime',
        'scheduleWeekday',
        'scheduleMonthDay',
        'repeatEnabled',
        'repeatInterval',
      ],
    })
  const fixedInterval = isIntervalSchedule(type)
  const intervalLabel =
    type === 'hourly'
      ? '每 N 小时'
      : type === 'minutes'
        ? '每 N 分钟'
        : undefined
  const repeat =
    repeatEnabled &&
    repeatInterval &&
    Number.isInteger(repeatInterval) &&
    repeatInterval >= 1 &&
    repeatInterval <= MAX_REPEAT_INTERVAL_MINUTES
      ? repeatInterval
      : undefined

  return (
    <fieldset className="min-w-0 space-y-2.5">
      <legend className={`mb-2 ${scheduledTaskLabel}`}>
        执行条件{' '}
        <span className="text-rose-500" aria-hidden="true">
          *
        </span>
      </legend>
      <FormField
        control={control}
        name="scheduleType"
        render={({ field }) => (
          <FormItem>
            <div className="flex items-center gap-2">
              <FormLabel className="shrink-0 text-slate-500 text-xs dark:text-slate-400">
                触发条件
              </FormLabel>
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl>
                  <SelectTrigger className={scheduledTaskInput}>
                    <SelectValue placeholder="请选择">
                      {intervalLabel}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent className="text-xs">
                  <SelectItem value="startup">产品启动</SelectItem>
                  <SelectItem value="daily">每天</SelectItem>
                  <SelectItem value="weekly">每周</SelectItem>
                  <SelectItem value="monthly">每月</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <FormMessage />
          </FormItem>
        )}
      />

      {!fixedInterval && (
        <label className="inline-flex cursor-pointer select-none items-center gap-2 pl-0.5 font-medium text-slate-700 text-xs hover:text-slate-900 dark:text-slate-200 dark:hover:text-white">
          <input
            id="checkbox-loop-exec"
            type="checkbox"
            className="size-3.5 shrink-0 cursor-pointer accent-blue-600"
            {...register('repeatEnabled')}
          />
          触发后循环执行
        </label>
      )}

      {type === 'startup' && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-slate-500 text-xs dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
          <Info aria-hidden="true" className="size-4 shrink-0 text-blue-500" />
          随 AI 浏览器每次冷启动时自动触发执行一次，无需配置具体执行时间。
        </div>
      )}
      {isCalendarSchedule(type) && (
        <CalendarFields type={type} monthDay={monthDay} />
      )}
      {fixedInterval && <IntervalField hourly={type === 'hourly'} />}
      {repeatEnabled && !fixedInterval && <RepeatIntervalField />}
      {(type === 'startup' || isCalendarSchedule(type)) && (
        <TriggerPreview
          type={type}
          time={time}
          day={type === 'weekly' ? weekday : monthDay}
          repeat={repeat}
        />
      )}
    </fieldset>
  )
}
