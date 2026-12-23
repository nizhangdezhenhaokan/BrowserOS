import {
  Check,
  ChevronDown,
  Copy,
  ListChecks,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { MarkdownEditor } from '@/components/ui/MarkdownEditor'
import { usePersonalization } from '@/lib/personalization/personalizationStorage'
import { templates } from './templates'

const sections = [
  {
    key: 'aboutYou',
    title: '关于我',
    description: '介绍您的角色、工作背景或兴趣',
    icon: UserRound,
  },
  {
    key: 'expectations',
    title: '浏览器使用偏好',
    description: '说明您看重的功能和使用习惯',
    icon: SlidersHorizontal,
  },
  {
    key: 'commonActions',
    title: '常用操作',
    description: '记录您经常使用的网站和工作流程',
    icon: ListChecks,
  },
] as const

type TemplateKey = keyof typeof templates

export const Personalize = () => {
  const [expandedSection, setExpandedSection] = useState<TemplateKey | null>(
    sections[0].key,
  )
  const [copiedSection, setCopiedSection] = useState<TemplateKey | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { personalization, setPersonalization } = usePersonalization()

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    }
  }, [])

  const copyTemplate = async (key: TemplateKey) => {
    try {
      await navigator.clipboard.writeText(templates[key].template)
      setCopiedSection(key)
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedSection(null), 2000)
    } catch {
      toast.error('复制失败，请选择模板文字手动复制。')
    }
  }

  return (
    <div className="relative mx-auto w-full max-w-[800px] space-y-5">
      <header className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-sm sm:gap-4 sm:p-5">
        <img
          src="/gensideai-favicon.ico"
          alt="智慧小财神"
          className="size-12 shrink-0 object-contain"
        />
        <div className="min-w-0">
          <h1 className="font-semibold text-foreground text-xl">助手个性化</h1>
          <p className="mt-1 text-muted-foreground text-sm">
            设置智慧小财神在对话中参考的个人偏好。
          </p>
        </div>
      </header>

      <section
        aria-labelledby="personalization-title"
        className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5"
      >
        <h2
          id="personalization-title"
          className="font-semibold text-foreground"
        >
          个人信息与偏好
        </h2>
        <MarkdownEditor
          value={personalization}
          onChange={setPersonalization}
          placeholder="例如：请用中文回答，优先列出结论和下一步。"
          className="h-72 [&_.mdxeditor-toolbar]:flex-wrap max-sm:[&_.mdxeditor-toolbar_[role=combobox]]:w-28!"
        />
        <p className="text-muted-foreground text-xs leading-relaxed">
          内容自动保存在本机，并在对话时提供给助手。支持 Markdown 格式。
        </p>
      </section>

      <section
        aria-labelledby="personalization-templates"
        className="space-y-3"
      >
        <h2
          id="personalization-templates"
          className="font-semibold text-foreground"
        >
          参考模板
        </h2>
        <div className="space-y-2.5">
          {sections.map(({ key, title, description, icon: Icon }) => (
            <Collapsible
              key={key}
              open={expandedSection === key}
              onOpenChange={(open) => setExpandedSection(open ? key : null)}
              className="rounded-xl border border-border bg-card shadow-sm data-[state=open]:border-blue-200 dark:data-[state=open]:border-blue-800"
            >
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="group h-auto w-full justify-start gap-3 whitespace-normal rounded-xl p-3.5 text-left hover:bg-slate-50 focus-visible:border-blue-500 focus-visible:ring-blue-500/40 dark:hover:bg-slate-800"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-blue-100 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300">
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-foreground">
                      {title}
                    </span>
                    <span className="mt-0.5 block text-muted-foreground text-xs">
                      {description}
                    </span>
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
                  />
                </Button>
              </CollapsibleTrigger>

              <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
                <div className="grid gap-3 border-border border-t p-3.5 sm:grid-cols-2 sm:p-4">
                  <div className="min-w-0 space-y-2">
                    <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                      <h3 className="font-medium text-foreground text-sm">
                        模板
                      </h3>
                      <Button
                        type="button"
                        size="sm"
                        className="h-[30px] rounded-lg border border-[#2563eb] bg-[#2563eb] font-semibold text-white text-xs shadow-[0_2px_5px_rgba(37,99,235,.2)] hover:bg-[#1d4ed8] focus-visible:border-blue-500 focus-visible:ring-blue-500/40"
                        onClick={() => void copyTemplate(key)}
                      >
                        {copiedSection === key ? (
                          <Check aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Copy aria-hidden="true" className="size-3.5" />
                        )}
                        <span aria-live="polite">
                          {copiedSection === key ? '已复制' : '复制模板'}
                        </span>
                      </Button>
                    </div>
                    <pre className="whitespace-pre-wrap rounded-lg border border-border bg-background p-3 font-sans text-foreground text-xs leading-6 [overflow-wrap:anywhere]">
                      {templates[key].template}
                    </pre>
                  </div>

                  <div className="min-w-0 space-y-2">
                    <h3 className="flex min-h-8 items-center font-medium text-foreground text-sm">
                      填写示例
                    </h3>
                    <pre className="whitespace-pre-wrap rounded-lg border border-border bg-muted/50 p-3 font-sans text-foreground text-xs leading-6 [overflow-wrap:anywhere]">
                      {templates[key].example}
                    </pre>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          ))}
        </div>
      </section>
    </div>
  )
}
