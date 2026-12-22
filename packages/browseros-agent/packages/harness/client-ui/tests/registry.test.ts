import { expect, mock, test } from 'bun:test'
import {
  type SlotContribution,
  type SlotRegistrar,
  SlotRegistry,
} from '../src/slots'

const header = 'sidebar.header'
const result = 'sidebar.expert-result'
const component = () => null
const action = { name: header, id: 'tools', component } as const
const report = {
  name: result,
  key: 'report',
  target: Object.freeze({
    expertId: 'reports',
    expertRevision: crypto.randomUUID(),
    origin: 'first' as const,
    version: 2,
  }),
  schemaVersion: 1,
  component,
} as const

test('Shell 按实际位置声明，其他位置及内置 root 不能由插件占用', () => {
  const registry = new SlotRegistry()
  const add = (entry: SlotContribution) =>
    registry.activate('test', (slots) => slots.register(entry))
  expect(() => add(action)).toThrow('not declared')
  expect(() => registry.declare(header, header)).toThrow('重复声明')
  const close = registry.declare(header)
  expect(() => registry.declare(result)).toThrow()
  expect(() => add(report)).toThrow('not declared')
  for (const name of ['root', 'sidebar.send', '__proto__', 'constructor']) {
    const invalid = { ...action, name } as SlotContribution
    expect(() => add(invalid)).toThrow('未知侧边栏位置')
    expect(() => registry.declare(invalid.name)).toThrow('未知侧边栏位置')
  }
  close()
  registry.declare(
    header,
    'sidebar.agent-list',
    'sidebar.expert-tabs',
    result,
    'sidebar.task-progress',
    'sidebar.footer',
  )
  add(report)
  for (const name of [
    header,
    'sidebar.agent-list',
    'sidebar.expert-tabs',
    'sidebar.task-progress',
    'sidebar.footer',
  ] as const) {
    if (name === 'sidebar.expert-tabs')
      add({ ...action, name, id: 'test/knowledge/skills', label: '技能详情' })
    else add({ ...action, name })
    expect(registry.entries(name)).toHaveLength(1)
  }
})

test('list 按 order 稳定排序，按位置合并通知，取消后不再交付', async () => {
  const registry = new SlotRegistry()
  const listener = mock(() => {})
  const unsubscribe = registry.subscribe(header, listener)
  registry.declare(header, result)
  const empty = registry.entries(header)
  const remove = registry.activate('one', (slots) => {
    slots.register({ ...action, id: 'last', order: 10 })
    slots.register({ ...action, id: 'a' })
    slots.register({ ...action, id: 'b' })
    slots.register({ ...action, id: 'first', order: -1 })
  })
  const snapshot = registry.entries(header)
  expect(snapshot).not.toBe(empty)
  expect(registry.entries(header)).toBe(snapshot)
  expect(snapshot.map((e) => e.options.id)).toEqual(['first', 'a', 'b', 'last'])
  expect(listener).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(listener).toHaveBeenCalledTimes(1)
  registry.activate('two', (slots) => slots.register(report))
  await Promise.resolve()
  expect(listener).toHaveBeenCalledTimes(1)
  remove()
  unsubscribe()
  await Promise.resolve()
  expect(listener).toHaveBeenCalledTimes(1)
  expect(registry.entries(header)).toHaveLength(0)
})

test('不同 priority、order、版本或 owner 均不能覆盖，激活失败只回滚本次实例', () => {
  const registry = new SlotRegistry()
  registry.declare(header, result)
  const injected = {
    ...action,
    priority: 5,
    registrant: 'imposter',
    children: { 'sidebar.footer': { kind: 'list', scope: 'root' } },
  }
  const remove = registry.activate('first', (slots) => {
    slots.register(injected)
    slots.register(report)
  })
  for (const duplicate of [
    { ...action, order: -1, priority: -10 },
    { ...report, schemaVersion: 2, priority: 42 },
  ]) {
    expect(() =>
      registry.activate('second', (slots) => {
        slots.register({ ...action, id: 'rollback' })
        slots.register(duplicate)
      }),
    ).toThrow('already has')
  }
  expect(registry.entries(header).map((e) => e.registrant)).toEqual(['first'])
  expect(registry.entries(result)).toHaveLength(1)
  expect(() =>
    registry.activate('other', (slots) => {
      slots.register({ ...action, name: 'sidebar.footer' })
    }),
  ).toThrow('not declared')
  remove()
  const dispose = registry.activate('second', (slots) => slots.register(action))
  remove()
  expect(registry.entries(header)[0]?.registrant).toBe('second')
  dispose()
})

