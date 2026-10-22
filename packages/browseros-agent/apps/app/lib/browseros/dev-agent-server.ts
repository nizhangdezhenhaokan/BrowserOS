/** Development must target the source Bun server, rather than a shipped browser sidecar. */
export function devAgentServerUrl(
  isDevelopment: boolean,
  portValue?: string,
): string | null {
  if (!isDevelopment || !portValue?.trim()) return null
  const value = portValue.trim()
  const port = Number(value)
  if (
    !/^\d+$/.test(value) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('BROWSEROS_SERVER_PORT 必须是 1–65535 范围内的整数。')
  }
  return `http://127.0.0.1:${port}`
}
