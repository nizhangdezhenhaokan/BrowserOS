import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../..')
const source = join(root, 'apps/server/src/a2a')
const outdir = resolve(process.argv[2] ?? join(root, 'dist/a2a-client'))
await mkdir(outdir, { recursive: true })
const reports: Record<string, unknown> = {}

for (const [name, entry] of [
  ['client', 'client-entry.ts'],
  ['service', 'index.ts'],
]) {
  const result = await Bun.build({
    entrypoints: [join(source, entry)],
    target: 'bun',
    format: 'esm',
    packages: 'bundle',
    external: [],
    splitting: false,
    sourcemap: 'none',
    minify: false,
    env: 'disable',
    metafile: true,
  })
  if (!result.success || !result.metafile)
    throw new Error(`A2A ${name} build failed: ${result.logs.join('\n')}`)
  const graph = result.metafile
  const inputs = Object.keys(graph.inputs).map((path) =>
    path.replaceAll('\\', '/'),
  )
  const sdkModules = inputs
    .filter((path) => path.includes('src/a2a/sdk/'))
    .map((path) => path.split('src/a2a/sdk/')[1])
  if (!sdkModules.length)
    throw new Error('Build dependency graph is missing SDK sources')
  if (
    name === 'client' &&
    !inputs.some((path) => path.includes('/node_modules/jose/'))
  )
    throw new Error('jose was not included in the bundle')
  const forbidden = inputs.filter(
    (path) =>
      /\/sdk\/(server|grpc|cli|samples)\//.test(path) ||
      /\/sdk\/.*\/grpc\//.test(path),
  )
  if (forbidden.length)
    throw new Error(
      `Unexpected SDK modules in HTTP client: ${forbidden.join(', ')}`,
    )
  const artifact = result.outputs.find(
    (output) => output.kind === 'entry-point',
  )
  if (!artifact) throw new Error(`No ${name} entry artifact`)
  const bytes = new Uint8Array(await artifact.arrayBuffer())
  // Bun's input metafile also records elided TS type imports as external.
  // Inspect emitted JavaScript to distinguish actual runtime dependencies.
  const runtimeImports = new Bun.Transpiler({ loader: 'js' }).scanImports(
    new TextDecoder().decode(bytes),
  )
  for (const dependency of runtimeImports) {
    if (
      !dependency.path.startsWith('node:') &&
      !builtinModules.includes(dependency.path) &&
      dependency.path !== 'bun'
    ) {
      throw new Error(`Unbundled runtime dependency: ${dependency.path}`)
    }
  }
  const filename = `${name}.mjs`
  await writeFile(join(outdir, filename), bytes)
  await writeFile(
    join(outdir, `${name}.dependencies.json`),
    `${JSON.stringify(graph, null, 2)}\n`,
  )
  reports[filename] = {
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    modules: inputs.length,
    sdkModules,
    externalImports: [...new Set(runtimeImports.map((item) => item.path))],
    exports: Object.values(graph.outputs).flatMap((output) => output.exports),
  }
}

async function packageRoot(name: string) {
  let directory = dirname(Bun.resolveSync(name, join(root, 'apps/server')))
  while (directory !== dirname(directory)) {
    const file = Bun.file(join(directory, 'package.json'))
    if (await file.exists()) {
      const pkg = await file.json()
      if (pkg.name === name) return { directory, pkg }
    }
    directory = dirname(directory)
  }
  throw new Error(`Cannot locate package metadata for ${name}`)
}
const dependencies: Record<string, string> = {}
for (const name of ['jose', 'zod']) {
  const { directory, pkg } = await packageRoot(name)
  dependencies[name] = pkg.version
  const license = ['LICENSE.md', 'LICENSE', 'LICENSE.txt'].find(
    (filename) => Bun.file(join(directory, filename)).size > 0,
  )
  if (!license) throw new Error(`Missing license for ${name}`)
  await copyFile(join(directory, license), join(outdir, `LICENSE.${name}`))
}
await copyFile(join(source, 'sdk/LICENSE'), join(outdir, 'LICENSE.sdk'))
await copyFile(join(root, '../../LICENSE'), join(outdir, 'LICENSE.app'))
const upstream = JSON.parse(
  await readFile(join(source, 'sdk/UPSTREAM.json'), 'utf8'),
)
await writeFile(
  join(outdir, 'manifest.json'),
  `${JSON.stringify(
    {
      format: 'ESM',
      runtime: 'Bun >= 1.4',
      sdkVersion: upstream.version,
      runtimeInstallRequired: false,
      bundledDependencies: dependencies,
      artifacts: reports,
    },
    null,
    2,
  )}\n`,
)
console.log(
  `Built self-contained A2A client and service in ${relative(root, outdir)} (jose and zod bundled)`,
)
