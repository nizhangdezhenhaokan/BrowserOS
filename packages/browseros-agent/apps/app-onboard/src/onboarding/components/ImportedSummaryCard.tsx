import { Check, CreditCard, Lock } from 'lucide-react'

interface ImportedSummaryCardProps {
  importedItemCount: number
  itemSummary: string
  sourceName: string
}

/** Shows the completed Chromium import summary. */
export function ImportedSummaryCard({
  importedItemCount,
  itemSummary,
  sourceName,
}: ImportedSummaryCardProps) {
  return (
    <div className="mb-[18px] animate-fade-up rounded-xl border border-border-2 bg-card p-[18px]">
      <div className="mb-3 flex items-center gap-2.5">
        <span className="flex size-7 items-center justify-center rounded-lg bg-green-tint text-green">
          <Check className="size-4" />
        </span>
        <span className="font-bold text-[14px]">
          已从 {sourceName} 导入 {importedItemCount} 项数据。
        </span>
      </div>
      <SummaryRow
        icon={<Check className="size-3.5 text-green" />}
        text={itemSummary}
      />
      <SummaryRow
        icon={<Lock className="size-3.5 text-ink-3" />}
        text="数据保留在本机，不会展示给智能体。"
      />
      <SummaryRow
        icon={<CreditCard className="size-3.5 text-ink-3" />}
        text="支付卡信息未导入。"
      />
    </div>
  )
}

interface SummaryRowProps {
  icon: React.ReactNode
  text: string
}

function SummaryRow({ icon, text }: SummaryRowProps) {
  return (
    <div className="flex items-center gap-2.5 py-1 text-[12.5px] text-ink-2">
      {icon}
      {text}
    </div>
  )
}
