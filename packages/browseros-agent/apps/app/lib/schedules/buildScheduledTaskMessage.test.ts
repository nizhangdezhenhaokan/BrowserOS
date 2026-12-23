import { describe, expect, it } from 'bun:test'
import {
  buildScheduledAutomationTask,
  buildScheduledTaskMessage,
  getScheduledAutomationTask,
} from './buildScheduledTaskMessage'

const skills = [
  { id: 'finance', name: '财务取数', enabled: true },
  { id: 'summary', name: '报表汇总', enabled: true },
  { id: 'disabled', name: '停用技能', enabled: false },
]

describe('scheduled task skill instructions', () => {
  it('restores a saved direct automation selection and its recording reference', () => {
    const task = {
      id: '32db7548-b731-4b62-b376-3494d08d5013',
      name: '已录制的账单查询',
      automationSessionId: 'recorded-session',
    }
    const job = buildScheduledAutomationTask(task)
    expect(getScheduledAutomationTask(job)).toEqual(task)
    const [{ name, start }] = job.skillMentions
    expect(job.query.startsWith(name, start)).toBe(true)
  })
  it('leaves the original instruction unchanged when no skill is selected', () => {
    expect(buildScheduledTaskMessage('  原始任务\n')).toBe('  原始任务\n')
  })

  it('provides a runnable instruction when only a skill was selected', () => {
    const message = buildScheduledTaskMessage('', ['finance'], skills)
    expect(message).toStartWith('请按说明执行本任务指定的技能。')
    expect(message).toContain('id: "finance"')
  })

  it('includes current skill names and IDs for one or multiple selections', () => {
    const one = buildScheduledTaskMessage('任务指令', ['finance'], skills)
    expect(one).toStartWith('任务指令\n\n')
    expect(one).toContain('财务取数')
    expect(one).toContain('id: "finance"')
    expect(one).toContain('load_skill')
    expect(one).not.toContain('报表汇总')
    const multiple = buildScheduledTaskMessage(
      '任务指令',
      ['summary', 'finance', 'summary'],
      skills,
    )
    expect(multiple.match(/id: "summary"/g)).toHaveLength(1)
    expect(multiple.indexOf('报表汇总')).toBeLessThan(
      multiple.indexOf('财务取数'),
    )
  })

  it('reports all missing or disabled selections instead of running a partial task', () => {
    expect(() =>
      buildScheduledTaskMessage(
        '任务',
        ['finance', 'disabled', 'deleted'],
        skills,
      ),
    ).toThrow('停用技能（disabled）、deleted')
  })

  it('quotes skill metadata so a name cannot add instruction lines', () => {
    const message = buildScheduledTaskMessage(
      '任务',
      ['finance'],
      [{ id: 'finance', name: '技能\n另一行', enabled: true }],
    )
    expect(message).toContain('"技能\\n另一行"')
  })
})
