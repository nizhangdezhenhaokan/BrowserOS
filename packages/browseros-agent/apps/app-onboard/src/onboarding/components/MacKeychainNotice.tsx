import { Info, Lock } from 'lucide-react'

/** An inert illustration of the OS-owned prompt; credentials only go to macOS. */
export function MacKeychainPreview() {
  return (
    <figure className="m-0 min-w-0">
      <figcaption className="mb-3 text-ink-2 text-xs">
        macOS 弹窗示例
      </figcaption>
      <div className="keychain-preview" aria-hidden="true">
        <div className="keychain-preview-content">
          <div className="keychain-lock">
            <span />
          </div>
          <div className="min-w-0 flex-1">
            <p className="m-0 font-bold text-[13px] leading-[17px]">
              GensideAI 助手想要使用钥匙串中存储在“Chrome 安全存储”里的机密信息。
            </p>
            <p className="my-3 text-xs leading-[17px]">
              若要允许此操作，请输入“登录”钥匙串密码。
            </p>
            <div className="flex items-center gap-2 text-xs">
              <span>密码：</span>
              <span className="keychain-password">••••••••</span>
            </div>
          </div>
        </div>
        <div className="keychain-preview-actions">
          <span className="keychain-help">?</span>
          <span className="keychain-button">始终允许</span>
          <span className="flex-1" />
          <span className="keychain-button">拒绝</span>
          <span className="keychain-allow">
            <span className="keychain-button">允许</span>
          </span>
        </div>
      </div>
    </figure>
  )
}

export function MacKeychainPermissionNote() {
  return (
    <p className="m-0 flex items-start gap-2 text-[13px] text-ink-2 leading-[19px]">
      <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
      点击“允许”将为本次导入授予访问权限。
    </p>
  )
}

/** Native progress does not expose whether a Keychain prompt is currently open. */
export function MacKeychainReminder() {
  return (
    <div className="mt-4 flex items-start gap-3 rounded-xl border border-accent/20 bg-accent-tint p-4 text-[13px] text-ink-2 leading-relaxed">
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      <p>
        如果 macOS 发出提示，请输入 Mac 登录密码并点击
        <strong className="font-semibold text-ink">“允许”</strong>。
      </p>
    </div>
  )
}
