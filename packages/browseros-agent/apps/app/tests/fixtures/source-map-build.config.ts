import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { defineConfig } from 'wxt'
import appConfig from '../../wxt.config'

const uploaded = new Map<string, string>()
let completedUploads = 0

// 在真实 WXT 构建中记录 Vite 上传阶段看到的内容，全程只读本地文件。
export default defineConfig({
  outDir: 'dist',
  imports: false,
  manifest: { name: 'Source map fixture', version: '1.0.0' },
  vite: () => ({
    build: { sourcemap: 'hidden' },
    plugins: [
      {
        name: 'local-upload-recorder',
        async writeBundle(options, bundle) {
          assert(options.dir)
          for (const name of Object.keys(bundle)) {
            if (!name.endsWith('.map')) continue
            const map = await readFile(join(options.dir, name), 'utf8')
            assert(JSON.parse(map).sourcesContent.length > 0)
            uploaded.set(join(options.dir, name), map)
          }
          completedUploads++
        },
        async closeBundle() {
          for (const [path, map] of uploaded)
            assert.equal(await readFile(path, 'utf8'), map)
        },
      },
    ],
  }),
  hooks: {
    async 'build:done'(wxt, output) {
      assert.equal(output.steps.length, 2)
      assert.equal(completedUploads, output.steps.length)
      assert.equal(uploaded.size, 2)
      assert(appConfig.hooks && 'build:done' in appConfig.hooks)
      const buildDone = appConfig.hooks['build:done']
      assert(typeof buildDone === 'function')
      await buildDone(wxt, output)
      const { outBaseDir, outDir } = wxt.config
      for (const [path, map] of uploaded) {
        const archive = join(
          outBaseDir,
          'sourcemaps',
          'chrome-mv3',
          relative(outDir, path),
        )
        assert.equal(await readFile(archive, 'utf8'), map)
      }
      for (const file of [
        ...output.publicAssets,
        ...output.steps.flatMap((step) => step.chunks),
      ]) {
        assert(!file.fileName.endsWith('.map'))
        await readFile(join(outDir, file.fileName))
      }
    },
  },
})
