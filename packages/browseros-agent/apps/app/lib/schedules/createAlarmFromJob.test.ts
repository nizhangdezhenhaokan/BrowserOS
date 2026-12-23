import { describe, expect, test } from 'bun:test'
import {
  getNextCalendarTrigger,
  getScheduledAlarmInfo,
  previewScheduledTriggers,
} from './createAlarmFromJob'

const local = (year: number, month: number, day: number, hour = 9) =>
  new Date(year, month - 1, day, hour).getTime()

describe('calendar schedule', () => {
  test('advances from today to tomorrow after the daily time', () => {
    const trigger = { scheduleType: 'daily', scheduleTime: '09:00' } as const
    const today = local(2026, 11, 20)
    expect(getNextCalendarTrigger(trigger, today - 1)).toBe(today)
    expect(getNextCalendarTrigger(trigger, today)).toBe(local(2026, 11, 21))
  })

  test('supports Sunday and returns the same weekday the following week', () => {
    const trigger = {
      scheduleType: 'weekly',
      scheduleDay: 0,
      scheduleTime: '09:00',
    } as const
    expect(getNextCalendarTrigger(trigger, local(2026, 11, 20))).toBe(
      local(2026, 11, 22),
    )
    expect(getNextCalendarTrigger(trigger, local(2026, 11, 22))).toBe(
      local(2026, 11, 29),
    )
  })

  test('skips months missing the selected day and follows leap years', () => {
    const trigger = {
      scheduleType: 'monthly',
      scheduleDay: 31,
      scheduleTime: '09:00',
    } as const
    expect(getNextCalendarTrigger(trigger, local(2027, 1, 31))).toBe(
      local(2027, 3, 31),
    )
    const leap = { ...trigger, scheduleDay: 29 }
    expect(getNextCalendarTrigger(leap, local(2027, 1, 29))).toBe(
      local(2027, 3, 29),
    )
    expect(getNextCalendarTrigger(leap, local(2028, 1, 29))).toBe(
      local(2028, 2, 29),
    )
  })

  test('includes repeats in the preview with one entry at a coincident trigger', () => {
    const preview = previewScheduledTriggers(
      {
        scheduleType: 'daily',
        scheduleTime: '09:00',
        repeatInterval: 720,
      },
      local(2026, 11, 20, 8),
    )
    expect(preview).toEqual([
      local(2026, 11, 20),
      local(2026, 11, 20, 21),
      local(2026, 11, 21),
      local(2026, 11, 21, 21),
      local(2026, 11, 22),
    ])
  })

  test('uses the startup event while supporting saved hourly jobs', () => {
    expect(
      getScheduledAlarmInfo({ name: 'on boot', scheduleType: 'startup' }),
    ).toBeUndefined()
    expect(
      getScheduledAlarmInfo({
        name: 'legacy',
        scheduleType: 'hourly',
        scheduleInterval: 2,
      }),
    ).toEqual({ delayInMinutes: 120, periodInMinutes: 120 })
  })
})
