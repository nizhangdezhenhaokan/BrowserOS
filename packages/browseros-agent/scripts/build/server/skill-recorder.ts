import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type BuildTarget, runCommand } from '@browseros/build-server-tools'
import { recorderCacheKey, stageCachedRecorder } from './skill-recorder-cache'

// Keep the recorder outside the Bun workspace: its native dependencies, Vite
// version and reviewed Electron distribution are pinned by its npm lockfile.
const RECORDER_DIRECTORY = 'packages/skill-recorder'
const SHARED_DIRECTORY = 'packages/shared'
const RECORDER_SOURCE_ENTRIES = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'common',
  'electron',
  'src',
  'tests',
  'evals',
  'scripts',
  'third_party',
  'LICENSE',
]

export function runtimePackagePaths(lock: {
  packages: Record<string, { dev?: boolean; link?: boolean }>
}): string[] {
  return Object.entries(lock.packages)
    .filter(
      ([name, entry]) =>
        name.startsWith('node_modules/') &&
        !entry.link &&
        (!entry.dev || name === 'node_modules/electron'),
    )
    .map(([name]) => name)
    .sort((a, b) => a.length - b.length)
    .filter(
      (name, index, paths) =>
        !paths.slice(0, index).some((parent) => name.startsWith(`${parent}/`)),
    )
}

export async function copyRecorderRuntime(
  buildRoot: string,
  destination: string,
): Promise<void> {
  const lock = JSON.parse(
    await readFile(join(buildRoot, 'package-lock.json'), 'utf8'),
  )
  await mkdir(destination, { recursive: true })
  for (const entry of [
    'package.json',
    'dist',
    'dist-electron',
    'scripts/run-reviewed-electron.mjs',
    'third_party/compliance-policy.json',
    'LICENSE',
    ...runtimePackagePaths(lock),
  ]) {
    const source = join(buildRoot, entry)
    // Optional dependencies for other platforms are listed in the lockfile.
    if (
      entry.startsWith('node_modules/') &&
      !existsSync(source) &&
      lock.packages[entry]?.optional
    )
      continue
    const output = join(destination, entry)
    await mkdir(dirname(output), { recursive: true })
    await cp(source, output, { recursive: true, dereference: true })
  }
}

