import type {
  ApprovalRespondParams,
  ApprovalTarget,
} from '@browseros/harness-protocol/app/approval'
import type {
  BrowserTurnAdmissionParams,
  BrowserTurnStartParams,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'
import { createRoot } from 'react-dom/client'
import { HarnessBrowserTurnCard } from './HarnessBrowserTurnCard'

const grants: { tabId: number; grantId?: string }[] = []
const starts: BrowserTurnStartParams[] = []
const admissionReads: BrowserTurnAdmissionParams[] = []
const receipts: unknown[] = []
const approvalReads: TurnReadParams[] = []
const approvalReadResults: unknown[] = []
let createdThreads = 0
const approvalResponses: ApprovalRespondParams[] = []
const approvalReceipts: unknown[] = []
const approvalReceiptReads: ApprovalTarget[] = []
const approvalReceiptResults: unknown[] = []
const summaryReads: TurnReadParams[] = []
const summaryResults: unknown[] = []
let holdNextGrant = false
let heldGrant: (() => void) | undefined
let dropNextReceipt = false
let dropNextApprovalReceipt = false
let dropNextApprovalSend = false

// 验收包装仍同步进入原生授予 API，记录 Chromium 实际收到的所选 Tab。
const grant = chrome.browserOS.grantHarnessBrowserSnapshot.bind(
  chrome.browserOS,
)
chrome.browserOS.grantHarnessBrowserSnapshot = (tabId, callback) => {
  const call: (typeof grants)[number] = { tabId }
  grants.push(call)
  grant(tabId, (receipt) => {
    if (receipt) call.grantId = receipt.grantId
    if (receipt && holdNextGrant) {
      holdNextGrant = false
      heldGrant = () => callback(receipt)
      return
    }
    callback(receipt)
  })
}

globalThis.WebSocket = class extends WebSocket {
  private submissionId: string | number | undefined
  private approvalReadId: string | number | undefined
  private approvalId: string | number | undefined
  private approvalReceiptReadId: string | number | undefined
  private summaryReadId: string | number | undefined

  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols)
    if (!this.url.endsWith('/harness/ws')) return
    const decode = createWebSocketMessageDecoder(1_048_576)
    this.addEventListener('message', (event) => {
      if (
        typeof event.data !== 'string' &&
        !(event.data instanceof ArrayBuffer)
      )
        return
      const message = decode(event.data)
      if (message === null) return
      const parsed = parseJsonRpcMessage(message)
      if (!parsed.success || parsed.data.result === undefined) return
      if (
        this.submissionId !== undefined &&
        parsed.data.id === this.submissionId
      ) {
        this.submissionId = undefined
        receipts.push(parsed.data.result)
      } else if (
        this.approvalReadId !== undefined &&
        parsed.data.id === this.approvalReadId
      ) {
        // 记录原快照，验收既核对页面，也能丢弃本次读取的回执。
        this.approvalReadId = undefined
        approvalReadResults.push(parsed.data.result)
      } else if (
        this.approvalId !== undefined &&
        parsed.data.id === this.approvalId
      ) {
        this.approvalId = undefined
        approvalReceipts.push(parsed.data.result)
        if (dropNextApprovalReceipt) {
          dropNextApprovalReceipt = false
          dropNextReceipt = true
        }
      } else if (
        this.approvalReceiptReadId !== undefined &&
        parsed.data.id === this.approvalReceiptReadId
      ) {
        // 核对读取返回的原决定和序号，页面仍消费真实响应。
        this.approvalReceiptReadId = undefined
        approvalReceiptResults.push(parsed.data.result)
        return
      } else if (
        this.summaryReadId !== undefined &&
        parsed.data.id === this.summaryReadId
      ) {
        // 正文探针记录实际响应，也可丢弃首次响应以验证只读重查。
        this.summaryReadId = undefined
        summaryResults.push(parsed.data.result)
      } else return
      if (dropNextReceipt) {
        dropNextReceipt = false
        event.stopImmediatePropagation()
        this.close()
      }
    })
  }

  override send(data: Parameters<WebSocket['send']>[0]) {
    if (typeof data === 'string' && this.url.endsWith('/harness/ws')) {
      const frame = JSON.parse(data)
      if (frame.method === 'browser/turn/thread/create') createdThreads++
      if (frame.method === 'browser/turn/admission')
        admissionReads.push(frame.params)
      if (frame.method === 'browser/turn/approval/read') {
        this.approvalReadId = frame.id
        approvalReads.push(frame.params)
      }
      if (frame.method === 'browser/turn/approval/receipt/read') {
        this.approvalReceiptReadId = frame.id
        approvalReceiptReads.push(frame.params)
      }
      if (frame.method === 'browser/turn/result/read') {
        this.summaryReadId = frame.id
        summaryReads.push(frame.params)
      }
      if (frame.method === 'approval/respond') {
        this.approvalId = frame.id
        approvalResponses.push(frame.params)
        if (dropNextApprovalSend) {
          dropNextApprovalSend = false
          this.close()
          return
        }
      }
      if (frame.method === 'browser/turn/start') {
        this.submissionId = frame.id
        starts.push(frame.params)
      }
    }
    super.send(data)
  }
}

const container = document.createElement('div')
container.id = 'harness-browser-card-probe'
document.body.append(container)

let root: ReturnType<typeof createRoot> | undefined
function mount() {
  const next = createRoot(container)
  next.render(<HarnessBrowserTurnCard />)
  root = next
}

Object.assign(globalThis, {
  harnessBrowserCard: {
    mount,
    unmount() {
      root?.unmount()
      root = undefined
    },
    holdNextGrant() {
      holdNextGrant = true
    },
    get grantHeld() {
      return heldGrant !== undefined
    },
    releaseGrant() {
      const release = heldGrant
      heldGrant = undefined
      release?.()
    },
    dropNextReceipt() {
      dropNextReceipt = true
    },
    dropNextApprovalReceipt() {
      dropNextApprovalReceipt = true
    },
    dropNextApprovalSend() {
      dropNextApprovalSend = true
    },
    evidence() {
      return {
        grants,
        starts,
        admissionReads,
        receipts,
        createdThreads,
        approvalReads,
        approvalReadResults,
        approvalResponses,
        approvalReceipts,
        approvalReceiptReads,
        approvalReceiptResults,
        summaryReads,
        summaryResults,
      }
    },
  },
})
mount()
