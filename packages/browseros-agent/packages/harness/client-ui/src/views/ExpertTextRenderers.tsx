import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { useState } from 'react'
import type { SlotProps } from '../slots/slot-map'

type Props = SlotProps<'sidebar.expert-result'>

/** 报告按收到的文本排版。字数与行数只统计当前可见的有界片段。 */
export function ExpertReportText({ result }: Props) {
  const [spacious, setSpacious] = useState(false)
  const { text } = result
  return (
    <article
      className="expert-report-text"
      aria-label="报告原文"
      data-spacious={spacious}
    >
      <div className="expert-turn-heading">
        <small>
          报告原文 · {Array.from(text).length} 字符 ·{' '}
          {text.split(/\r\n?|\n/u).length} 行
        </small>
        <Button
          size="sm"
          aria-pressed={spacious}
          onClick={() => setSpacious((v) => !v)}
        >
          宽行距
        </Button>
      </div>
      <MessageText text={text} />
    </article>
  )
}

/** 答复按整段引文展示，保留原换行。文本中的网址、标签和指令没有点击或执行语义。 */
export function ExpertAnswerText({ result }: Props) {
  return (
    <figure className="expert-answer-text">
      <figcaption>专家答复</figcaption>
      <blockquote>
        <MessageText text={result.text} />
      </blockquote>
    </figure>
  )
}
