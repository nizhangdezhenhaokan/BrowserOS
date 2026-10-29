import type { UIMessage } from 'ai'
import { ExternalLink, FileText } from 'lucide-react'
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { getFinanceRagSources } from './finance-rag-sources'

export function FinanceRagSources({ parts }: { parts: UIMessage['parts'] }) {
  const sources = getFinanceRagSources(parts)
  if (!sources.length) return null
  return (
    <section
      aria-label="检索来源"
      className="mt-3 min-w-0 space-y-2 border-border/60 border-t pt-3 text-sm"
    >
      <p className="font-medium text-muted-foreground text-xs">
        检索来源 · {sources.length}
      </p>
      <ol className="space-y-2">
        {sources.map((source) => (
          <li key={source.id} className="flex min-w-0 items-start gap-2">
            <FileText
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <HoverCard>
                  <HoverCardTrigger asChild>
                    <button
                      type="button"
                      className="min-w-0 break-all text-left"
                      title={source.filename}
                    >
                      {source.filename}
                    </button>
                  </HoverCardTrigger>
                  <HoverCardContent
                    align="start"
                    className="max-h-64 max-w-[calc(100vw-32px)] overflow-y-auto break-words"
                  >
                    <p className="break-all font-medium">{source.filename}</p>
                    {source.location && (
                      <p className="mt-2 text-muted-foreground text-xs">
                        {source.location}
                      </p>
                    )}
                    <p className="mt-2 text-muted-foreground text-xs">
                      点击查看源文件；浏览器无法预览的格式将下载打开。
                    </p>
                  </HoverCardContent>
                </HoverCard>
                {source.downloadUrl ? (
                  <a
                    href={source.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    aria-label={`查看源文件：${source.filename}`}
                    className="inline-flex shrink-0 items-center gap-1 text-teal-700 underline underline-offset-2 hover:text-teal-600 dark:text-teal-400"
                  >
                    查看源文件
                    <ExternalLink aria-hidden className="size-3" />
                  </a>
                ) : (
                  <span className="text-muted-foreground text-xs">
                    未提供下载链接
                  </span>
                )}
              </div>
              {source.location && (
                <p className="mt-0.5 line-clamp-2 break-words text-muted-foreground text-xs">
                  {source.location}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
