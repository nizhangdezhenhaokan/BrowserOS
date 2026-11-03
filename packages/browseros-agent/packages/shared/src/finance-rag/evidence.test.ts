import { describe, expect, it } from 'bun:test'
import {
  extractExpertEvidence,
  groupExpertEvidence,
  readExpertEvidence,
} from './evidence'

const first = {
  file_name: '显示文件.xlsx',
  source_file: '原始文件.xlsx',
  chapter: '第一章',
  clause: '第一条：条例原文。',
}
const second = { ...first, chapter: '第二章', clause: '第二条：其他条例。' }
const third = {
  file_name: '第二份文件.pdf',
  source_file: '第二份原文.pdf',
  chapter: '',
  clause: '',
}
const task = {
  id: 'task',
  status: { state: 'TASK_STATE_COMPLETED' },
  artifacts: [
    { name: 'answer', parts: [{ text: '专家正文' }] },
    {
      name: 'retrieved_slices',
      parts: [
        {
          data: {
            slices: [
              {
                ...first,
                download_url: 'https://example.com/file',
                download_url_suffix: '?fileKey=a',
                file_key: 'private-key',
              },
            ],
          },
        },
        { text: JSON.stringify({ slices: [second, first] }) },
      ],
    },
    {
      name: 'retrieved_slices',
      parts: [{ data: { slices: [third, null, 123] } }],
    },
    {
      name: 'other',
      parts: [{ data: { slices: [{ file_name: '不能显示.pdf' }] } }],
    },
  ],
}

describe('display-only expert evidence', () => {
  it('creates a separate file entry for every file in one slices array, retaining later slices of the first file', () => {
    const files = [1, 2, 3].map((index) => ({
      file_name: `显示文件${index}.xlsx`,
      source_file: `引用原文${index}.xlsx`,
      chapter: `文件${index}的章节`,
      clause: `文件${index}的条例内容`,
    }))
    const extra = { ...files[0], chapter: '补充章节', clause: '补充条例内容' }
    const output = {
      task: {
        ...task,
        artifacts: [
          { name: 'answer', parts: [{ text: '专家正文' }] },
          {
            name: 'retrieved_slices',
            parts: [{ data: { slices: [...files, extra] } }],
          },
        ],
      },
    }
    const extracted = extractExpertEvidence(output)
    expect(extracted).toEqual([...files, extra])
    const grouped = groupExpertEvidence(extracted)
    expect(grouped.map((file) => file.file_name)).toEqual(
      files.map((file) => file.file_name),
    )
    expect(grouped[0].slices).toEqual([files[0], extra])
    expect(grouped[1].slices).toEqual([files[1]])
    expect(grouped[2].slices).toEqual([files[2]])
  })

  it('collects all artifacts, parts and slices, drops duplicates and includes only the four display fields', () => {
    const original = structuredClone(task)
    for (const key of ['task', 'result'])
      expect(extractExpertEvidence({ [key]: task })).toEqual([
        first,
        second,
        third,
      ])
    expect(task).toEqual(original)
    expect(JSON.stringify(extractExpertEvidence({ task }))).not.toContain(
      'download_url',
    )
    expect(JSON.stringify(extractExpertEvidence({ task }))).not.toContain(
      'private-key',
    )
  })

  it('groups slices by file while retaining every chapter and clause', () => {
    const files = groupExpertEvidence([first, first, second, third])
    expect(files).toHaveLength(2)
    expect(files[0].file_name).toBe('显示文件.xlsx')
    expect(files[0].source_file).toBe('原始文件.xlsx')
    expect(files[0].slices).toEqual([first, second])
    expect(files[1].slices).toEqual([third])
  })

  it('does not show completed-looking evidence for pending, failed or answerless tasks', () => {
    for (const state of [
      'TASK_STATE_WORKING',
      'TASK_STATE_FAILED',
      'TASK_STATE_CANCELED',
      'TASK_STATE_INPUT_REQUIRED',
    ])
      expect(
        extractExpertEvidence({ task: { ...task, status: { state } } }),
      ).toEqual([])
    expect(
      extractExpertEvidence({ task, wait: { status: 'pending' } }),
    ).toEqual([])
    expect(
      extractExpertEvidence({
        task: { ...task, artifacts: task.artifacts.slice(1) },
      }),
    ).toEqual([])
  })

  it('validates saved metadata without creating download links or markup', () => {
    expect(
      readExpertEvidence({
        browseros: {
          expertEvidence: [
            { ...first, download_url: 'https://example.com/file' },
            first,
            null,
            { file_name: 123 },
          ],
        },
      }),
    ).toEqual([first])
    expect(readExpertEvidence(null)).toEqual([])
    expect(
      readExpertEvidence({ browseros: { expertEvidence: 'invalid' } }),
    ).toEqual([])
  })
})
