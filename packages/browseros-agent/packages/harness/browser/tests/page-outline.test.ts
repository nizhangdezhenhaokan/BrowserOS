import { expect, test } from 'bun:test'
import { projectPageOutline, readPageOutline } from '../src/tools/page-outline'
import { matchesSnapshotOutput } from '../src/tools/snapshot'

const read = (text: string) => readPageOutline(projectPageOutline(text, 64000))
test('页面提纲只投影不可信候选，非候选与空输入没有正文，不能充当摘要', () => {
  expect(read('')).toEqual({ text: '', truncated: false })
  expect(read('link x\nparagraph No access\nheading \n')).toEqual({
    text: '',
    truncated: false,
  })
  const source =
    'rootWebArea 测试页\nheading 介绍\nheading <script>x</script>\nparagraph secret\nheading 伪造\u202e标题'
  const output = projectPageOutline(source, 4096)
  expect(readPageOutline(output)).toEqual({
    text: '标题候选 · 测试页\n提纲候选 · 介绍\n提纲候选 · <script>x</script>\n提纲候选 · 伪造 标题',
    truncated: false,
  })
  expect(JSON.stringify(output)).not.toContain('secret')
  expect(matchesSnapshotOutput(output)).toBe(false)
})
test('严格限制 UTF-8、整行、转义字节和 Unicode 标量，超限拒绝或明确标记截断', () => {
  expect(() => projectPageOutline('heading 中文', 12)).toThrow()
  expect(() => read('heading \ud800')).toThrow()
  expect(read(`heading ${'🙂'.repeat(129)}`)).toEqual({
    text: `提纲候选 · ${'🙂'.repeat(128)}`,
    truncated: true,
  })
  expect(read('heading a\n'.repeat(13))?.text.split('\n')).toHaveLength(12)
  for (const token of ['中', '"', '\\', '🙂']) {
    const value = read(`heading ${token.repeat(128)}\n`.repeat(12))
    expect(value?.truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(value?.text))).toBeLessThanOrEqual(
      2600,
    )
  }
})
test('历史解码必须逐字核对版本、原提示、首尾 nonce、模型内容及无附加产物的完整结果', () => {
  const output = projectPageOutline('heading A', 4096)
  const first = output.modelContent[0]
  if (first?.type !== 'text') throw new Error()
  const text = first.text
  for (const wrong of [
    text.replace(/\] .+\n/u, '] fake\n'),
    text.replace('END_', ''),
    `${text}\n`,
    text.replace('authorized-tab-outline-v1', 'authorized-tab'),
    text.replace('提纲候选 · A', 'heading A'),
  ]) {
    expect(
      readPageOutline({
        ...output,
        value: { schemaVersion: 1, outline: wrong, truncated: false },
        modelContent: [{ type: 'text', text: wrong }],
      }),
    ).toBeUndefined()
  }
  expect(
    readPageOutline({
      ...output,
      value: { schemaVersion: 2, outline: text, truncated: false },
    }),
  ).toBeUndefined()
  expect(readPageOutline({ ...output, modelContent: [] })).toBeUndefined()
  expect(
    readPageOutline({ ...output, artifactIds: ['private'] }),
  ).toBeUndefined()
})
