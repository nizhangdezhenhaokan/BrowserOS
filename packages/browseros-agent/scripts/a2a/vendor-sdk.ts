import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

// Vendor the HTTP client with only the documented host type-compatibility patches.
const source = resolve(process.argv[2] ?? '')
if (!process.argv[2])
  throw new Error('Usage: bun scripts/a2a/vendor-sdk.ts <sdk-checkout>')
const destination = resolve(import.meta.dir, '../../apps/server/src/a2a/sdk')
const sharedCodec = resolve(import.meta.dir, '../../packages/a2a-wire')
const sharedFiles = {
  'types/protojson.ts': 'src/protojson.ts',
  'types/pb/a2a.ts': 'src/pb/a2a.ts',
} as Readonly<Record<string, string>>
const upstream = JSON.parse(
  await readFile(join(source, 'package.json'), 'utf8'),
)
if (upstream.name !== '@a2a-js/sdk')
  throw new Error('Expected an @a2a-js/sdk checkout')

const files = [
  'constants.ts',
  'core.ts',
  'extensions.ts',
  'index.ts',
  'signature.ts',
  'sse_utils.ts',
  'version_utils.ts',
  'compat/v0_3/index.ts',
  'compat/v0_3/constants.ts',
  'compat/v0_3/push_notification.ts',
  // The legacy client translators share this error facade with the server.
  'compat/v0_3/server/error.ts',
]
async function collect(directory: string) {
  for (const entry of await readdir(join(source, 'src', directory), {
    withFileTypes: true,
  })) {
    if (entry.name === 'grpc') continue
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) await collect(path)
    else if (entry.name.endsWith('.ts') || entry.name === 'README.md')
      files.push(path)
  }
}
for (const directory of [
  'client',
  'types',
  'errors',
  'compat/v0_3/client',
  'compat/v0_3/translate',
  'compat/v0_3/types',
]) {
  await collect(directory)
}
const hashes: Record<string, string> = {}
const patchedFiles: Record<string, { sha256: string; reason: string }> = {}
const patches: Record<string, [string, string, string]> = {
  'client/auth-handler.ts': [
    'return authFetch;',
    'return authFetch as typeof fetch;',
    'Bun fetch includes preconnect; upstream copies its descriptors at runtime.',
  ],
  'client/multitransport-client.ts': [
    '      }\n    }\n  }\n\n  private async interceptAfter',
    '      }\n    }\n    return undefined;\n  }\n\n  private async interceptAfter',
    'Explicit undefined return for host noImplicitReturns.',
  ],
  'compat/v0_3/types/converters/to_proto.ts': [
    '      };\n    }\n  }\n\n  static message(',
    '      };\n    }\n    return undefined;\n  }\n\n  static message(',
    'Explicit undefined return for host noImplicitReturns.',
  ],
  'errors/base.ts': [
    '  static [Symbol.hasInstance]',
    '  static override [Symbol.hasInstance]',
    'Override annotation for host noImplicitOverride.',
  ],
}
for (const file of files.sort()) {
  const shared = sharedFiles[file]
  const target = shared ? join(sharedCodec, shared) : join(destination, file)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(join(source, 'src', file), target)
  hashes[file] = createHash('sha256')
    .update(await readFile(target))
    .digest('hex')
  if (shared) {
    const wrapper = shared.slice('src/'.length, -'.ts'.length)
    const wrapperPath = join(destination, file)
    await mkdir(dirname(wrapperPath), { recursive: true })
    await writeFile(
      wrapperPath,
      `export * from '@browseros/a2a-wire/${wrapper}'\n`,
    )
  }
  if (patches[file]) {
    const [before, after, reason] = patches[file]
    const content = await readFile(target, 'utf8')
    const newline = content.includes('\r\n') ? '\r\n' : '\n'
    const search = before.replaceAll('\n', newline)
    if (!content.includes(search))
      throw new Error(`Upstream changed; review patch for ${file}`)
    const patched = content.replace(search, after.replaceAll('\n', newline))
    await writeFile(target, patched)
    patchedFiles[file] = {
      sha256: createHash('sha256').update(patched).digest('hex'),
      reason,
    }
  }
}
for (const file of ['LICENSE', 'README.md']) {
  await copyFile(
    join(source, file),
    join(destination, file === 'README.md' ? 'README.upstream.md' : file),
  )
}
await copyFile(join(source, 'LICENSE'), join(sharedCodec, 'LICENSE'))
await copyFile(
  join(source, 'package.json'),
  join(destination, 'package.upstream.json'),
)
await writeFile(
  join(destination, 'UPSTREAM.json'),
  `${JSON.stringify(
    {
      name: upstream.name,
      version: upstream.version,
      repository: upstream.repository,
      license: upstream.license,
      scope:
        'HTTP client (JSON-RPC, REST, SSE), shared types/errors/signatures, opt-in v0.3 compatibility',
      files: hashes,
      patchedFiles,
      sharedCodecFiles: Object.fromEntries(
        Object.entries(sharedFiles).map(([file, target]) => [
          file,
          `packages/a2a-wire/${target}`,
        ]),
      ),
    },
    null,
    2,
  )}\n`,
)
console.log(
  `Vendored ${files.length} upstream files from ${upstream.name}@${upstream.version}`,
)
