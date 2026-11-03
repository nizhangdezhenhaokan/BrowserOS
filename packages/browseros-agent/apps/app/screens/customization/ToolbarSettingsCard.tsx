import { type FC, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { getBrowserOSAdapter } from '@/lib/browseros/adapter'
import { Capabilities, Feature } from '@/lib/browseros/capabilities'
import { BROWSEROS_PREFS } from '@/lib/browseros/prefs'
export type ToolbarSettingsState = {
  showToolbarLabels: boolean
  verticalTabsEnabled: boolean
  supportsVerticalTabs: boolean
}

const DEFAULT_NATIVE_TOOLBAR_SETTINGS_STATE: ToolbarSettingsState = {
  showToolbarLabels: false,
  verticalTabsEnabled: false,
  supportsVerticalTabs: false,
}

export async function loadToolbarSettingsState(): Promise<ToolbarSettingsState> {
  try {
    const adapter = getBrowserOSAdapter()
    const labelsPref = await adapter.getPref(
      BROWSEROS_PREFS.SHOW_TOOLBAR_LABELS,
    )
    const supportsVerticalTabs = await Capabilities.supports(
      Feature.VERTICAL_TABS_SUPPORT,
    )
    const verticalTabsEnabled = supportsVerticalTabs
      ? (await adapter.getPref(BROWSEROS_PREFS.VERTICAL_TABS_ENABLED))
          ?.value === true
      : false

    return {
      showToolbarLabels: labelsPref?.value === true,
      verticalTabsEnabled,
      supportsVerticalTabs,
    }
  } catch {
    return DEFAULT_NATIVE_TOOLBAR_SETTINGS_STATE
  }
}

export const ToolbarSettingsCard: FC = () => {
  const [showToolbarLabels, setShowToolbarLabels] = useState(false)
  const [verticalTabsEnabled, setVerticalTabsEnabled] = useState(false)
  const [supportsVerticalTabs, setSupportsVerticalTabs] = useState(false)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    const loadPrefs = async () => {
      try {
        const state = await loadToolbarSettingsState()
        setShowToolbarLabels(state.showToolbarLabels)
        setVerticalTabsEnabled(state.verticalTabsEnabled)
        setSupportsVerticalTabs(state.supportsVerticalTabs)
      } finally {
        setIsLoading(false)
      }
    }

    loadPrefs()
  }, [])

  const handleToggle = async (
    prefKey: string,
    value: boolean,
    setter: (v: boolean) => void,
  ) => {
    try {
      const adapter = getBrowserOSAdapter()
      const success = await adapter.setPref(prefKey, value)
      if (!success) {
        throw new Error('Failed to update setting')
      }
      setter(value)
      return true
    } catch {
      toast.error('更新设置失败')
      return false
    }
  }

  return (
    <div className="rounded-xl border border-border bg-card p-6 shadow-sm transition-all hover:shadow-md">
      <h3 className="mb-4 font-semibold text-lg">工具栏设置</h3>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <p id="show-toolbar-labels-label" className="font-medium text-sm">
              显示按钮文字
            </p>
            <p
              id="show-toolbar-labels-description"
              className="text-muted-foreground text-xs"
            >
              在工具栏按钮图标旁显示文字标签
            </p>
          </div>
          <Switch
            id="show-toolbar-labels"
            aria-labelledby="show-toolbar-labels-label"
            aria-describedby="show-toolbar-labels-description"
            checked={showToolbarLabels}
            onCheckedChange={(checked) =>
              handleToggle(
                BROWSEROS_PREFS.SHOW_TOOLBAR_LABELS,
                checked,
                setShowToolbarLabels,
              )
            }
            disabled={isLoading}
          />
        </div>

        {supportsVerticalTabs && (
          <div className="flex items-center justify-between border-border border-t pt-4">
            <div className="space-y-0.5">
              <p
                id="vertical-tabs-enabled-label"
                className="font-medium text-sm"
              >
                使用垂直标签页
              </p>
              <p
                id="vertical-tabs-enabled-description"
                className="text-muted-foreground text-xs"
              >
                关闭后将恢复为水平标签页栏
              </p>
            </div>
            <Switch
              id="vertical-tabs-enabled"
              aria-labelledby="vertical-tabs-enabled-label"
              aria-describedby="vertical-tabs-enabled-description"
              checked={verticalTabsEnabled}
              onCheckedChange={(checked) =>
                handleToggle(
                  BROWSEROS_PREFS.VERTICAL_TABS_ENABLED,
                  checked,
                  setVerticalTabsEnabled,
                )
              }
              disabled={isLoading}
            />
          </div>
        )}
      </div>
    </div>
  )
}
