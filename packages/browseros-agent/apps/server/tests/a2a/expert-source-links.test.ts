import { describe, expect, it } from 'bun:test'
import {
  getExpertSourceReferences,
  withExpertSourceLinks,
} from '../../src/a2a/experts/source-links'
import { Task } from '../../src/a2a/sdk/types'

const directUrl =
  'https://files.example.test/download?fileKey=docs/%E5%88%B6%E5%BA%A6%20a.pdf&signature=a%2Fb%3D'
const slices = [
  {
    row_id: '1002_semantic_17',
    file_id: 1002,
    file_name: '总体架构与技术要求.pdf',
    source_file: '总体架构与技术要求.pdf',
    chapter: '',
    clause: '',
    download_url_suffix: '',
    score: 56.4494,
    rerank_score: 0.9998,
  },
  {
    row_id: '2114904749804961793_pdf_13',
    file_id: '2114904749804961793',
    file_name: '人工智能平台架构及技术要求第1.pdf',
    source_file: '人工智能平台架构及技术要求第1.pdf',
    chapter: '第一章',
    clause: '第十三条',
    score: 0.8795,
    rerank_score: 0.999,
    file_key: 'docs/original.pdf',
    download_url_suffix: '?fileKey=wrong/file.pdf',
    download_url: directUrl,
  },
  {
    row_id: 'row-3',
    source_file: '另一份制度.pdf',
    download_url: 'http://files.example.test/another.pdf',
  },
]

describe('A2A retrieved_slices source URLs', () => {
  it('preserves every slice and supplied URL, including a first source with no URL', () => {
    const task = Task.fromJSON({
      id: 'task-1',
      artifacts: [
        { name: 'answer', parts: [{ text: '专家答案' }] },
        { name: 'retrieved_slices', parts: [{ data: { slices } }] },
      ],
    })
    const original = Task.toJSON(task)
    const linked = withExpertSourceLinks(task)
    expect(Task.toJSON(task)).toEqual(original)
    expect(Task.toJSON(linked)).toEqual(original)
    expect(withExpertSourceLinks(linked)).toEqual(linked)
    const references = getExpertSourceReferences(Task.toJSON(linked))
    expect(references).toHaveLength(3)
    expect(references[0]).toMatchObject({
      row_id: slices[0].row_id,
      file_name: slices[0].file_name,
    })
    expect(references[0]).not.toHaveProperty('download_url')
    expect(references[1]).toMatchObject({
      row_id: slices[1].row_id,
      download_url: directUrl,
      chapter: '第一章',
      clause: '第十三条',
    })
    expect(references[2]).toMatchObject({
      row_id: 'row-3',
      source_file: '另一份制度.pdf',
      download_url: slices[2].download_url,
    })
  })

  it('collects all parts and artifacts, supports JSON text and keeps separate slices of one file', () => {
    const last = {
      ...slices[1],
      row_id: 'same-file-other-slice',
      clause: '第十四条',
    }
    const task = withExpertSourceLinks(
      Task.fromJSON({
        artifacts: [
          {
            name: 'unrelated',
            parts: [{ data: { slices: [{ file_name: '忽略.pdf' }] } }],
          },
          {
            name: 'retrieved_slices',
            parts: [
              { data: { slices: [slices[0]] } },
              { data: { slices: [slices[1]] } },
            ],
          },
          {
            artifactId: 'retrieved_slices',
            parts: [{ text: JSON.stringify({ slices: [slices[2], last] }) }],
          },
        ],
      }),
    )
    expect(
      getExpertSourceReferences(Task.toJSON(task)).map(
        (source) => source.row_id,
      ),
    ).toEqual([
      slices[0].row_id,
      slices[1].row_id,
      slices[2].row_id,
      last.row_id,
    ])
    const part = task.artifacts[2].parts[0].content
    if (part?.$case !== 'text') throw new Error('Expected a text artifact')
    expect(JSON.parse(part.value).slices[1].download_url).toBe(directUrl)
  })

  it('does not fall back to suffixes and excludes unsafe URLs without dropping sources', () => {
    const source = {
      file_name: '制度.pdf',
      download_url: 'javascript:alert(1)',
      download_url_suffix: '?fileKey=docs/a.pdf',
    }
    const task = withExpertSourceLinks(
      Task.fromJSON({
        artifacts: [
          { name: 'retrieved_slices', parts: [{ data: { slices: [source] } }] },
        ],
      }),
    )
    const content = task.artifacts[0].parts[0].content
    if (content?.$case !== 'data') throw new Error('Expected data')
    expect(content.value.slices).toEqual([
      {
        file_name: source.file_name,
        download_url_suffix: source.download_url_suffix,
      },
    ])
    expect(getExpertSourceReferences(Task.toJSON(task))).toEqual([
      { file_name: source.file_name },
    ])
  })

  it('leaves unrelated or malformed data unchanged and returns no invented references', () => {
    const task = Task.fromJSON({
      artifacts: [
        { name: 'unrelated', parts: [{ data: { slices } }] },
        {
          name: 'retrieved_slices',
          parts: [
            { text: '普通原文' },
            { data: null },
            { data: { slices: 'invalid' } },
            { data: { slices: [null, 42, 'source'] } },
          ],
        },
      ],
    })
    expect(withExpertSourceLinks(task)).toEqual(task)
    expect(getExpertSourceReferences(Task.toJSON(task))).toEqual([])
    expect(
      getExpertSourceReferences({
        messageId: 'reply',
        parts: [{ text: '答案' }],
      }),
    ).toEqual([])
  })
})
