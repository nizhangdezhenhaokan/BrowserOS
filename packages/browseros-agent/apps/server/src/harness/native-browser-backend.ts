import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import type {
  BrowserServiceOptions,
  BrowserTabBackend,
} from '@browseros/harness-browser/api'
import { createBrowserService } from '@browseros/harness-browser/service'
import {
  NATIVE_BROWSER_MAX_BYTES,
  NATIVE_BROWSER_MAX_GRANT_MS,
  type NativeBrowserGrant,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import type { createNativeRpc } from './native-rpc'

/** 只有私有管道授予可进入 Boot 的可信根选择，模型只收到现有的 Tab 引用。 */
export function createNativeBrowserBackend(
  bootstrap: CoreBootstrapOptions,
  rpc: Pick<ReturnType<typeof createNativeRpc>, 'snapshot'>,
  scopes: BrowserServiceOptions['scopes'],
  principal: NativeProfileBinding,
) {
  const { scopeRegistry, clock, scheduleDeadline } = bootstrap.core
  if (
    scopeRegistry !== scopes ||
    !bootstrap.delegateAgent ||
    !bootstrap.presets ||
    bootstrap.browser
  )
    throw new Error(
      'Native Browser Gateway requires dedicated Browser composition',
    )
  let selected:
    | { native: NativeBrowserGrant; host: ReturnType<typeof service.grant> }
    | undefined
  const backend: BrowserTabBackend = {
    async openTab(target, lifetime) {
      lifetime.throwIfAborted()
      const grant = selected?.native
      if (!grant || grant.grantId !== target)
        throw new Error('Native Tab grant is stale')
      return {
        reportsDispatch: true,
        async snapshot(maxBytes, signal, dispatch) {
          const request = NativeBrowserSnapshotSchema.parse({
            grantId: grant.grantId,
            profileId: grant.profileId,
            invocationId: dispatch.invocationId,
            deadlineAt: dispatch.expiresAt,
            maxBytes: Math.min(NATIVE_BROWSER_MAX_BYTES, maxBytes),
          })
          if (request.deadlineAt <= clock.now())
            throw new Error('Native snapshot expired')
          const exit = await rpc.snapshot(request, signal, dispatch.markEntered)
          if (exit.status === 'exited' && exit.outcome === 'cancelled')
            throw new DOMException('Native snapshot cancelled', 'AbortError')
          if (
            exit.status !== 'exited' ||
            exit.outcome !== 'ok' ||
            Buffer.byteLength(exit.text) > request.maxBytes
          )
            throw new Error('Native snapshot unavailable')
          return exit.text
        },
        // 原 AX 退出由 snapshot 回执证明。代理本身不持有 Chromium 句柄。
        async close() {},
      }
    },
  }
  const service = createBrowserService({
    hostEpoch: bootstrap.hostEpoch,
    scopes,
    now: () => clock.now(),
    scheduleDeadline,
    backend,
  })

  function resolveTab(caller: NativeProfileBinding, grantId?: string) {
    if (grantId !== undefined && selected?.native.grantId !== grantId)
      return null
    const ref = selected?.host.reference
    return (ref && service.resolve(ref, caller)?.reference) ?? null
  }

  return {
    options: {
      service,
      selectTab: ({ principal: caller }: { principal: NativeProfileBinding }) =>
        resolveTab(caller),
    },
    /** 可信产品提交只认第四十六片返回的同一 grantId。 */
    resolveTab,
    grant(native: NativeBrowserGrant) {
      // 首帧及后续授予均只能使用本次启动时固定的主体。
      if (!sameNativeProfileBinding(principal, native))
        throw new Error('Native Tab grant principal mismatch')
      const remaining = native.expiresAt - clock.now()
      if (remaining <= 0) return false
      if (
        remaining > NATIVE_BROWSER_MAX_GRANT_MS ||
        selected?.native.grantId === native.grantId
      )
        throw new Error('Invalid Native Tab grant lifetime or identity')
      selected?.host.revoke()
      selected = {
        native,
        host: service.grant({
          principal: native,
          target: native.grantId,
          expiresAt: native.expiresAt,
        }),
      }
      return true
    },
    revoke(grantId: string) {
      if (selected?.native.grantId !== grantId) return
      selected.host.revoke()
      selected = undefined
    },
    close() {
      selected = undefined
      service.stop()
    },
  }
}
