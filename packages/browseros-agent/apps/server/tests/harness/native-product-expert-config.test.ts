import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { credentialRef } from '@browseros/harness-credentials/api'
import { MAX_TURN_EXPERTS } from '@browseros/harness-protocol/app/agent'
import { readNativeProductExpertOptions } from '../../src/harness/native-product-expert-config'

const profileBinding = { profileId: 'profile', subjectId: 'subject' }
const reference = credentialRef('HARNESS_NATIVE_EXPERT_TOKEN_REPORTS')
const entry = {
  expertId: 'reports',
  configRevision: 'v1',
  cardUrl: 'https://expert.test/card',
  endpoints: ['https://expert.test/tasks'],
  authentication: 'bearer',
  credentialRef: reference,
}
const environment = (experts: unknown[] = [entry]) => ({
  HARNESS_NATIVE_EXPERTS: '1',
  HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({ profileBinding, experts }),
  HARNESS_NATIVE_EXPERT_TOKEN_REPORTS: 'test-key',
})
const read = (env: Record<string, string | undefined>) =>
  readNativeProductExpertOptions(env, profileBinding)
const invalid = /^Native Host 专家启动配置无效$/

test('没有显式启用或身份不符时不读取专家凭据和私网策略', async () => {
  const env = {
    ...environment(),
    get HARNESS_NATIVE_EXPERT_TOKEN_REPORTS(): string {
      throw new Error('不得读取其他 Profile 的凭据')
    },
    HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS: 'invalid',
  }
  expect(await read({})).toBeUndefined()
  for (const principal of [
    { ...profileBinding, profileId: 'other' },
    { ...profileBinding, subjectId: 'other' },
  ])
    expect(await readNativeProductExpertOptions(env, principal)).toBeUndefined()
  env.HARNESS_NATIVE_EXPERTS = '0'
  expect(await read(env)).toBeUndefined()
})

test('整批配置冻结，私有凭据快照只接受本次发现的引用', async () => {
  const env = { ...environment(), HARNESS_NATIVE_BROWSER_API_KEY: 'model-key' }
  const options = await read(env)
  assert(options)
  expect(Object.isFrozen(options)).toBe(true)
  expect(Object.isFrozen(options.profileBinding)).toBe(true)
  expect(Object.isFrozen(options.experts)).toBe(true)
  expect(Object.isFrozen(options.experts[0])).toBe(true)
  expect(Object.isFrozen(options.experts[0]?.endpoints)).toBe(true)
  expect(JSON.stringify(options)).not.toContain('test-key')
  env.HARNESS_NATIVE_EXPERT_TOKEN_REPORTS = 'changed'
  const signal = new AbortController().signal
  expect((await options.credentialSource(reference, signal))?.key).toBe(
    'test-key',
  )
  expect(
    await options.credentialSource(
      credentialRef('HARNESS_NATIVE_BROWSER_API_KEY'),
      signal,
    ),
  ).toBeNull()
})

test('缺失、超限、语法错误及未知字段只报告固定的启动错误', async () => {
  for (const raw of [
    undefined,
    '',
    'secret',
    ' '.repeat(32769),
    '{}',
    JSON.stringify({
      profileBinding,
      experts: [entry],
      allowedPrivateHosts: ['*'],
    }),
    JSON.stringify({
      profileBinding: { profileId: 'profile' },
      experts: [entry],
    }),
  ]) {
    await expect(
      read({ ...environment(), HARNESS_NATIVE_EXPERT_CONFIG: raw }),
    ).rejects.toThrow(invalid)
  }
  await expect(
    read({ ...environment(), HARNESS_NATIVE_EXPERTS: 'true' }),
  ).rejects.toThrow(invalid)
  for (const host of ['*.test', '127.0.0.1/32/extra', '127.0.0.1/33'])
    await expect(
      read({
        ...environment(),
        HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS: JSON.stringify([host]),
      }),
    ).rejects.toThrow(invalid)
})

