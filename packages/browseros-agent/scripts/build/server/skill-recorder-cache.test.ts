import { describe, expect, it } from 'bun:test'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recorderCacheKey, stageCachedRecorder } from './skill-recorder-cache'

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'recorder-cache-test-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('recorder cache inputs', () => {
  it('invalidates for edits, additions, deletions, lockfile, recipe and target/tool changes', async () => {
    await fixture(async (root) => {
      await mkdir(join(root, 'src'))
      await writeFile(join(root, 'src/main.ts'), 'original')
      await writeFile(join(root, 'package-lock.json'), 'lock')
      await writeFile(join(root, 'recipe.ts'), 'recipe')
      const options = {
        source: root,
        entries: ['src', 'package-lock.json'],
        tools: {
          target: 'windows-x64',
          node: 'v24.19.0',
          npm: '11.17.0',
          host: 'win32-x64',
        },
        recipe: [join(root, 'recipe.ts')],
      }
      const original = await recorderCacheKey(options)
      await writeFile(join(root, 'unrelated.txt'), 'ignored')
      expect(await recorderCacheKey(options)).toBe(original)
      // Same length as the old content: file size alone is not a cache key.
      await writeFile(join(root, 'src/main.ts'), 'modified')
      expect(await recorderCacheKey(options)).not.toBe(original)
      await writeFile(join(root, 'src/main.ts'), 'original')
      await writeFile(join(root, 'src/new.ts'), 'new')
      expect(await recorderCacheKey(options)).not.toBe(original)
      await rm(join(root, 'src/new.ts'))
      expect(await recorderCacheKey(options)).toBe(original)
      await rm(join(root, 'src/main.ts'))
      expect(await recorderCacheKey(options)).not.toBe(original)
      await writeFile(join(root, 'src/main.ts'), 'original')
      for (const file of ['package-lock.json', 'recipe.ts']) {
        const before = await readFile(join(root, file))
        await writeFile(join(root, file), 'changed')
        expect(await recorderCacheKey(options)).not.toBe(original)
        await writeFile(join(root, file), before)
      }
      for (const name of Object.keys(options.tools)) {
        expect(
          await recorderCacheKey({
            ...options,
            tools: { ...options.tools, [name]: 'changed' },
          }),
        ).not.toBe(original)
      }
    })
  })
})

describe('recorder runtime cache', () => {
  it('reuses complete runtimes, removes stale destination files, and rebuilds damaged caches', async () => {
    await fixture(async (root) => {
      const key = 'a'.repeat(64)
      const cacheRoot = join(root, 'cache')
      const destination = join(root, 'destination')
      let builds = 0
      const options = {
        key,
        cacheRoot,
        destination,
        build: async (output: string) => {
          builds++
          await mkdir(output, { recursive: true })
          await writeFile(join(output, 'runtime.exe'), 'valid')
        },
        verify: async (output: string) => {
          expect(await readFile(join(output, 'runtime.exe'), 'utf8')).toBe(
            'valid',
          )
        },
      }
      expect(await stageCachedRecorder(options)).toBe('built')
      await writeFile(join(destination, 'stale.js'), 'stale')
      expect(await stageCachedRecorder(options)).toBe('hit')
      expect(builds).toBe(1)
      expect(await readdir(destination)).toEqual(['runtime.exe'])
      // Tampering, missing files, unexpected files and broken manifests rebuild.
      const entry = join(cacheRoot, key)
      await writeFile(join(entry, 'runtime/runtime.exe'), 'other')
      expect(await stageCachedRecorder(options)).toBe('built')
      await rm(join(entry, 'runtime/runtime.exe'))
      expect(await stageCachedRecorder(options)).toBe('built')
      await writeFile(join(entry, 'runtime/unexpected.js'), 'extra')
      expect(await stageCachedRecorder(options)).toBe('built')
      await writeFile(join(entry, 'manifest.json'), '{broken')
      expect(await stageCachedRecorder(options)).toBe('built')
      expect(builds).toBe(5)
    })
  })

  it('does not publish failed or unverified builds and recovers on retry', async () => {
    await fixture(async (root) => {
      const options = {
        key: 'b'.repeat(64),
        cacheRoot: join(root, 'cache'),
        destination: join(root, 'destination'),
        build: async (output: string) => {
          await mkdir(output)
          await writeFile(join(output, 'runtime.exe'), 'valid')
        },
        verify: async () => {},
      }
      await expect(
        stageCachedRecorder({
          ...options,
          build: async () => {
            throw new Error('build failed')
          },
        }),
      ).rejects.toThrow('build failed')
      expect(await readdir(options.cacheRoot)).toEqual([])
      await expect(
        stageCachedRecorder({
          ...options,
          verify: async () => {
            throw new Error('invalid Electron')
          },
        }),
      ).rejects.toThrow('invalid Electron')
      expect(await readdir(options.cacheRoot)).toEqual([])
      expect(await stageCachedRecorder(options)).toBe('built')
      expect(await stageCachedRecorder(options)).toBe('hit')
    })
  })

  it('publishes safely when two builds of the same key finish together', async () => {
    await fixture(async (root) => {
      let started = 0
      let release!: () => void
      const ready = new Promise<void>((resolve) => {
        release = resolve
      })
      const options = {
        key: 'c'.repeat(64),
        cacheRoot: join(root, 'cache'),
        build: async (output: string) => {
          await mkdir(output)
          await writeFile(join(output, 'runtime.exe'), 'valid')
          if (++started === 2) release()
          await ready
        },
        verify: async (output: string) => {
          expect(await readFile(join(output, 'runtime.exe'), 'utf8')).toBe(
            'valid',
          )
        },
      }
      await Promise.all(
        [1, 2].map((i) =>
          stageCachedRecorder({
            ...options,
            destination: join(root, `dest-${i}`),
          }),
        ),
      )
      expect(await readdir(options.cacheRoot)).toEqual([options.key])
      expect(
        await stageCachedRecorder({
          ...options,
          destination: join(root, 'dest-3'),
        }),
      ).toBe('hit')
    })
  })

  it('rebuilds when Electron verification rejects an otherwise intact cache', async () => {
    await fixture(async (root) => {
      let builds = 0
      const options = {
        key: 'd'.repeat(64),
        cacheRoot: join(root, 'cache'),
        destination: join(root, 'destination'),
        build: async (output: string) => {
          builds++
          await mkdir(output)
          await writeFile(join(output, 'runtime.exe'), 'valid')
        },
        verify: async () => {},
      }
      await stageCachedRecorder(options)
      let rejected = false
      expect(
        await stageCachedRecorder({
          ...options,
          verify: async (output) => {
            if (output === join(options.cacheRoot, options.key, 'runtime')) {
              rejected = true
              throw new Error('Electron review failed')
            }
          },
        }),
      ).toBe('built')
      expect(rejected).toBe(true)
      expect(builds).toBe(2)
    })
  })
})
