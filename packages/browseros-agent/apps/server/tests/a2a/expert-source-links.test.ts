import { describe, expect, it } from 'bun:test'
import { FINANCE_RAG_OBS_PREFIX } from '@browseros/shared/finance-rag/source-links'
import { withExpertSourceLinks } from '../../src/a2a/experts/source-links'
import { Task } from '../../src/a2a/sdk/types'

const slices = [
  {
    row_id: '2103048839692328962_excel_13',
    file_id: '2103048839692328962',
    file_name: '差旅费.xlsx',
    source_file: '差旅费.xlsx',
    chapter: '第七章 报销管理',
    clause: '第X条 票据遗失需提供证明。',
    score: 0.9231,
    rerank_score: 0.9502,
    file_key: 'test/dwpadmin/xxx/差旅费.xlsx',
    download_url_suffix: '?fileKey=test/dwpadmin/xxx/差旅费.xlsx',
  },
  {
    file_name: '另一份制度.pdf',
    download_url_suffix: '?fileKey=docs/a%20%26%20b.pdf',
  },
  { file_name: '无链接.xlsx', file_key: 'docs/missing.xlsx' },
]

describe('A2A retrieved_slices source URLs', () => {
  it('enriches every data slice, preserving all source fields and the original task', () => {
    const task = Task.fromJSON({
      id: 'task-1',
      artifacts: [
        { name: 'answer', parts: [{ text: '依据来源：差旅费.xlsx' }] },
        { name: 'retrieved_slices', parts: [{ data: { slices } }] },
      ],
    })
    const original = Task.toJSON(task)
    const linked = withExpertSourceLinks(task)
    expect(Task.toJSON(task)).toEqual(original)
    expect(Task.toJSON(linked)).toMatchObject({
      artifacts: [
        { name: 'answer', parts: [{ text: '依据来源：差旅费.xlsx' }] },
        {
          name: 'retrieved_slices',
          parts: [
            {
              data: {
                slices: [
                  {
                    ...slices[0],
                    download_url: `${FINANCE_RAG_OBS_PREFIX}?fileKey=test/dwpadmin/xxx/%E5%B7%AE%E6%97%85%E8%B4%B9.xlsx`,
                  },
                  {
                    ...slices[1],
                    download_url: `${FINANCE_RAG_OBS_PREFIX}?fileKey=docs/a%20%26%20b.pdf`,
                  },
                  slices[2],
                ],
              },
            },
          ],
        },
      ],
    })
    expect(withExpertSourceLinks(linked)).toEqual(linked)
  })

  it('supports JSON text artifacts and an artifact identified by its ID', () => {
    const linked = withExpertSourceLinks(
      Task.fromJSON({
        artifacts: [
          {
            artifactId: 'retrieved_slices',
            parts: [{ text: JSON.stringify({ slices }) }],
          },
        ],
      }),
    )
    const content = linked.artifacts[0].parts[0].content
    if (content?.$case !== 'text') throw new Error('Expected a text artifact')
    const data = JSON.parse(content.value)
    expect(data.slices[0].download_url).toContain(FINANCE_RAG_OBS_PREFIX)
    expect(data.slices[1].download_url).not.toContain('%2520')
    expect(data.slices[2]).not.toHaveProperty('download_url')
  })

  it('drops unsupported URLs without inferring links from names, IDs or file keys', () => {
    const linked = withExpertSourceLinks(
      Task.fromJSON({
        artifacts: [
          {
            name: 'retrieved_slices',
            parts: [
              {
                data: {
                  slices: [
                    {
                      ...slices[0],
                      download_url_suffix: '//other.test',
                      download_url: 'https://other.test',
                    },
                    { ...slices[2], download_url: 'https://other.test' },
                    {
                      download_url_suffix:
                        '?fileKey=a&redirect=https://other.test',
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
    )
    const content = linked.artifacts[0].parts[0].content
    if (content?.$case !== 'data') throw new Error('Expected a data artifact')
    for (const slice of content.value.slices)
      expect(slice).not.toHaveProperty('download_url')
  })

  it('leaves unrelated artifacts and malformed optional data untouched', () => {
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
  })
})