test('专家数量与 Turn 共用限制，拒绝重复 ID 和不完整候选', async () => {
  const entries = Array.from({ length: MAX_TURN_EXPERTS }, (_, n) => ({
    ...entry,
    expertId: `expert-${n}`,
  }))
  expect((await read(environment(entries)))?.experts.length).toBe(
    MAX_TURN_EXPERTS,
  )
  for (const experts of [
    [],
    [...entries, entry],
    [entry, { ...entry, configRevision: 'v2' }],
    [{ ...entry, expertId: 'invalid:id' }],
    [{ ...entry, configRevision: '' }],
    [{ ...entry, endpoints: [] }],
    [{ ...entry, endpoints: Array(9).fill(entry.cardUrl) }],
    [{ ...entry, authentication: 'basic' }],
    [{ ...entry, authentication: 'none' }],
    [{ ...entry, headers: { authorization: 'secret' } }],
  ])
    await expect(read(environment(experts))).rejects.toThrow(invalid)
})

test('发现凭据不可借用模型、系统环境或内联值', async () => {
  for (const credentialRef of [
    undefined,
    'PATH',
    'HARNESS_NATIVE_BROWSER_API_KEY',
    'token',
    'HARNESS_NATIVE_EXPERT_TOKEN_',
  ]) {
    await expect(
      read(environment([{ ...entry, credentialRef }])),
    ).rejects.toThrow(invalid)
  }
  for (const key of [undefined, '', 'x\r\ny', 'x y', 'x'.repeat(4097)]) {
    await expect(
      read({ ...environment(), HARNESS_NATIVE_EXPERT_TOKEN_REPORTS: key }),
    ).rejects.toThrow(invalid)
  }
})

test('任务授权按专家和原配置逐条启用，不能从发现、后继、外部 Card 或其他 Profile 获得', async () => {
  const credential = credentialRef('HARNESS_NATIVE_EXPERT_TASK_TOKEN_REPORTS')
  const grant = {
    expertId: entry.expertId,
    configRevision: entry.configRevision,
    authentication: 'bearer',
    credentialRef: credential,
  }
  const successor = {
    ...entry,
    fromConfigRevision: 'v1',
    configRevision: 'v2',
    endpoints: ['https://next.test/tasks'],
  }
  const make = (taskGrants: unknown[]) => ({
    ...environment(),
    [credential]: 'send-only',
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      candidates: [entry],
      successors: [successor],
      taskGrants,
    }),
  })
  expect((await read(environment()))?.taskGrants).toEqual([])
  const original = make([grant])
  const options = await read(original)
  assert(options)
  expect(options.taskGrants).toEqual([grant])
  expect(Object.isFrozen(options.taskGrants)).toBe(true)
  expect(Object.isFrozen(options.taskGrants[0])).toBe(true)
  expect(JSON.stringify(options)).not.toContain('send-only')
  const signal = new AbortController().signal
  expect((await options.credentialSource(credential, signal))?.key).toBe(
    'send-only',
  )
  expect((await options.credentialSource(reference, signal))?.key).toBe(
    'test-key',
  )
  const later = { ...grant, configRevision: 'v2' }
  expect((await read(make([grant, later])))?.taskGrants).toEqual([grant, later])
  for (const foreign of [
    { ...profileBinding, profileId: 'other' },
    { ...profileBinding, subjectId: 'other' },
  ]) {
    expect(
      await readNativeProductExpertOptions(
        { ...original, [credential]: undefined },
        foreign,
      ),
    ).toBeUndefined()
  }
  for (const grants of [
    [grant, grant],
    [{ ...grant, expertId: 'unknown' }],
    [{ ...grant, configRevision: 'v3' }],
    [{ ...grant, credentialRef: reference }],
    [{ ...grant, credentialRef: 'HARNESS_NATIVE_EXPERT_MODEL_API_KEY' }],
    [{ ...grant, authentication: 'none', credentialRef: undefined }],
    [{ ...grant, endpoints: entry.endpoints }],
    [{ ...grant, key: 'inline' }],
  ])
    await expect(read(make(grants))).rejects.toThrow(invalid)
  for (const key of [undefined, '', 'bad key', 't'.repeat(4097)]) {
    await expect(read({ ...original, [credential]: key })).rejects.toThrow(
      invalid,
    )
  }
})

