import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import {
  canonicalWindowsLpacLinkLocalIpv6,
  deployWindowsLpacProbe,
  windowsLpacUdpDenial,
} from '../../../subprocess/tests/fixtures/windows-lpac-probe'

// 共用独立来宾和 EOF 收尾，按地址族和协议记录实际到达的数据。
const peerProgram = `
import json
import re
import selectors
import socket
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

routes = json.loads(subprocess.check_output(["ip", "-j", "-4", "route", "show", "default"]))
route = routes[0]
device = route["dev"]
protocol = sys.argv[1]
ipv6 = protocol in ("tcp6", "udp6")
family = socket.AF_INET6 if ipv6 else socket.AF_INET
version, scope = ("-6", "link") if ipv6 else ("-4", "global")
interfaces = json.loads(subprocess.check_output(["ip", "-j", version, "addr", "show", "dev", device, "scope", scope]))
host = interfaces[0]["addr_info"][0]["local"]
observed_hosts = []
requests = []

class Peer(HTTPServer):
    address_family = family

    def get_request(self):
        conn, address = super().get_request()
        observed_hosts.append(address[0])
        conn.settimeout(5)
        return conn, address

class Challenge(BaseHTTPRequestHandler):
    def do_GET(self):
        if re.fullmatch(r"/[a-f0-9-]{36}", self.path) is None:
            self.send_error(400)
            return
        challenge = self.path[1:]
        requests.append(challenge)
        body = challenge.encode("ascii")
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

def serve(server, port, receive):
    with selectors.DefaultSelector() as selector:
        selector.register(server, selectors.EVENT_READ)
        selector.register(sys.stdin, selectors.EVENT_READ)
        print(json.dumps({"type": "ready", "host": host, "port": port, "gateway": route.get("gateway")}))
        end = time.monotonic() + 300
        while time.monotonic() < end:
            events = selector.select(max(0, end - time.monotonic()))
            if any(key.fileobj is server for key, _ in events):
                receive()
                continue
            if any(key.fileobj is sys.stdin for key, _ in events):
                if sys.stdin.read(1):
                    raise RuntimeError("Expected EOF from Windows verifier")
                return
        raise TimeoutError("Network peer did not receive shutdown")

def echo_datagram(server):
    data, address = server.recvfrom(65536)
    observed_hosts.append(address[0])
    if re.fullmatch(rb"[a-f0-9-]{36}", data):
        requests.append(data.decode("ascii"))
        server.sendto(data, address)

endpoint = (host, 0, 0, socket.if_nametoindex(device)) if ipv6 else (host, 0)
if protocol in ("udp", "udp6"):
    with socket.socket(family, socket.SOCK_DGRAM) as server:
        server.bind(endpoint)
        serve(server, server.getsockname()[1], lambda: echo_datagram(server))
else:
    with Peer(endpoint, Challenge) as server:
        server.timeout = 5
        serve(server, server.server_port, server.handle_request)
print(json.dumps({"type": "stopped", "observedHosts": observed_hosts, "requests": requests}))
`

/** 用来宾默认网关定位 Windows 对端网卡，从原网卡读取 IPv6 作用域。 */
function resolveWindowsIpv6Peer(address: string, gateway: string) {
  const host = canonicalWindowsLpacLinkLocalIpv6(address)
  assert(
    host && isIPv4(gateway),
    'Expected a WSL link-local IPv6 peer and IPv4 gateway',
  )

  const interfaces = Object.values(networkInterfaces())
  const adapters = interfaces.filter((entries) =>
    entries?.some(
      ({ family, address }) => family === 'IPv4' && address === gateway,
    ),
  )
  assert.equal(
    adapters.length,
    1,
    'Expected one Windows adapter for the WSL gateway',
  )
  assert(
    !interfaces
      .flat()
      .some(
        (entry) =>
          entry &&
          canonicalWindowsLpacLinkLocalIpv6(
            entry.address.split('%', 1)[0] ?? '',
          ) === host,
      ),
    'The peer must use a distinct guest address',
  )

  const scopes = new Set<number>()
  const windowsAddresses = new Set<string>()
  for (const entry of adapters[0] ?? []) {
    if (entry.family !== 'IPv6' || !entry.scopeid) continue
    const local = canonicalWindowsLpacLinkLocalIpv6(
      entry.address.split('%', 1)[0] ?? '',
    )
    if (local) {
      scopes.add(entry.scopeid)
      windowsAddresses.add(local)
    }
  }
  const [scopeId] = scopes
  assert(
    scopes.size === 1 && scopeId,
    'Expected one Windows IPv6 scope on the WSL adapter',
  )
  return { host, scopeId, windowsAddresses }
}

async function runProbe(executable: string, cwd: string, args: string[]) {
  const child = Bun.spawn([executable, '--lpac-probe', ...args], {
    cwd,
    env: {
      SystemRoot: process.env.SystemRoot,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
    },
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
    signal: AbortSignal.timeout(45_000),
  })
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  assert.equal(status, 0, stderr)
  return stdout.trim()
}

