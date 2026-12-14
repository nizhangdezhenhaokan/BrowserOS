import { expect, test } from 'bun:test'
import {
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindWindowsWorkspaceRoot } from '../src/backends/windows-read'

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)

async function withWorkspace(
  run: (root: string, outside: string) => Promise<void>,
) {
  const parent = await mkdtemp(join(tmpdir(), 'harness native read '))
  const root = join(parent, '中文 workspace')
  const outside = join(parent, 'outside')
  try {
    await Promise.all([mkdir(root), mkdir(outside)])
    await run(root, outside)
  } finally {
    // 只清理本测试创建的临时父目录。
    await rm(parent, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 50,
    })
  }
}

windows('从根句柄打开真实 NTFS 文本并保留 BOM、换行和原字节数', async () => {
  await withWorkspace(async (root) => {
    const nested = join(root, 'nested')
    const text = `\ufeff第一行\r\nsecond\n${'A'.repeat(70_000)}`
    await mkdir(nested)
    await writeFile(join(nested, '目标.txt'), text)
    await writeFile(join(nested, 'empty.txt'), '')
    await writeFile(join(nested, 'binary.txt'), Buffer.from([65, 0]))
    await writeFile(join(nested, 'invalid.txt'), Buffer.from([0xff]))
    const read = bindWindowsWorkspaceRoot(root)
    const bytes = Buffer.byteLength(text)
    const writer = await open(join(nested, '目标.txt'), 'r+')
    try {
      await expect(
        read('nested/目标.txt', bytes, () => {}),
      ).rejects.toMatchObject({ code: 'unavailable' })
    } finally {
      await writer.close()
    }
    expect(await read('nested/目标.txt', bytes, () => {})).toEqual({
      text,
      bytes,
    })
    expect(await read('nested/empty.txt', 0, () => {})).toEqual({
      text: '',
      bytes: 0,
    })
    await expect(
      read('nested/目标.txt', bytes - 1, () => {}),
    ).rejects.toMatchObject({ code: 'too-large' })
    for (const file of ['binary.txt', 'invalid.txt'])
      await expect(read(`nested/${file}`, 2, () => {})).rejects.toMatchObject({
        code: 'not-text',
      })
  })
})

windows('根和任一相对组件的 junction 都被拒绝', async () => {
  await withWorkspace(async (root, outside) => {
    const inner = join(root, 'actual')
    await mkdir(inner)
    await writeFile(join(inner, 'file.txt'), 'inside')
    await writeFile(join(outside, 'file.txt'), 'outside')
    await symlink(inner, join(root, 'inner-link'), 'junction')
    await symlink(outside, join(root, 'outer-link'), 'junction')
    await symlink(root, join(outside, 'root-link'), 'junction')
    expect(() => bindWindowsWorkspaceRoot(join(outside, 'root-link'))).toThrow(
      'outside-workspace',
    )
    const read = bindWindowsWorkspaceRoot(root)
    for (const item of [
      'inner-link/file.txt',
      'outer-link/file.txt',
      'actual/file.txt:ads',
      'NUL.txt',
      join(outside, 'file.txt'),
    ])
      await expect(read(item, 100, () => {})).rejects.toMatchObject({
        code: 'outside-workspace',
      })
    await expect(read('actual', 100, () => {})).rejects.toMatchObject({
      code: 'not-file',
    })
  })
})

windows('同名新工作区不能使用原目录授予', async () => {
  await withWorkspace(async (root, outside) => {
    await writeFile(join(root, 'file.txt'), 'original')
    const read = bindWindowsWorkspaceRoot(root)
    await rename(root, join(outside, 'previous'))
    await mkdir(root)
    await writeFile(join(root, 'file.txt'), 'replacement')
    await expect(read('file.txt', 100, () => {})).rejects.toMatchObject({
      code: 'outside-workspace',
    })
  })
})

windows('原文件读出正文后，替换目录项会丢弃读到的内容', async () => {
  await withWorkspace(async (root) => {
    const file = join(root, 'file.txt')
    await writeFile(file, 'original')
    let replaced = false
    const read = bindWindowsWorkspaceRoot(root)
    const result = read(
      'file.txt',
      100,
      () => {},
      async () => {
        if (replaced) return
        replaced = true
        await rename(file, join(root, 'old.txt'))
        await writeFile(file, 'replaced')
      },
    )
    await expect(result).rejects.toMatchObject({ code: 'changed' })
  })
})
