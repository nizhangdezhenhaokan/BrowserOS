import type { SandboxCapabilities, SandboxRequirement } from '../api'

/** 冻结当前本地进程和文件后端的真实能力。 */
export const trustedLocalCapabilities: SandboxCapabilities = Object.freeze({
  trustedLocal: true,
  osIsolation: Object.freeze({
    fileRead: false,
    fileWrite: false,
    network: false,
    process: false,
  }),
})

/** required 必须满足完整要求，逐项判定后才可取得租约。 */
export function satisfiesIsolation(
  capabilities: SandboxCapabilities,
  requirement: SandboxRequirement,
): boolean {
  if (requirement === 'trusted-local') return capabilities.trustedLocal
  const { fileRead, fileWrite, network, process } = capabilities.osIsolation
  return (
    requirement === 'required' && fileRead && fileWrite && network && process
  )
}
