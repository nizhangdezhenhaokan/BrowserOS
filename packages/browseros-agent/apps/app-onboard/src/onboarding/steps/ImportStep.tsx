import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Download,
  Lock,
  RefreshCw,
} from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { UseFormReturn } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import { FormField, FormItem, FormMessage } from '@/components/ui/form'
import type {
  BrowserOSImportItem,
  BrowserOSImportSource,
  BrowserOSOnboardingState,
} from '../browseros-onboarding-api'
import { DisplayHeading, Em, StepCopy } from '../components/DisplayHeading'
import { ImportedSummaryCard } from '../components/ImportedSummaryCard'
import { ImportItemChecklist } from '../components/ImportItemChecklist'
import { ImportingProgressCard } from '../components/ImportingProgressCard'
import { ImportSourceTile } from '../components/ImportSourceTile'
import { MacKeychainDialog } from '../components/MacKeychainDialog'
import { MacKeychainReminder } from '../components/MacKeychainNotice'
import { StepWrap } from '../components/StepWrap'
import {
  completedImportItemCount,
  defaultImportItemsForSource,
  importItemLabel,
  importItemListLabel,
  importProgressTotal,
  isMacOS,
  needsMacKeychainPermission,
  sanitizeImportSelection,
  selectedSourceById,
} from '../onboarding-v2.helpers'
import type { OnboardingFormValues } from '../onboarding-v2.schemas'
import type { ImportPhase } from '../onboarding-v2.types'

interface ImportStepProps {
  phase: ImportPhase
  state: BrowserOSOnboardingState
  form: UseFormReturn<OnboardingFormValues>
  onImport: () => void
  onRefresh: () => void
  onContinue: () => void
}

function importButtonLabelFor(
  hasSource: boolean,
  hasSupportedItems: boolean,
  checkedItems: readonly BrowserOSImportItem[],
  browserName: string,
): string {
  if (!hasSource) return '请选择浏览器配置文件'
  if (!hasSupportedItems) return '此配置文件没有可导入的数据'
  if (checkedItems.length === 0) return '请选择要导入的内容'

  return `从 ${browserName.replace(/^Google /, '')} 导入`
}

/** Collapsing the list must not hide the profile whose data will be copied. */
function visibleProfiles(
  sources: readonly BrowserOSImportSource[],
  selectedSource: BrowserOSImportSource | undefined,
  expanded: boolean,
) {
  if (expanded) return sources
  const visible = sources.slice(0, 4)
  if (selectedSource && !visible.includes(selectedSource))
    visible[3] = selectedSource
  return visible
}