const [
  staticHost,
  cordisHost,
  distribution = 'Ubuntu-24.04',
  protocol = 'tcp',
] = process.argv.slice(2)
assert(
  process.platform === 'win32' &&
    process.arch === 'x64' &&
    staticHost &&
    cordisHost,
  'Expected Windows x64 and two compiled Host paths',
)
assert(
  protocol === 'tcp' ||
    protocol === 'udp' ||
    protocol === 'tcp6' ||
    protocol === 'udp6',
  'Expected tcp, udp, tcp6 or udp6',
)
const udp = protocol === 'udp' || protocol === 'udp6'
const directory = await mkdtemp(join(tmpdir(), 'harness-lpac-outbound-'))
try {
  const peer = Bun.spawn(
    [
      'wsl.exe',
      '-d',
      distribution,
      '--exec',
      'python3',
      '-u',
      '-c',
      peerProgram,
      protocol,
    ],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      signal: AbortSignal.timeout(310_000),
    },
  )
  const peerError = new Response(peer.stderr).text()
  const lines = createInterface({
    input: Readable.from(peer.stdout),
    crlfDelay: Number.POSITIVE_INFINITY,
  })
  const records = lines[Symbol.asyncIterator]()
  const readyDeadline = setTimeout(() => peer.kill(), 40_000)
  let stdinClosed = false
  try {
    const first = await records.next()
    clearTimeout(readyDeadline)
    if (first.done)
      throw new Error(
        `WSL ${protocol} peer failed to start: ${await peerError}`,
      )
    const ready = JSON.parse(first.value)
    assert.equal(ready.type, 'ready')
    assert(
      Number.isInteger(ready.port) && ready.port > 0 && ready.port <= 65535,
    )
    const ipv6 =
      protocol === 'tcp6' || protocol === 'udp6'
        ? resolveWindowsIpv6Peer(ready.host, ready.gateway)
        : undefined
    const windowsAddresses =
      ipv6?.windowsAddresses ??
      new Set(
        Object.values(networkInterfaces())
          .flatMap((addresses) => addresses ?? [])
          .filter(({ family }) => family === 'IPv4')
          .map(({ address }) => address),
      )
    if (!ipv6) {
      assert(
        isIPv4(ready.host) &&
          !ready.host.startsWith('127.') &&
          ready.host !== '0.0.0.0',
      )
      assert(
        !windowsAddresses.has(ready.host),
        'The peer must use a distinct guest address',
      )
    }

    const positiveChallenges: string[] = []
    const denials: { composition: string; error: string }[] = []
    for (const [composition, artifact] of [
      ['static', staticHost],
      ['cordis', cordisHost],
    ] as const) {
      const cwd = join(directory, composition)
      const executable = await deployWindowsLpacProbe(cwd, artifact)
      // 受限探针前后都证实原监听器可达，避免把网络故障当作权限拒绝。
      for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
        const challenge = randomUUID()
        const args = ipv6
          ? [
              udp ? 'outbound-ipv6-udp' : 'outbound-ipv6-tcp',
              mode,
              ipv6.host,
              String(ipv6.scopeId),
              String(ready.port),
              challenge,
            ]
          : [
              'outbound',
              mode,
              `${udp ? 'udp' : 'http'}://${ready.host}:${ready.port}/${challenge}`,
            ]
        const result = await runProbe(executable, cwd, args)
        if (mode === 'ordinary') {
          assert.equal(result, udp ? 'echoed' : 'connected')
          positiveChallenges.push(challenge)
        } else {
          assert.match(result, udp ? windowsLpacUdpDenial : /^(EACCES|EPERM)$/)
          denials.push({ composition, error: result })
        }
      }
    }

    stdinClosed = true
    peer.stdin.end()
    const last = await records.next()
    assert.equal(await peer.exited, 0, await peerError)
    assert(!last.done, 'Peer did not report network evidence')
    const report = JSON.parse(last.value)
    assert.equal(report.type, 'stopped')
    assert.deepEqual(report.requests, positiveChallenges)
    assert.equal(report.observedHosts.length, positiveChallenges.length)
    assert(
      report.observedHosts.every((host: string) => {
        const address = ipv6 ? canonicalWindowsLpacLinkLocalIpv6(host) : host
        return address && windowsAddresses.has(address)
      }),
    )
    for (const { composition, error } of denials)
      console.log(
        `Windows LPAC outbound ${protocol.toUpperCase()} PASS (${composition}): ${error}; WSL peer saw only the four ordinary controls`,
      )
  } finally {
    clearTimeout(readyDeadline)
    if (!stdinClosed) peer.stdin.end()
    await peer.exited
    lines.close()
  }
} finally {
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 50,
  })
}
