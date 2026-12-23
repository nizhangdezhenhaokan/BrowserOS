import type { RecorderPanelEvent } from '@browseros/shared/schemas/recorded-replay'

const operationLabels: Record<
  NonNullable<RecorderPanelEvent['operation']>['action'],
  string
> = {
  navigate: '访问页面',
  go_back: '回退',
  go_forward: '前进',
  reload: '刷新页面',
  click: '点击',
  double_click: '双击',
  right_click: '右击',
  hover: '鼠标悬停',
  scroll: '滚动',
  drag_and_drop: '拖拽元素',
  select_text: '选中文本',
  fill: '填充',
  clear: '清空输入框',
  press_key: '按键',
  select_option: '选择下拉选项',
  check: '勾选复选框',
  uncheck: '取消勾选复选框',
  copy: '复制',
  cut: '剪切',
  paste: '粘贴',
  create_tab: '创建标签页',
  close_tab: '关闭标签页',
  switch_tab: '切换标签页',
  accept_dialog: '确认弹窗',
  dismiss_dialog: '关闭弹窗',
  upload_file: '上传文件',
  download_file: '下载文件',
  mark: '添加采集标记',
}

export function recordingEventsForDisplay(events: RecorderPanelEvent[]) {
  const visible = events.filter(
    ({ operation }) => operation?.action !== 'hover',
  )
  const [initial, start] = visible
  if (initial?.operation?.initial && start?.type === 'session.start') {
    visible[0] = start
    visible[1] = initial
  }
  return visible
}

export function operationDescription(
  operation: NonNullable<RecorderPanelEvent['operation']>,
) {
  if (operation.initial) return `初始页面加载: ${operation.url} -> Page.goto`
  const { action, details, selector, destination, key, tab, url } = operation
  const input = details?.input
  const value =
    input?.kind === 'protected'
      ? '••••••'
      : details?.optionLabel &&
          input?.kind === 'text' &&
          input.value !== details.optionLabel
        ? `「${details.optionLabel}」（${input.value}）`
        : input?.kind === 'text' && action !== 'clear'
          ? `「${details?.optionLabel ?? input.value}」`
          : undefined
  const label = details?.label
    ? `${operationLabels[action]}「${details.label}」`
    : operationLabels[action]
  const parameters = [
    value && `= ${value}`,
    key,
    details?.scroll && `(x=${details.scroll.x}, y=${details.scroll.y})`,
    details?.selection &&
      `范围 ${details.selection.start}–${details.selection.end}`,
    details?.dialog && `(${details.dialog})`,
    tab !== undefined && /_tab$/.test(action) && `#${tab}`,
  ]
  const target = [
    selector,
    destination &&
      `→ ${details?.destinationLabel ? `「${details.destinationLabel}」 ` : ''}${destination}`,
    details?.files?.join('、'),
    /^(navigate|reload|go_back|go_forward|create_tab|switch_tab)$/.test(
      action,
    ) && url,
  ]
    .filter(Boolean)
    .join(' ')
  return [label, ...parameters, target && `-> ${target}`]
    .filter(Boolean)
    .join(' ')
}

export function formatElapsed(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}