test('拒绝无效的标识、顺序、版本及非本地组件类型', () => {
  const registry = new SlotRegistry()
  registry.declare(header, result)
  for (const entry of [
    { ...action, id: ' ' },
    { ...action, order: Number.NaN },
    { ...report, key: '' },
    { ...report, schemaVersion: 0 },
    { ...report, target: null },
    { ...report, target: { ...report.target, expertId: 'other/name' } },
    { ...report, target: { ...report.target, expertRevision: 'unknown' } },
    { ...report, target: { ...report.target, origin: 'model' } },
    { ...report, target: { ...report.target, version: 0 } },
    { ...report, target: { ...report.target, version: 1.5 } },
    { ...action, component: 'script' },
  ]) {
    expect(() =>
      registry.activate('plugin', (slots) =>
        slots.register(entry as SlotContribution),
      ),
    ).toThrow()
  }
  expect(registry.entries(header)).toHaveLength(0)
  expect(registry.entries(result)).toHaveLength(0)
})

test('inject 随声明同步重挂，旧句柄及已释放实例不会影响新贡献', () => {
  const registry = new SlotRegistry()
  let retained: SlotRegistrar | undefined
  const conflict = mock(() => {})
  const waiting = { ...action }
  const unload = registry.activate('plugin', (slots) => {
    retained = slots
    slots.inject(waiting, conflict)
  })
  Object.assign(waiting, { id: 'changed' })
  const stopped = registry.activate('stopped', (slots) => {
    slots.inject({ ...action, id: 'never' }, conflict)
  })
  stopped()
  for (let i = 0; i < 4; i++) {
    const close = registry.declare(header)
    expect(registry.entries(header).map((e) => e.options.id)).toEqual(['tools'])
    close()
    close()
    expect(registry.entries(header)).toHaveLength(0)
  }
  registry.declare(header)
  unload()
  unload()
  expect(() => retained?.register(action)).toThrow('已释放')
  expect(registry.entries(header)).toHaveLength(0)
  expect(conflict).not.toHaveBeenCalled()
})

test('迟到冲突只终止失败的注入，不破坏 Shell 声明、撤销或其他订阅', async () => {
  const registry = new SlotRegistry()
  const conflict = mock(() => {})
  const bind = (owner: string) =>
    registry.activate(owner, (slots) => slots.inject(action, conflict))
  const first = bind('first')
  bind('loser')
  const close = registry.declare(header)
  expect(() => bind('immediate')).toThrow('already has')
  expect(registry.entries(header).map((e) => e.registrant)).toEqual(['first'])
  await Promise.resolve()
  expect(conflict).toHaveBeenCalledTimes(1)
  close()
  first()
  registry.declare(header)
  expect(registry.entries(header)).toHaveLength(0)
})

test('声明和插件在同一轮替换，已卸载实例的冲突回调和过期撤销都失效', async () => {
  const registry = new SlotRegistry()
  const conflict = mock(() => {})
  const winner = registry.activate('winner', (slots) =>
    slots.inject(action, conflict),
  )
  const loser = registry.activate('loser', (slots) =>
    slots.inject(action, conflict),
  )
  const old = registry.declare(header)
  loser()
  winner()
  const stale = registry.activate('old', (slots) => slots.register(action))
  old()
  registry.declare(header)
  registry.activate('new', (slots) => slots.register(action))
  old()
  stale()
  await Promise.resolve()
  expect(conflict).not.toHaveBeenCalled()
  expect(registry.entries(header).map((e) => e.registrant)).toEqual(['new'])
})
