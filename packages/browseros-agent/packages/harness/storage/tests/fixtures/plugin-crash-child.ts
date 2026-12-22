import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { startBrowserPresetProvider } from './deepseek-sse'
import { prepare, profileBinding, startProduct } from './native-expert-host'
import { changePlugin, seedNativePlugins } from './native-plugins'

const [path, from, point] = process.argv.slice(2)
assert(path && (from === 'static' || from === 'cordis'))
const fixture = await seedNativePlugins(path, profileBinding, {
  outline: { manage: true, discover: true, execute: true },
})
const provider = await startBrowserPresetProvider(path)
const prepared = prepare(
  path,
  undefined,
  undefined,
  undefined,
  provider.config,
  profileBinding,
  { plugins: await fixture.options() },
)
const directory = prepared.product.bootstrap.serviceSources?.plugins
assert(directory)
const host = startProduct(from, prepared)
await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
const wire = await host.connect()
const change = changePlugin(await wire.result('plugins/settings/read', {}))
await Bun.write(
  `${path}.pending`,
  JSON.stringify({ hostEpoch: host.hostEpoch, change, pid: process.pid }),
)
if (point === 'published') {
  directory.watch(() => {
    if (directory.selected()) process.exit(87)
  })
} else {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      this.inTransaction &&
      query.call(this, 'SELECT 1 FROM harness_plugin_settings').get()
    ) {
      const original = statement.run
      statement.run = (...args) => {
        if (point === 'committed') original.apply(statement, args)
        process.exit(87)
      }
    }
    return statement
  } as typeof query
}
await wire.result('plugins/enabled/set', change)
throw new Error('未命中硬退出点')
