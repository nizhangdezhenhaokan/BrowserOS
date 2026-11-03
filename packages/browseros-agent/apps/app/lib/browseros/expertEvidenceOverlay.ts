import type { ExpertEvidenceFile } from '@browseros/shared/finance-rag/evidence'

/** Page-owned top-layer dialog, isolated from the business page's styles. */
export function createExpertEvidenceOverlay() {
  let host: HTMLDivElement | undefined
  let dialog: HTMLDialogElement | undefined
  let currentRequest: string | undefined

  function close(requestId?: string) {
    if (requestId && requestId !== currentRequest) return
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
        width: min(720px, calc(100vw - 32px)); max-width: none;
        max-height: calc(100dvh - 96px); padding: 0;
        border: 2px solid rgba(255,255,255,.95); border-radius: 12px;
        background: linear-gradient(135deg,#8ee8f5,#b8d8ff);
        color: #1e293b; box-shadow: 0 12px 40px #0f172a30;
        font: 14px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
        overflow: hidden;
      }
      dialog::backdrop { background: rgba(15,23,42,.08); }
      header { position: relative; padding: 14px 64px 14px 22px; background: #ffffffa6; }
      h2 { margin: 0; font-size: 21px; font-weight: 700; line-height: 1.5; }
      button {
        position: absolute; top: 12px; right: 16px; width: 36px; height: 36px;
        display: grid; place-items: center; padding: 0;
        border: 1px solid #ffffffcc; border-radius: 6px;
        background: #ffffff99; color: #1e293b; cursor: pointer;
        font: 24px/1 sans-serif;
      }
      button:hover { background: white; }
      button:focus-visible { outline: 2px solid #009d8f; outline-offset: 2px; }
      main { padding: 22px; display: grid; gap: 14px; overflow: auto;
        max-height: calc(100dvh - 166px); overscroll-behavior: contain; }
      main:focus-visible { outline: 2px solid #009d8f; outline-offset: -3px; }
      section { min-width: 0; padding: 12px 16px; border: 1px solid #7fe2d7a6;
        border-radius: 9px; background: #fffffff0; }
      h3 { display: flex; align-items: center; gap: 7px;
        margin: 0 0 6px; color: #00877b; font-size: 12px; font-weight: 600; }
      svg { width: 15px; height: 15px; flex-shrink: 0; }
      p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere;
        font-size: 14px; font-weight: 600; }
      .clause { padding: 8px 12px; border: 1px dashed #7fe2d780; border-radius: 6px;
        background: #f0faf799; color: #334155; font-weight: 400; line-height: 1.9; }
      @media (max-width: 480px) {
        dialog { inset: 16px 12px auto; width: calc(100vw - 24px); max-height: calc(100dvh - 32px); }
        main { padding: 12px; max-height: calc(100dvh - 104px); }
        h2 { font-size: 18px; }
      }
    `
    dialog = document.createElement('dialog')
    dialog.setAttribute('aria-labelledby', 'evidence-title')
    const header = document.createElement('header')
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
    const addSection = (label: string, text: string, clause = false) => {
      const section = document.createElement('section')
      const heading = document.createElement('h3')
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      icon.setAttribute('viewBox', '0 0 24 24')
      icon.setAttribute('fill', 'none')
      icon.setAttribute('stroke', 'currentColor')
      icon.setAttribute('stroke-width', '1.7')
      icon.setAttribute('aria-hidden', 'true')
      const path = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path',
      )
      path.setAttribute(
        'd',
        'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8',
      )
      icon.append(path)
      heading.append(icon, document.createTextNode(label))
      const paragraph = document.createElement('p')
      paragraph.textContent = text
      if (clause) paragraph.className = 'clause'
      section.append(heading, paragraph)
      content.append(section)
    }
    addSection('引用文件', file.source_file || '未提供引用文件')
    for (const slice of file.slices) {
      addSection('对应章节', slice.chapter || '未提供章节')
      addSection('对应条例内容', slice.clause || '未提供条例内容', true)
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
      button.focus()
    } catch (error) {
      close()
      throw error
    }
  }

  return { open, close, destroy: () => close() }
}
