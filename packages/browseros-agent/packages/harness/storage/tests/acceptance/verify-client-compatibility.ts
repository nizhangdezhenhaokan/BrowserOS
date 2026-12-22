/** PR-16 双向旧端验收。只接收已离线核验来源的阶段 D 项目快照，不能指定插件、远端脚本或用户数据库。 */
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HarnessRequestSchemas as current } from '@browseros/harness-protocol/app/schema'
import { seedNativePlugins } from '../fixtures/native-plugins'
import { sampleSkillText, seedNativeSkills } from '../fixtures/native-skills'
import * as currentServices from './sidebar-service-catalog'
import { ledger } from './sidebar-thread-history'
import { verifyProductChromium } from './verify-chromium-native-ipc'
import { verifyNativeProductGraph } from './verify-host-graph'

const [chrome, extension, previousPath, expectedHost] = process.argv.slice(2)
assert(
  chrome &&
    extension &&
    previousPath &&
    expectedHost &&
    /^[0-9a-f]{64}$/i.test(expectedHost),
  '指定 Chromium、签名扩展 ID、已核验的阶段 D 根目录和原 Host SHA-256',
)
const snapshot = await realpath(previousPath)
const root = await realpath(resolve(import.meta.dir, '../../../../..'))
assert.notEqual(snapshot, root)
const artifact = 'dist/harness-native/harness-native-host.exe'
const digest = (bytes: string | ArrayBuffer) =>
  createHash('sha256')
    .update(typeof bytes === 'string' ? bytes : new Uint8Array(bytes))
    .digest('hex')
const previousDigest = digest(
  await Bun.file(resolve(snapshot, artifact)).arrayBuffer(),
)
assert.equal(previousDigest, expectedHost.toLowerCase())
assert.notEqual(
  digest(await Bun.file(resolve(root, artifact)).arrayBuffer()),
  previousDigest,
)
const source = (file: string) =>
  pathToFileURL(resolve(snapshot, 'packages/harness', file)).href
// 由旧 Core 生成旧库，不能用现版建库再改 user_version。
const {
  createSqliteStorage,
}: typeof import('../../src/create-sqlite-storage') = await import(
  source('storage/src/create-sqlite-storage.ts')
)
const {
  createCallerAccess,
}: typeof import('../../../core/src/access/caller-access') = await import(
  source('core/src/access/caller-access.ts')
)
const {
  createHarnessCore,
}: typeof import('../../../core/src/create-harness-core') = await import(
  source('core/src/create-harness-core.ts')
)
const {
  caller,
  checkSqliteStartup,
  coreOptions,
  nativeDriver,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
}: typeof import('../fixtures/core-sqlite-harness') = await import(
  source('storage/tests/fixtures/core-sqlite-harness.ts')
)
const previousServices: typeof currentServices = await import(
  source('storage/tests/acceptance/sidebar-service-catalog.ts')
)
const {
  HarnessRequestSchemas: previous,
}: { HarnessRequestSchemas: Record<string, unknown> } = await import(
  source('protocol/src/app/schema.ts')
)
assert.equal(Object.keys(previous).length, 96)
assert.equal(Object.keys(current).length, 102)
for (const name of Object.keys(previous)) assert(Object.hasOwn(current, name))
const selected = caller('native-product-seed')
const foreign = {
  ...selected,
  principal: { profileId: 'foreign-profile', subjectId: 'foreign-subject' },
}

/** 由真实 Core 先写入两个 Profile，用同一个 SQLite 库验证读取范围。 */
async function seedThreads(path: string) {
  await mkdir(dirname(path), { recursive: true })
  const { hostEpoch } = selected
  const { owner, persistence } = await createSqliteStorage({
    ...sqliteOptions(path, hostEpoch),
    resolveAccess: async () => ({ type: 'profile' }),
  })
  const core = createHarnessCore({
    ...coreOptions(hostEpoch),
    hostEpoch,
    persistence,
    drivers: [
      nativeDriver({
        execute() {
          throw new Error('Thread seed must not execute Turns')
        },
        async interrupt() {
          throw new Error('Thread seed has no Turn to interrupt')
        },
      }),
    ],
    callerAccess: createCallerAccess(hostEpoch, async ({ caller }) =>
      caller.type === 'internal'
        ? {
            allowed: true,
            authorization: scope(hostEpoch, 'write').authorization,
          }
        : { allowed: false },
    ),
    checkStartup: (context) => checkSqliteStartup(context, persistence),
  })
  try {
    await core.start()
    const title = 'Native Host SQLite 带标题线程'
    const first = requireSuccess(
      await core.facade.createThread(selected, { title }),
    )
    const second = requireSuccess(
      await core.facade.createThread(foreign, { title: '其他 Profile' }),
    )
    return {
      selectedId: first.thread.threadId,
      foreignId: second.thread.threadId,
      title,
    }
  } finally {
    await shutdownCore(core, owner)
  }
}

