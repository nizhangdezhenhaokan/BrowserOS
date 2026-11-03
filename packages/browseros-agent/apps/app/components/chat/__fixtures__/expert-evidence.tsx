import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message'
import { ExpertEvidenceCitations } from '../ExpertEvidenceCitations'

const fileName =
  '附件二：差旅费管理办法相关问题答疑清单（汇总）-总部下发版..xlsx'
const slices = [
  {
    file_name: fileName,
    source_file: '差旅费管理办法相关问题答疑清单（汇总）-总部下发版.xlsx',
    chapter: '第一章 总则',
    clause:
      '第二条 本办法所称差旅费包括国（境）内城市间交通费、住宿费、伙食补助费和市内交通费。\n因公出国（境）的差旅费按照相关规定执行。',
  },
  {
    file_name: fileName,
    source_file: '差旅费管理办法相关问题答疑清单（汇总）-总部下发版.xlsx',
    chapter: '第七章 报销管理',
    clause:
      '第十三条 票据遗失需提供证明。\n<script>window.__evidenceInjected = true</script>',
  },
  {
    file_name: '安全生产费用财务管理规定.pdf',
    source_file: '国家电网公司安全生产费用财务管理规定.pdf',
    chapter: '第二十一条 防护与应急资金专项列支',
    clause:
      '生产经营单位应当按照国家和公司有关规定建立安全生产费用管理制度，明确安全生产费用的提取标准、使用范围、管理职责和审批程序。',
  },
]

function Fixture() {
  const [completed, setCompleted] = useState(false)
  const [visible, setVisible] = useState(true)
  return (
    <div className="min-h-dvh bg-[linear-gradient(135deg,#7fe2f0,#a8cafa)] p-4 font-sans text-[#1e293b]">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex gap-3">
          <button
            id="finish-reply"
            type="button"
            onClick={() => setCompleted(true)}
          >
            完成模型回复
          </button>
          <button
            id="switch-conversation"
            type="button"
            onClick={() => setVisible((value) => !value)}
          >
            切换对话
          </button>
        </div>
        {visible && (
          <div className="rounded-2xl border border-[#7fe2d7] bg-white/95 p-4 text-sm leading-7">
            <MessageContent>
              <MessageResponse>
                {
                  '“出差”是指工作人员临时到常驻地以外地区执行公务。\n\n判断本地区内市与县之间是否属于出差，关键在于是否超出“常驻地”范围，以及是否属于日常工作事项。'
                }
              </MessageResponse>
              {completed && <ExpertEvidenceCitations slices={slices} />}
            </MessageContent>
          </div>
        )}
      </div>
    </div>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(<Fixture />)
