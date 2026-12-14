// biome-ignore-all lint/suspicious/noExplicitAny: Browser API type definitions require flexible types
declare namespace chrome.browserOS {
  /** 用户手势取得已由当前 Host 登记的单文档只读授予。 */
  function grantHarnessBrowserSnapshot(
    tabId: number,
    callback: (grant?: { grantId: string; expiresAt: number }) => void,
  ): void
  function chooseHarnessWorkspace(
    callback: (workspace?: { workspaceId: string }) => void,
  ): void
  function revokeHarnessWorkspace(
    workspaceId: string,
    callback: (revoked: boolean) => void,
  ): void
  function getHarnessConnection(
    callback: (
      connection?: import('@browseros/harness-protocol/native/client-connection').NativeClientConnection,
    ) => void,
  ): void
  interface TemporaryCredentialRequest {
    requestId: string
    conversationId: string
    skillId: string
    serviceName: string
  }
  function getTemporaryCredentialContext(
    callback: (contextId: string) => void,
  ): void
  function getTemporaryCredentialRequest(
    conversationId: string,
    callback: (request?: TemporaryCredentialRequest) => void,
  ): void
  function submitTemporaryCredentials(
    requestId: string,
    account: string,
    password: string,
    callback: (accepted: boolean) => void,
  ): void
  function provideTemporaryCredentials(
    skillId: string,
    account: string,
    password: string,
    callback: (accepted: boolean) => void,
  ): void
  function cancelTemporaryCredentialRequest(
    requestId: string,
    callback: (accepted: boolean) => void,
  ): void
  function clearTemporaryCredentials(
    conversationId: string,
    callback: (accepted: boolean) => void,
  ): void
  interface PrefObject {
    key: string
    type: string
    value: any
  }

  function getPref(name: string, callback: (pref: PrefObject) => void): void

  function setPref(
    name: string,
    value: any,
    pageId: string,
    callback: (success: boolean) => void,
  ): void
  function setPref(
    name: string,
    value: any,
    callback: (success: boolean) => void,
  ): void

  function logMetric(
    eventName: string,
    properties: Record<string, any>,
    callback: () => void,
  ): void
  function logMetric(eventName: string, callback: () => void): void
  function logMetric(eventName: string, properties?: Record<string, any>): void
  function logMetric(eventName: string): void

  function getVersionNumber(callback: (version: string) => void): void

  function getBrowserosVersionNumber(callback: (version: string) => void): void

  type SelectionType = 'file' | 'folder'

  interface ChoosePathOptions {
    type?: SelectionType
    title?: string
    startingDirectory?: string
  }

  interface SelectedPath {
    path: string
    name: string
  }

  function choosePath(
    options: ChoosePathOptions,
    callback: (result: SelectedPath | null) => void,
  ): void
  function choosePath(callback: (result: SelectedPath | null) => void): void
}

declare namespace chrome.sidePanel {
  interface BrowserosToggleOptions {
    tabId: number
    open?: boolean
  }

  interface BrowserosToggleResult {
    opened: boolean
  }

  interface BrowserosIsOpenOptions {
    tabId: number
  }

  function browserosToggle(
    options: BrowserosToggleOptions,
  ): Promise<BrowserosToggleResult>
  function browserosToggle(
    options: BrowserosToggleOptions,
    callback: (result: BrowserosToggleResult) => void,
  ): void

  function browserosIsOpen(options: BrowserosIsOpenOptions): Promise<boolean>
  function browserosIsOpen(
    options: BrowserosIsOpenOptions,
    callback: (isOpen: boolean) => void,
  ): void

  function close(options: CloseOptions): Promise<void>
  function close(options: CloseOptions, callback: () => void): void

  const onClosed: chrome.events.Event<(info: PanelClosedInfo) => void>
}
