import { describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { S3Client } from '@aws-sdk/client-s3'
import {
  stageCompiledArtifact,
  stageTargetArtifact,
} from '@browseros/build-server-tools'
import {
  fakeR2Config,
  testProduct,
  testTarget,
} from '../../../packages/build-server-tools/tests/helpers'
import { copyRecorderRuntime } from './skill-recorder'

describe('Windows recorder resource packaging', () => {
  it('copies the npm runtime closure and Electron without source or build tools', async () => {
    const root = await mkdtemp(join(tmpdir(), 'recorder-packaging-'))
    try {
      const source = join(root, 'build')
      const output = join(root, 'resources', 'skill-recorder')
      const files = [
        'package.json',
        'dist/index.html',
        'dist-electron/main.js',
        'dist-electron/assets/tessdata/eng.traineddata',
        'scripts/run-reviewed-electron.mjs',
        'third_party/compliance-policy.json',
        'LICENSE',
        'node_modules/archiver/index.js',
        'node_modules/archiver/node_modules/nested/index.js',
        'node_modules/electron/dist/electron.exe',
        'node_modules/electron/.skill-recorder-reviewed.json',
        'node_modules/vite/index.js',
        'src/private.ts',
      ]
      for (const file of files) {
        await mkdir(dirname(join(source, file)), { recursive: true })
        await writeFile(join(source, file), file)
      }
      await writeFile(
        join(source, 'package-lock.json'),
        JSON.stringify({
          packages: {
            '': {},
            'node_modules/archiver': {},
            'node_modules/archiver/node_modules/nested': {},
            'node_modules/electron': { dev: true },
            'node_modules/vite': { dev: true },
            'node_modules/platform-optional': { optional: true },
          },
        }),
      )
      await copyRecorderRuntime(source, output)
      for (const file of files.filter(
        (file) =>
          !file.startsWith('src/') && !file.startsWith('node_modules/vite/'),
      )) {
        expect(await readFile(join(output, file), 'utf8')).toBe(file)
      }
      expect(existsSync(join(output, 'node_modules/vite'))).toBe(false)
      expect(existsSync(join(output, 'src'))).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  for (const mode of ['local', 'full'] as const) {
    it(`includes generated resources in ${mode} artifact metadata`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'recorder-staging-'))
      try {
        const binary = join(root, 'server.exe')
        await writeFile(binary, 'server')
        const product = testProduct({
          distRoot: join(root, 'dist'),
          stageResources: async ({ resourcesDir }) => {
            const recorder = join(resourcesDir, 'skill-recorder')
            await mkdir(recorder, { recursive: true })
            await writeFile(join(recorder, 'package.json'), '{}')
          },
        })
        const target = testTarget('windows-x64')
        const staged =
          mode === 'local'
            ? await stageCompiledArtifact(product, binary, target, '1.0.0')
            : await stageTargetArtifact(
                product,
                binary,
                target,
                [],
                root,
                {} as S3Client,
                fakeR2Config,
                '1.0.0',
              )
        const metadata = JSON.parse(await readFile(staged.metadataPath, 'utf8'))
        expect(metadata.files).toContainEqual({
          path: 'resources/skill-recorder/package.json',
          size: 2,
          sha256: new Bun.CryptoHasher('sha256').update('{}').digest('hex'),
        })
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})