test('Card 和服务端点都须为无用户信息、查询和片段的 HTTPS 地址', async () => {
  for (const url of [
    'http://127.0.0.1/card',
    'https:expert.test',
    'https://user:secret@expert.test',
    'https://expert.test/#',
    'https://expert.test/?secret',
    'https://expert.test/with space',
    'https://expert.test/card\0',
    'https://expert.test/\u007f',
    `https://expert.test/${'项'.repeat(240)}`,
    `https://expert.test/${'a'.repeat(2048)}`,
    'file:///test',
    'secret',
  ]) {
    for (const invalidRoute of [{ cardUrl: url }, { endpoints: [url] }])
      await expect(
        read(
          environment([
            entry,
            { ...entry, expertId: 'second', ...invalidRoute },
          ]),
        ),
      ).rejects.toThrow(invalid)
  }
})

test('批准 HTTPS 路由不会放行私网，独立许可按目标生效', async () => {
  const target = new URL('https://127.0.0.1/card')
  const env = environment([
    {
      ...entry,
      authentication: 'none',
      credentialRef: undefined,
      cardUrl: target.href,
    },
  ])
  const denied = await read(env)
  const enabled = await read({
    ...env,
    HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS: '["127.0.0.1"]',
  })
  assert(denied && enabled)
  const signal = new AbortController().signal
  await expect(denied.network.authorize(target, signal)).rejects.toThrow(
    'allowlist',
  )
  await expect(
    enabled.network.authorize(target, signal),
  ).resolves.toMatchObject({ address: '127.0.0.1' })
  await expect(
    enabled.network.authorize(new URL('https://127.0.0.2/card'), signal),
  ).rejects.toThrow('allowlist')
})

test('可信候选可独立配置，启动清单与候选共享数量、唯一性、HTTPS 和凭据约束', async () => {
  const make = (experts: unknown[], candidates: unknown[]) => ({
    ...environment(),
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      experts,
      candidates,
    }),
  })
  const options = await read(make([], [entry]))
  assert(options)
  expect(options.experts).toEqual([])
  expect(options.candidates).toEqual([entry])
  expect(Object.isFrozen(options.candidates)).toBe(true)
  expect(Object.isFrozen(options.candidates[0]?.endpoints)).toBe(true)
  for (const input of [
    make([entry], [{ ...entry, configRevision: 'another' }]),
    make([], [entry, entry]),
    make(
      [entry],
      Array.from({ length: MAX_TURN_EXPERTS }, (_, i) => ({
        ...entry,
        expertId: `other-${i}`,
      })),
    ),
    make([], [{ ...entry, cardUrl: 'http://unsafe.test/card' }]),
    make([], [{ ...entry, credentialRef: 'UNAUTHORIZED' }]),
    make(
      [],
      [{ ...entry, credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_MISSING' }],
    ),
    make([], [{ ...entry, enabled: true }]),
  ])
    await expect(read(input)).rejects.toThrow(invalid)
})

test('后继仅绑定同一候选的可达单向链，整批预检地址、凭据和未知字段', async () => {
  const second = {
    ...entry,
    fromConfigRevision: 'v1',
    configRevision: 'v2',
    cardUrl: 'https://other.test/card',
    endpoints: ['https://other.test/tasks'],
    credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_OTHER',
  }
  const third = { ...second, fromConfigRevision: 'v2', configRevision: 'v3' }
  const make = (successors: unknown[], preset = false) => ({
    ...environment(),
    HARNESS_NATIVE_EXPERT_TOKEN_OTHER: 'different-token',
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      successors,
      ...(preset ? { experts: [entry] } : { candidates: [entry] }),
    }),
  })
  const options = await read(make([third, second]))
  assert(options)
  expect(options.candidates).toEqual([entry])
  expect(options.successors).toEqual([third, second])
  expect(Object.isFrozen(options.successors)).toBe(true)
  expect(Object.isFrozen(options.successors[0])).toBe(true)
  expect(Object.isFrozen(options.successors[0]?.endpoints)).toBe(true)
  expect(
    (
      await options.credentialSource(
        credentialRef(second.credentialRef),
        new AbortController().signal,
      )
    )?.key,
  ).toBe('different-token')
  for (const input of [
    make([second], true),
    make([third]),
    make([second, second]),
    make([second, { ...second, configRevision: 'v3' }]),
    make([second, { ...third, configRevision: 'v1' }]),
    make([{ ...second, expertId: 'other' }]),
    make([{ ...second, configRevision: 'v1' }]),
    make([{ ...second, fromConfigRevision: undefined }]),
    make([{ ...second, cardUrl: 'http://other.test/card' }]),
    make([{ ...second, endpoints: ['https://user@other.test'] }]),
    make([{ ...second, credentialRef: 'HARNESS_NATIVE_BROWSER_API_KEY' }]),
    make([{ ...second, authentication: 'none' }]),
    make([{ ...second, enabled: true }]),
    { ...make([second]), HARNESS_NATIVE_EXPERT_TOKEN_OTHER: undefined },
    make(
      Array.from({ length: MAX_TURN_EXPERTS + 1 }, (_, i) => ({
        ...second,
        fromConfigRevision: `v${i + 1}`,
        configRevision: `v${i + 2}`,
      })),
    ),
  ])
    await expect(read(input)).rejects.toThrow(invalid)
})