export async function stageSkillRecorder(context: {
  sourceRoot: string
  resourcesDir: string
  target: BuildTarget
}): Promise<void> {
  // The Windows integration also ships in the existing Linux cross build.
  // Build tools run on the host; runtime dependencies are installed separately
  // for the target and use the binary payloads pinned by package-lock.json.
  if (context.target.os !== 'windows') return
  const node = Bun.which('node')
  const npm = Bun.which('npm')
  if (!node || !npm) {
    throw new Error(
      'Building the skill recorder requires Node.js >=24.19 <25 and npm >=11.17 on PATH.',
    )
  }
  const nodeVersion = execFileSync(node, ['--version'], {
    encoding: 'utf8',
  }).trim()
  if (
    !/^v24\.(\d+)\./.test(nodeVersion) ||
    Number(nodeVersion.split('.')[1]) < 19
  ) {
    throw new Error(
      `The skill recorder requires Node.js >=24.19 <25; found ${nodeVersion}.`,
    )
  }
  // Invoke npm's JS entrypoint directly; spawn('npm.cmd') does not work without
  // a shell on Windows, and a shell is unnecessary for fixed build arguments.
  const resolvedNpm = realpathSync(npm)
  const npmCli = resolvedNpm.endsWith('npm-cli.js')
    ? resolvedNpm
    : join(dirname(npm), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!existsSync(npmCli)) throw new Error(`npm CLI not found: ${npmCli}`)
  const npmVersion = execFileSync(node, [npmCli, '--version'], {
    encoding: 'utf8',
  }).trim()
  const source = resolve(context.sourceRoot)
  const sourceEntries = [
    ...RECORDER_SOURCE_ENTRIES.map((entry) => `${RECORDER_DIRECTORY}/${entry}`),
    `${SHARED_DIRECTORY}/src/schemas/recorded-replay.ts`,
  ]
  const key = await recorderCacheKey({
    source,
    entries: sourceEntries,
    tools: {
      node: nodeVersion,
      npm: npmVersion,
      host: `${process.platform}-${process.arch}`,
      target: `${context.target.os}-${context.target.arch}`,
    },
    recipe: [
      fileURLToPath(import.meta.url),
      fileURLToPath(new URL('./skill-recorder-cache.ts', import.meta.url)),
    ],
  })
  await stageCachedRecorder({
    cacheRoot: join(context.sourceRoot, '.cache/skill-recorder'),
    key,
    destination: join(context.resourcesDir, 'skill-recorder'),
    verify: async (destination) => {
      const helper = await import(
        pathToFileURL(join(destination, 'scripts/run-reviewed-electron.mjs'))
          .href
      )
      await helper.verifyReviewedRuntime(destination)
    },
    build: async (destination) => {
      const tempRoot = await mkdtemp(
        join(tmpdir(), 'browseros-skill-recorder-'),
      )
      if (!tempRoot.startsWith(join(tmpdir(), 'browseros-skill-recorder-'))) {
        throw new Error(
          `Unexpected skill recorder build directory: ${tempRoot}`,
        )
      }
      const buildRoot = join(tempRoot, RECORDER_DIRECTORY)
      const runtimeRoot = join(tempRoot, 'runtime')
      const env = {
        ...process.env,
        PATH: [dirname(node), dirname(npm), process.env.PATH].join(delimiter),
        NODE_ENV: 'production',
      }
      const runNode = (args: string[]) => runCommand(node, args, env, buildRoot)
      try {
        for (const entry of sourceEntries) {
          const output = join(tempRoot, entry)
          await mkdir(dirname(output), { recursive: true })
          await cp(join(source, entry), output, {
            recursive: true,
          })
        }
        await runNode([
          'scripts/check-lockfile-portability.mjs',
          '--npm-version',
          npmVersion,
        ])
        await runNode([
          npmCli,
          'ci',
          '--include=dev',
          '--ignore-scripts=false',
          '--dangerously-allow-all-scripts=false',
          '--strict-allow-scripts',
          '--no-audit',
          '--no-fund',
        ])
        // The shared schema resolves Zod from the recorder's pinned npm install.
        const sharedZod = join(tempRoot, SHARED_DIRECTORY, 'node_modules/zod')
        await mkdir(dirname(sharedZod), { recursive: true })
        await cp(join(buildRoot, 'node_modules/zod'), sharedZod, {
          recursive: true,
        })
        await runNode([npmCli, 'run', 'build'])
        await mkdir(runtimeRoot)
        for (const entry of [
          'package.json',
          'package-lock.json',
          'dist',
          'dist-electron',
          'scripts',
          'third_party',
          'LICENSE',
        ]) {
          await cp(join(buildRoot, entry), join(runtimeRoot, entry), {
            recursive: true,
          })
        }
        // Production packages use prebuilt Node-API binaries. Never run target
        // lifecycle scripts on the host (or accidentally compile Linux addons for
        // the Windows archive).
        await runCommand(
          node,
          [
            npmCli,
            'ci',
            '--omit=dev',
            '--ignore-scripts=true',
            '--os=win32',
            `--cpu=${context.target.arch}`,
            '--no-audit',
            '--no-fund',
          ],
          env,
          runtimeRoot,
        )
        await cp(
          join(buildRoot, 'node_modules/electron'),
          join(runtimeRoot, 'node_modules/electron'),
          { recursive: true },
        )
        await runCommand(
          node,
          [
            join(buildRoot, 'scripts/install-reviewed-electron.mjs'),
            '--platform',
            'win32',
            '--arch',
            context.target.arch,
          ],
          env,
          runtimeRoot,
        )
        // node-pty's postinstall normally places ConPTY beside its prebuilt addon.
        // Reproduce that file copy for Windows without executing a target script.
        const conptyRoot = join(
          runtimeRoot,
          'node_modules/node-pty/third_party/conpty',
        )
        const versions = await readdir(conptyRoot)
        if (versions.length !== 1)
          throw new Error('Expected one pinned ConPTY version.')
        await cp(
          join(conptyRoot, versions[0], `win10-${context.target.arch}`),
          join(runtimeRoot, 'node_modules/node-pty/build/Release/conpty'),
          { recursive: true },
        )
        await copyRecorderRuntime(runtimeRoot, destination)
      } finally {
        await rm(tempRoot, { recursive: true, force: true })
      }
    },
  })
}
