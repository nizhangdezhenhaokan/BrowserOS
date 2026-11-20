import { Video } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { SkillsSection } from '@/screens/mcp-settings/SkillsSection'

export function SkillCenterPage() {
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="font-semibold text-2xl tracking-tight">技能中心</h1>
          <p className="text-muted-foreground text-sm">
            查看和管理已保存的技能，让操作经验在对话与定时任务中重复使用。
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/skill-recorder">
            <Video className="size-4" />
            录制新技能
          </Link>
        </Button>
      </header>
      <SkillsSection defaultOpen showCenterLink={false} />
    </div>
  )
}
