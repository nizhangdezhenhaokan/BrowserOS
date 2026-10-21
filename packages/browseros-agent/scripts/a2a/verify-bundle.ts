import { copyFile, mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const source = resolve(
  process.argv[2] ?? join(import.meta.dir, '../../dist/a2a-client'),
)
const isolated = await mkdtemp(join(tmpdir(), 'a2a-bundle-'))
const ownedFiles: string[] = []
try {
  let ancestor = isolated
  while (ancestor !== dirname(ancestor)) {
    if (await Bun.file(join(ancestor, 'node_modules/package.json')).exists())
      throw new Error('Isolation directory has ancestor node_modules')
    const entries = await readdir(ancestor, { withFileTypes: true })
    if (entries.some((entry) => entry.name === 'node_modules'))
      throw new Error('Isolation directory has ancestor node_modules')
    ancestor = dirname(ancestor)
  }
  for (const file of ['client.mjs', 'service.mjs']) {
    const target = join(isolated, file)
    await copyFile(join(source, file), target)
    ownedFiles.push(target)
  }
  const smoke = join(isolated, 'smoke.mjs')
  await copyFile(join(import.meta.dir, 'bundle-smoke.mjs'), smoke)
  ownedFiles.push(smoke)
  const child = Bun.spawn([process.execPath, '--no-install', smoke], {
    cwd: isolated,
    env: { ...process.env, NODE_PATH: '' },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const status = await child.exited
  if (status !== 0)
    throw new Error(`Isolated A2A bundle verification failed (${status})`)
} finally {
  // Delete only the files created above, never recursively delete a temp path.
  for (const file of ownedFiles) await unlink(file)
  await rmdir(isolated)
}