function schema(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query<{ user_version: number }, []>('PRAGMA user_version').get()
    ?.user_version
}

async function verifyPanels(
  oldHost: boolean,
  left: currentServices.Inspect,
  right: currentServices.Inspect,
  path: string,
) {
  const {
    mountServices,
    serviceCount,
    services,
    verifySignedCapacity,
    closeServices,
    serviceCalls,
  } = oldHost ? currentServices : previousServices
  const initial = ledger(path)
  const panels = await mountServices(left, right)
  try {
    assert.equal(schema(path), oldHost ? 28 : 29)
    const allowed = [
      'initialize',
      'initialized',
      'service/catalog/watch',
      'skill/list',
      'mcp/list',
      'skill/read',
    ]
    if (oldHost) allowed.push('plugins/settings/read')
    for (const p of panels) {
      await p.until(
        `${services}.querySelectorAll('[data-skill]').length===5 && harnessWorkspaceSocketCount()===1`,
      )
      const probes = serviceCount('plugins/settings/read')
      assert.equal(await p.inspect(probes), 0)
      const plugins = `${services}.querySelector('[data-plugin-list]')`
      if (oldHost) {
        await p.press('可信插件')
        const unsupported = `${plugins}?.dataset.pluginList==='unsupported'`
        await p.until(unsupported)
        assert.equal(await p.inspect(probes), 1)
        await p.press('核对插件目录')
        await p.until(unsupported)
        assert.equal(
          await p.inspect(`${plugins}.querySelectorAll('button').length`),
          1,
        )
      } else {
        assert.equal(await p.inspect(`!!${plugins}`), false)
        assert.equal(await p.inspect(serviceCount('ui/contributions/read')), 0)
      }
      const row = `${services}.querySelector('[data-skill=alpha]')`
      await p.inspect(`${row}.querySelector('button').click()`)
      await p.until(
        `${row}?.querySelector('.native-skill-text')?.textContent.includes(${JSON.stringify(sampleSkillText)})`,
      )
      assert.equal(await p.inspect(serviceCount('skill/read')), 1)
      assert.equal(await p.inspect(`!!${row}.querySelector('b')`), false)
      assert.equal(await p.inspect(probes), oldHost ? 1 : 0)
      const methods = await p.inspect(
        `[...new Set(${serviceCalls}.map(x=>x.method))]`,
      )
      assert(Array.isArray(methods))
      assert.deepEqual(
        methods.filter((m) => !allowed.includes(m)),
        [],
      )
      console.log(
        'Cross-version panel PASS',
        await verifySignedCapacity(p),
        methods,
      )
    }
    if (!oldHost) {
      using db = new Database(path, { readonly: true })
      assert.deepEqual(
        db.query('SELECT * FROM harness_plugin_settings').all(),
        [],
      )
    }
    assert.deepEqual(ledger(path), initial)
  } finally {
    await closeServices(panels)
  }
}

for (const oldHost of [true, false]) {
  const label = oldHost ? 'D Host + current Client' : 'current Host + D Client'
  const app = oldHost ? root : snapshot
  const host = resolve(oldHost ? snapshot : root, artifact)
  const graph = verifyNativeProductGraph(
    await Bun.file(`${host}.meta.json`).json(),
    host,
  )
  assert.equal(graph.cordisModules, 0)
  // 各自的 mountServices 使用各自的 import.meta.dir 构建对应版本的真实组件。
  const client = await Bun.build({
    entrypoints: [
      resolve(app, 'apps/app/tests/acceptance/service-catalog.probe.tsx'),
    ],
    format: 'iife',
    target: 'browser',
  })
  const entry = client.outputs.find((x) => x.kind === 'entry-point')
  assert(client.success && entry)
  const text = await entry.text()
  assert(text.includes('skill/list'))
  for (const method of ['plugins/settings/read', 'ui/presentation/set'])
    assert.equal(text.includes(method), oldHost)
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^HARNESS_/i.test(k)),
  )
  await verifyProductChromium(
    chrome,
    host,
    extension,
    async (path) => {
      const seed = await seedThreads(path)
      assert.equal(schema(path), 28)
      const skills = await seedNativeSkills(path, selected.principal)
      Object.assign(environment, skills.environment)
      if (!oldHost) {
        const enabled = await seedNativePlugins(path, selected.principal, {
          client: { enabled: true, bind: true, manage: true },
          outline: { manage: true },
        })
        Object.assign(environment, enabled.environment)
      }
      return { ...seed, surface: verifyPanels.bind(null, oldHost) }
    },
    undefined,
    { environment },
  )
  console.log(
    'Cross-version PASS',
    label,
    'graph',
    graph.modules,
    'Cordis',
    graph.cordisModules,
    'client SHA-256',
    digest(text),
  )
}
