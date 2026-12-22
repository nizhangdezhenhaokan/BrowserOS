import type {
  SlotProps,
  SlotRegistrar,
} from '@browseros/harness-client-ui/slots'
import { MoreHorizontal } from 'lucide-react'

function MorePlugins({ openToolsAndSkills }: SlotProps<'sidebar.header'>) {
  return (
    <button
      type="button"
      className="finance-sidebar-icon-button"
      title="更多插件"
      aria-label="更多插件"
      onClick={openToolsAndSkills}
    >
      <MoreHorizontal className="h-5 w-5" />
    </button>
  )
}

export function registerMorePlugins(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  slots.inject(
    {
      name: 'sidebar.header',
      id: 'browseros.more-plugins',
      component: MorePlugins,
    },
    onConflict,
  )
}
