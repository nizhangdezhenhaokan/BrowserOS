import '@/styles/harness-inspection.css'
import { TaskCenter } from '@browseros/harness-client-ui/background'
import { SlotErrorBoundary } from '@browseros/harness-client-ui/slots'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { createHarnessTaskCenter } from '@/lib/browseros/harness-workflow'

/** 独立路由不装配旧调度 hooks，即使旧服务离线也能连接本 Profile 的 Host。 */
export function NativeTasksPage() {
  const watch = useMemo(createHarnessTaskCenter, [])
  return (
    <div className="space-y-5" data-native-tasks="">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-2xl">原生任务</h1>
        <Link to="/scheduled" className="text-primary text-sm hover:underline">
          定时任务与运行结果
        </Link>
      </header>
      <SlotErrorBoundary fallback={<p>原生后台任务暂时无法显示。</p>}>
        <TaskCenter watch={watch} />
      </SlotErrorBoundary>
    </div>
  )
}
