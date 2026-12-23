import {
  defaultSvgIcons,
  type IconKey,
  type Translation,
} from '@mdxeditor/editor'
import {
  Bold,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  Minus,
  Pencil,
  Redo2,
  Underline,
  Undo2,
  Unlink2,
  X,
} from 'lucide-react'

const translations: Record<string, string> = {
  'contentArea.editableMarkdown': '编辑 Markdown 内容',
  'toolbar.undo': '撤销（{{shortcut}}）',
  'toolbar.redo': '重做（{{shortcut}}）',
  'toolbar.bold': '加粗',
  'toolbar.removeBold': '取消加粗',
  'toolbar.italic': '设为斜体',
  'toolbar.removeItalic': '取消斜体',
  'toolbar.underline': '添加下划线',
  'toolbar.removeUnderline': '取消下划线',
  'toolbar.toggleGroup': '列表格式',
  'toolbar.bulletedList': '无序列表',
  'toolbar.numberedList': '有序列表',
  'toolbar.checkList': '待办清单',
  'toolbar.blockTypes.paragraph': '正文',
  'toolbar.blockTypes.quote': '引用',
  'toolbar.blockTypes.heading': '标题 {{level}}',
  'toolbar.blockTypeSelect.selectBlockTypeTooltip': '选择段落样式',
  'toolbar.blockTypeSelect.placeholder': '段落样式',
  'toolbar.link': '插入链接',
  'toolbar.thematicBreak': '插入分隔线',
  'createLink.url': '链接地址',
  'createLink.urlPlaceholder': '选择或粘贴链接地址',
  'createLink.text': '链接文字',
  'createLink.textTooltip': '显示为链接的文字',
  'createLink.title': '链接标题',
  'createLink.titleTooltip': '鼠标悬停时显示的标题',
  'createLink.saveTooltip': '保存链接',
  'createLink.cancelTooltip': '取消修改',
  'dialogControls.save': '保存',
  'dialogControls.cancel': '取消',
  'linkPreview.open': '在新窗口打开 {{url}}',
  'linkPreview.edit': '编辑链接地址',
  'linkPreview.copyToClipboard': '复制链接',
  'linkPreview.copied': '已复制',
  'linkPreview.remove': '移除链接',
}

export const translateMarkdownEditor: Translation = (key, fallback, values) => {
  let label = translations[key] ?? fallback
  for (const [name, value] of Object.entries(values ?? {}))
    label = label.replaceAll(`{{${name}}}`, String(value))
  return label
}

const icons: Partial<Record<IconKey, LucideIcon>> = {
  undo: Undo2,
  redo: Redo2,
  format_bold: Bold,
  format_italic: Italic,
  format_underlined: Underline,
  format_list_bulleted: List,
  format_list_numbered: ListOrdered,
  format_list_checked: ListChecks,
  link: Link2,
  horizontal_rule: Minus,
  arrow_drop_down: ChevronDown,
  open_in_new: ExternalLink,
  link_off: Unlink2,
  edit: Pencil,
  content_copy: Copy,
  close: X,
  check: Check,
}

export function markdownEditorIcon(name: IconKey) {
  const Icon = icons[name]
  return Icon ? <Icon aria-hidden="true" size={16} /> : defaultSvgIcons[name]
}