export function ImportStep({
  phase,
  state,
  form,
  onImport,
  onRefresh,
  onContinue,
}: ImportStepProps) {
  const [permissionOpen, setPermissionOpen] = useState(false)
  const [showAllProfiles, setShowAllProfiles] = useState(false)
  const importButtonRef = useRef<HTMLButtonElement>(null)
  const profileListId = useId()
  const selectedSourceId = form.watch('selectedSourceId')
  const selectedSource = selectedSourceById(state.sources, selectedSourceId)
  const sourceResult = state.results?.[0]
  const checkedItems = selectedSource
    ? sanitizeImportSelection(selectedSource, form.watch('selectedItems'))
    : []
  const needsPermission = needsMacKeychainPermission(
    isMacOS(),
    selectedSource,
    checkedItems,
  )
  const visibleSources = visibleProfiles(
    state.sources,
    selectedSource,
    showAllProfiles,
  )
  const sourceName =
    sourceResult?.displayName ||
    selectedSource?.profileName ||
    selectedSource?.browserName ||
    '来源浏览器'
  const isDetecting = state.status === 'detecting'
  const hasNoProfiles = !isDetecting && state.sources.length === 0
  const hasSupportedItems = (selectedSource?.supportedItems.length ?? 0) > 0
  const isPickerValid =
    Boolean(selectedSource) &&
    hasSupportedItems &&
    checkedItems.length > 0 &&
    !isDetecting
  const completedItems = completedImportItemCount(state.progress)
  const totalItems = selectedSource
    ? importProgressTotal(checkedItems.length, state.progress)
    : (state.progress?.totalItems ?? 0)
  const currentItemLabel = state.progress?.currentItem
    ? importItemLabel(state.progress.currentItem)
    : undefined
  const currentSourceLabel = state.progress?.currentSourceName
  const importedItems = state.progress?.completedItems ?? []
  const importedItemSummary = state.progress
    ? importedItems.length
      ? importItemListLabel(importedItems)
      : '未报告已完成的项目'
    : '未报告项目详情'
  const importButtonLabel = importButtonLabelFor(
    Boolean(selectedSource),
    hasSupportedItems,
    checkedItems,
    selectedSource?.browserName ?? '浏览器',
  )

  function requestImport() {
    if (!isPickerValid) return
    if (needsPermission) {
      setPermissionOpen(true)
      return
    }
    onImport()
  }

  function confirmImport() {
    setPermissionOpen(false)
    // Do not defer to an effect or animation: native import needs the recent
    // Continue gesture. The bridge owns the pending lock until native replies.
    if (isPickerValid && (phase === 'picker' || phase === 'failed')) onImport()
  }

  function toggleImportItem(item: BrowserOSImportItem) {
    if (!selectedSource) return
    const currentItems = sanitizeImportSelection(
      selectedSource,
      form.getValues('selectedItems'),
    )
    const nextItems = currentItems.includes(item)
      ? currentItems.filter((currentItem) => currentItem !== item)
      : sanitizeImportSelection(selectedSource, [...currentItems, item])
    form.setValue('selectedItems', nextItems, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  return (
    <StepWrap className="max-w-[800px]">
      <DisplayHeading>
        带上你的<Em>全部数据</Em>
      </DisplayHeading>
      <StepCopy>
        从当前浏览器导入历史记录、书签和已保存的登录信息。所有数据都保留在本机。
      </StepCopy>

      {phase === 'picker' && (
        <>
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <div className="font-bold text-[12.5px] text-ink-2">
              {isDetecting ? '正在查找配置文件' : '选择配置文件'}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onRefresh}
              disabled={isDetecting}
            >
              <RefreshCw
                className={`size-3.5 ${isDetecting ? 'animate-spin' : ''}`}
              />
              刷新
            </Button>
          </div>
          <FormField
            control={form.control}
            name="selectedSourceId"
            render={({ field }) => (
              <FormItem
                id={profileListId}
                className="mb-3 flex flex-col gap-2"
                role="radiogroup"
                aria-label="浏览器配置文件"
              >
                {visibleSources.map((source) => (
                  <ImportSourceTile
                    key={source.id}
                    source={source}
                    selected={field.value === source.id}
                    onSelect={() => {
                      if (field.value === source.id) return
                      field.onChange(source.id)
                      form.setValue(
                        'selectedItems',
                        defaultImportItemsForSource(source),
                        {
                          shouldDirty: true,
                          shouldValidate: true,
                        },
                      )
                    }}
                  />
                ))}
                {hasNoProfiles && (
                  <div className="rounded-xl border border-border-2 bg-card p-4 text-[12.5px] text-ink-2">
                    未找到浏览器配置文件。
                  </div>
                )}
                {/* Only ask for a pick when there is one to make. With no
                    sources the error is self-inflicted and unactionable:
                    OnboardingV2 clears selectedSourceId with shouldValidate
                    whenever the list is empty, including while detecting. */}
                {state.sources.length > 0 && <FormMessage />}
              </FormItem>
            )}
          />
          {state.sources.length > 4 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mb-4 text-ink-2"
              aria-expanded={showAllProfiles}
              aria-controls={profileListId}
              onClick={() => setShowAllProfiles(!showAllProfiles)}
            >
              <ChevronDown
                aria-hidden
                className={`size-3.5 ${showAllProfiles ? 'rotate-180' : ''}`}
              />
              {showAllProfiles
                ? '收起配置文件'
                : `再显示 ${state.sources.length - 4} 个配置文件`}
            </Button>
          )}
          {selectedSource && hasSupportedItems && (
            <ImportItemChecklist
              items={selectedSource.supportedItems}
              checkedItems={checkedItems}
              onToggle={toggleImportItem}
            />
          )}
          {state.error && (
            <div className="mb-4 rounded-xl border border-amber/30 bg-amber-tint p-4 text-[12.5px] text-ink-2">
              {state.error.message}
            </div>
          )}
          <div className="sticky -bottom-6 z-10 border-border-2 border-t bg-bg-canvas py-4">
            {needsPermission && (
              <p className="mb-3 flex items-center gap-2 text-ink-3 text-xs">
                <Lock aria-hidden className="size-3.5" />
                macOS 可能会要求输入 Mac 登录密码。
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                size="lg"
                ref={importButtonRef}
                onClick={requestImport}
                disabled={!isPickerValid}
              >
                <Download className="size-4" />
                {importButtonLabel}
              </Button>
              <Button
                type="button"
                size="lg"
                variant="ghost"
                onClick={onContinue}
              >
                暂时跳过
              </Button>
              {selectedSource?.profileName && (
                <span className="text-ink-3 text-xs">
                  来自 {selectedSource.profileName} 配置文件
                </span>
              )}
            </div>
          </div>
        </>
      )}

      {phase === 'importing' && (
        <>
          <ImportingProgressCard
            currentItemLabel={currentItemLabel}
            progress={completedItems}
            sourceLabel={currentSourceLabel}
            total={totalItems}
          />
          {needsPermission && <MacKeychainReminder />}
        </>
      )}

      {phase === 'failed' && (
        <>
          <div className="mb-4 rounded-xl border border-amber/30 bg-amber-tint p-4">
            <div className="mb-2 flex items-center gap-2 font-bold text-[13px] text-ink">
              <AlertTriangle className="size-4 text-amber" />
              导入时出现问题
            </div>
            <div className="text-[12.5px] text-ink-2">
              {state.error?.message ??
                'GensideAI 无法完成此次导入。请重试或刷新配置文件列表。'}
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Button
              type="button"
              size="lg"
              ref={importButtonRef}
              onClick={requestImport}
              disabled={!isPickerValid}
            >
              <Download className="size-4" />
              重试
            </Button>
            <Button type="button" size="lg" variant="ghost" onClick={onRefresh}>
              <RefreshCw className="size-4" />
              刷新配置文件
            </Button>
            <Button
              type="button"
              size="lg"
              variant="ghost"
              onClick={onContinue}
            >
              暂时跳过
            </Button>
          </div>
        </>
      )}

      {phase === 'imported' && (
        <>
          <ImportedSummaryCard
            importedItemCount={completedItems}
            itemSummary={importedItemSummary}
            sourceName={sourceName}
          />
          <Button type="button" size="lg" onClick={onContinue}>
            <ArrowRight className="size-4" />
            继续
          </Button>
        </>
      )}
      <MacKeychainDialog
        open={
          permissionOpen &&
          isPickerValid &&
          (phase === 'picker' || phase === 'failed')
        }
        onOpenChange={setPermissionOpen}
        onContinue={confirmImport}
        returnFocus={importButtonRef}
      />
    </StepWrap>
  )
}
