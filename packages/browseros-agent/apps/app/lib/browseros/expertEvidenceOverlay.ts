import type { ExpertEvidenceFile } from '@browseros/shared/finance-rag/evidence'
import { draggableEvidenceDialog } from './draggableEvidenceDialog'
import {
  type ExpertEvidenceIconName,
  expertEvidenceIcons,
} from './expertEvidenceIcons'

/** Page-owned top-layer dialog, isolated from the business page's styles. */
export function createExpertEvidenceOverlay() {
  let host: HTMLDivElement | undefined
  let dialog: HTMLDialogElement | undefined
  let currentRequest: string | undefined
  let removeInteractions: (() => void) | undefined

  function close(requestId?: string) {
    if (requestId && requestId !== currentRequest) return
    removeInteractions?.()
    removeInteractions = undefined
    dialog?.close()
    host?.remove()
    host = undefined
    dialog = undefined
    currentRequest = undefined
  }

  function open(requestId: string, file: ExpertEvidenceFile) {
    close()
    currentRequest = requestId
    host = document.createElement('div')
    host.id = 'browseros-expert-evidence-host'
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      dialog {
        position: fixed; inset: 72px 16px auto auto; margin: 0;
        --evidence-width: min(clamp(320px,25vw,480px), calc(100vw - 24px));
        width: var(--evidence-width); max-width: none;
        height: min(calc(var(--evidence-width) * 1.25), calc(100dvh - 24px));
        max-height: calc(100dvh - 24px); padding: 0;
        border: 2px solid rgba(255,255,255,.95); border-radius: 12px;
        background: linear-gradient(135deg,#8ee8f5,#b8d8ff);
        color: #1e293b; box-shadow: 0 12px 40px #0f172a30;
        font: 14px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
        overflow: hidden;
      }
      dialog[open] { display: flex; flex-direction: column; }
      dialog::backdrop { background: rgba(15,23,42,.08); }
      header { position: relative; flex: 0 0 auto; padding: 12px 52px 12px 16px;
        background: #ffffffa6; cursor: grab; touch-action: none; user-select: none; }
      header[data-dragging] { cursor: grabbing; }
      header:focus-visible { outline: 2px solid #009d8f; outline-offset: -3px; }
      h2 { margin: 0; font-size: 18px; font-weight: 700; line-height: 1.5; }
      button {
        position: absolute; top: 10px; right: 12px; width: 30px; height: 30px;
        display: grid; place-items: center; padding: 0;
        border: 1px solid #ffffffcc; border-radius: 6px;
        background: #ffffff99; color: #1e293b; cursor: pointer;
        font: 24px/1 sans-serif;
      }
      button:hover { background: white; }
      button:focus-visible { outline: 2px solid #009d8f; outline-offset: 2px; }
      main { flex: 1; min-height: 0; padding: 14px; display: grid; gap: 10px; overflow: auto;
        align-content: start; overscroll-behavior: contain; }
      main:focus-visible { outline: 2px solid #009d8f; outline-offset: -3px; }
      section { min-width: 0; padding: 10px 12px; border: 1px solid #7fe2d7a6;
        border-radius: 9px; background: #fffffff0; }
      h3 { display: flex; align-items: center; gap: 7px;
        margin: 0 0 6px; color: #00877b; font-size: 12px; font-weight: 600; }
      svg { width: 15px; height: 15px; flex-shrink: 0; }
      p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere;
        font-size: 13px; font-weight: 600; }
      .clause { padding: 8px 12px; border: 1px dashed #7fe2d780; border-radius: 6px;
        background: #f0faf799; color: #334155; font-weight: 400; line-height: 1.7; }
      @media (max-width: 480px) {
        dialog { inset: 16px 12px auto auto; }
        main { padding: 12px; }
      }
    `
    dialog = document.createElement('dialog')
    dialog.setAttribute('aria-labelledby', 'evidence-title')
    const header = document.createElement('header')
    header.tabIndex = 0
    header.setAttribute('aria-label', '拖动标题栏或使用方向键移动窗口')
    const title = document.createElement('h2')
    title.id = 'evidence-title'
    title.textContent = '引用依据原文'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '×'
    button.setAttribute('aria-label', '关闭引用依据原文')
    button.addEventListener('click', () => close())
    header.append(title, button)
    const content = document.createElement('main')
    content.tabIndex = 0
    content.setAttribute('aria-label', '引用文件与条款')
    const addSection = (
      label: string,
      text: string,
      iconName: ExpertEvidenceIconName,
    ) => {
      const section = document.createElement('section')
      const heading = document.createElement('h3')
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      icon.setAttribute('viewBox', '0 0 24 24')
      icon.setAttribute('fill', 'none')
      icon.setAttribute('stroke', 'currentColor')
      icon.setAttribute('stroke-width', '1.7')
      icon.setAttribute('stroke-linecap', 'round')
      icon.setAttribute('stroke-linejoin', 'round')
      icon.setAttribute('aria-hidden', 'true')
      for (const { tag, attributes } of expertEvidenceIcons[iconName]) {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
        for (const [name, value] of Object.entries(attributes))
          node.setAttribute(name, value)
        icon.append(node)
      }
      heading.append(icon, document.createTextNode(label))
      const paragraph = document.createElement('p')
      paragraph.textContent = text
      if (iconName === 'clause') paragraph.className = 'clause'
      section.append(heading, paragraph)
      content.append(section)
    }
    addSection('引用文件', file.source_file || '未提供引用文件', 'file')
    for (const slice of file.slices) {
      addSection('对应章节', slice.chapter || '未提供章节', 'chapter')
      addSection('对应条例内容', slice.clause || '未提供条例内容', 'clause')
    }
    dialog.append(header, content)
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault()
      close()
    })
    root.append(style, dialog)
    document.documentElement.append(host)
    try {
      dialog.showModal()
      removeInteractions = draggableEvidenceDialog(dialog, header)
      button.focus()
    } catch (error) {
      close()
      throw error
    }
  }

  return { open, close, destroy: () => close() }
}