test('原任务查询单列授权，要求精确配置和独立凭据用途', async () => {
  const send = {
    expertId: entry.expertId,
    configRevision: entry.configRevision,
    authentication: 'bearer',
    credentialRef: 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_REPORTS',
  }
  const query = {
    ...send,
    credentialRef: 'HARNESS_NATIVE_EXPERT_READ_TOKEN_REPORTS',
  }
  const make = (taskReadGrants: unknown[], taskGrants: unknown[] = [send]) => ({
    ...environment(),
    [send.credentialRef]: 'only-send',
    [query.credentialRef]: 'only-read',
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      experts: [entry],
      taskGrants,
      taskReadGrants,
    }),
  })
  expect((await read(make([])))?.taskReadGrants).toEqual([])
  const options = await read(make([query]))
  expect(options?.taskReadGrants).toEqual([query])
  expect(JSON.stringify(options)).not.toContain('only-read')
  expect(Object.isFrozen(options?.taskReadGrants[0])).toBe(true)
  for (const grants of [
    [query, query],
    [send],
    [{ ...query, configRevision: 'other' }],
    [{ ...query, expertId: 'foreign' }],
    [{ ...query, endpoint: 'https://foreign.test' }],
  ]) {
    await expect(read(make(grants))).rejects.toThrow(invalid)
  }
  await expect(read(make([query], []))).rejects.toThrow(invalid)
  await expect(
    read({ ...make([query]), [query.credentialRef]: undefined }),
  ).rejects.toThrow(invalid)
})

test('取消需要独立凭据用途和原发送配置，不借用查询授权也不隐式开通查询', async () => {
  const send = {
    expertId: entry.expertId,
    configRevision: entry.configRevision,
    authentication: 'bearer',
    credentialRef: 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_REPORTS',
  }
  const query = {
    ...send,
    credentialRef: 'HARNESS_NATIVE_EXPERT_READ_TOKEN_REPORTS',
  }
  const cancel = {
    ...send,
    credentialRef: 'HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_REPORTS',
  }
  const make = (
    taskCancelGrants: unknown[] | undefined,
    taskGrants: unknown[] = [send],
    taskReadGrants: unknown[] = [],
  ) => ({
    ...environment(),
    [send.credentialRef]: 'only-send',
    [query.credentialRef]: 'only-read',
    [cancel.credentialRef]: 'only-cancel',
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      experts: [entry],
      taskGrants,
      taskReadGrants,
      taskCancelGrants,
    }),
  })
  expect(
    (await read(make(undefined, [send], [query])))?.taskCancelGrants,
  ).toEqual([])
  const options = await read(make([cancel]))
  assert(options)
  expect(options.taskReadGrants).toEqual([])
  expect(Object.isFrozen(options.taskCancelGrants[0])).toBe(true)
  expect(JSON.stringify(options)).not.toContain('only-cancel')
  expect(
    (await read(make([cancel], [send], [query])))?.taskCancelGrants,
  ).toEqual([cancel])
  for (const invalidEnv of [
    make([cancel], []),
    make([send]),
    make([query]),
    make([cancel, cancel]),
    make([{ ...cancel, configRevision: 'other' }]),
    make([{ ...cancel, expertId: 'foreign' }]),
    make([{ ...cancel, endpoint: 'https://other.test' }]),
    make([{ ...cancel, authentication: 'none', credentialRef: undefined }]),
    { ...make([cancel]), [cancel.credentialRef]: undefined },
  ])
    await expect(read(invalidEnv)).rejects.toThrow(invalid)
})
