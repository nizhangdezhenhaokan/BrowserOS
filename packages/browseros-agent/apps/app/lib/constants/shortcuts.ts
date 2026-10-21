export const PAGE_SHORTCUTS = [
  {
    action: 'new-conversation',
    key: 'N',
    description: '新建对话',
    alt: true,
    primary: false,
    shift: false,
    modifier: { windows: 'Alt', mac: '⌥', linux: 'Alt' },
  },
  {
    action: 'search-history',
    key: 'H',
    description: '打开历史对话并聚焦搜索框',
    alt: true,
    primary: false,
    shift: false,
    modifier: { windows: 'Alt', mac: '⌥', linux: 'Alt' },
  },
  {
    action: 'toggle-sidebar',
    key: 'S',
    description: '显示或隐藏左侧导航栏',
    alt: false,
    primary: true,
    shift: true,
    modifier: { windows: 'Ctrl+Shift', mac: '⌘+Shift', linux: 'Ctrl+Shift' },
  },
] as const

/** @public */
export const SHORTCUTS_LIST = [
  {
    key: 'A',
    description: '打开或收起智能体侧边栏',
    modifier: {
      windows: 'Alt',
      mac: '⌥',
      linux: 'Alt',
    },
  },
  ...PAGE_SHORTCUTS,
]
