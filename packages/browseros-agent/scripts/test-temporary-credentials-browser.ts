/** Native integration smoke test. Uses a fresh profile and fixture credentials;
 * never calls a collection/audit endpoint. Requires a newly built Windows browser.
 * bun scripts/test-temporary-credentials-browser.ts --browser D:/.../chrome.exe
 */
import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import puppeteer from '../apps/server/node_modules/puppeteer'

const browserArg = process.argv.indexOf('--browser')
assert(
  browserArg !== -1 && process.argv[browserArg + 1],
  '--browser is required',
)
const executablePath = resolve(process.argv[browserArg + 1])
const root = resolve(import.meta.dir, '..')
const appRoot = join(root, 'apps/app')
const manifest = JSON.parse(
  await readFile(join(appRoot, 'dist/chrome-mv3/manifest.json'), 'utf8'),
)
const directory = await mkdtemp(join(tmpdir(), 'browseros-credentials-e2e-'))
const extension = join(directory, 'extension')
const profile = join(directory, 'profile')
const conversationId = crypto.randomUUID()
const extensionId = 'jfpadlgdnohhlkcfimbeogeiajjcafkm'
const fixtureAccount = 'credentials-e2e-account-825713'
const fixturePassword = 'credentials-e2e-password-938124'
await mkdir(extension)
await writeFile(
  join(extension, 'manifest.json'),
  JSON.stringify({
    manifest_version: 3,
    name: 'Credential integration fixture',
    version: '1.0',
    key: manifest.key,
    permissions: ['browserOS'],
  }),
)
await writeFile(
  join(extension, 'index.html'),
  '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="temporary-credentials.js"></script>',
)
const built = await Bun.build({
  entrypoints: [
    join(appRoot, 'components/chat/__fixtures__/temporary-credentials.tsx'),
  ],
  outdir: extension,
  target: 'browser',
  minify: true,
  tsconfig: join(appRoot, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
assert(built.success, built.logs.join('\n'))
const launch = () =>
  puppeteer.launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    userDataDir: profile,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--keep-alive-for-test',
      '--enable-extension-activity-logging',
      '--disable-browseros-server',
      '--disable-browseros-server-updater',
      '--disable-browseros-extensions',
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  })
// Reserve the service port if idle so the test browser cannot start the real
// collection service. An already-bound port is left untouched.
const portGuard = createServer()
await new Promise<void>((resolve, reject) => {
  portGuard.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve()
    else reject(error)
  })
  portGuard.listen({ host: '127.0.0.1', port: 27084, exclusive: true }, resolve)
})
let browser: Awaited<ReturnType<typeof launch>> | undefined
try {
  browser = await launch()
  const page = await browser.newPage()
  await page.goto(
    `chrome-extension://${extensionId}/index.html?conversationId=${conversationId}`,
  )
  await page.waitForFunction(
    () => typeof chrome.browserOS?.getTemporaryCredentialContext === 'function',
  )
  const native = async (method: string, ...args: string[]) =>
    page.evaluate(
      ({ method, args }) =>
        new Promise((resolve, reject) => {
          const api = chrome.browserOS as unknown as Record<
            string,
            (...params: unknown[]) => void
          >
          api[method](...args, (value: unknown) => {
            if (chrome.runtime.lastError)
              reject(new Error(chrome.runtime.lastError.message))
            else resolve(value)
          })
        }),
      { method, args },
    )
  const contextId = (await native('getTemporaryCredentialContext')) as string
  assert.match(contextId, /^[0-9a-f-]{36}$/)
  const session = await browser.target().createCDPSession()
  const cdp = (method: string, params: Record<string, unknown>) =>
    session.send(method as never, params as never) as Promise<
      Record<string, string>
    >
  const request = await cdp('Python.requestCredentials', {
    credentialContextId: contextId,
    conversationId,
    skillId: 'trigger-finance-audit',
  })
  assert.equal(request.status, 'pending')
  await page.waitForSelector('input[type="password"]')
  assert.equal(
    await page.$eval('form', (element) => element.autocomplete),
    'off',
  )
  await page.type('input[name="temporary-account"]', fixtureAccount)
  await page.type('input[type="password"]', fixturePassword)
  await page.locator('button[type="submit"]').click()
  await page.waitForFunction(
    () => !document.querySelector('input[type="password"]'),
  )
  const state = await cdp('Python.getCredentialRequest', {
    credentialContextId: contextId,
    requestId: request.requestId,
  })
  assert.equal(state.status, 'ready')
  assert.match(state.credentialRef, /^[0-9a-f-]{36}$/)
  for (const secret of [fixtureAccount, fixturePassword])
    assert(!JSON.stringify(state).includes(secret))
  assert.equal(
    (
      await cdp('Python.requestCredentials', {
        credentialContextId: contextId,
        conversationId,
        skillId: 'trigger-finance-audit',
      })
    ).credentialRef,
    state.credentialRef,
  )
  const skillDirectory = join(
    dirname(executablePath),
    '.skills/trigger-finance-audit',
  )
  await assert.rejects(
    cdp('Python.start', {
      executionId: crypto.randomUUID(),
      skillDirectory,
      scriptPath: join(skillDirectory, 'scripts/trigger.py'),
      arguments: [],
      credentialContextId: contextId,
      conversationId: crypto.randomUUID(),
      credentialRef: state.credentialRef,
      inputJson: '{"scenario":"finance"}',
    }),
    /Credentials unavailable/,
  )
  const replacement = await cdp('Python.requestCredentials', {
    credentialContextId: contextId,
    conversationId,
    skillId: 'trigger-finance-audit',
    replace: true,
  })
  await page.waitForSelector('input[type="password"]')
  assert.equal(
    await page.$eval(
      'input[type="password"]',
      (element) => (element as HTMLInputElement).value,
    ),
    '',
  )
  await page
    .locator('button')
    .filter((button) => button.textContent === '取消')
    .click()
  assert.equal(
    (
      await cdp('Python.getCredentialRequest', {
        credentialContextId: contextId,
        requestId: replacement.requestId,
      })
    ).status,
    'cancelled',
  )
  await native('clearTemporaryCredentials', conversationId)
  assert.equal(
    (
      await cdp('Python.getCredentialRequest', {
        credentialContextId: contextId,
        requestId: request.requestId,
      })
    ).status,
    'expired',
  )
  const lastRequest = await cdp('Python.requestCredentials', {
    credentialContextId: contextId,
    conversationId,
    skillId: 'trigger-finance-audit',
  })
  await native(
    'submitTemporaryCredentials',
    lastRequest.requestId,
    fixtureAccount,
    fixturePassword,
  )
  assert.equal(
    (
      await cdp('Python.getCredentialRequest', {
        credentialContextId: contextId,
        requestId: lastRequest.requestId,
      })
    ).status,
    'ready',
  )
  // Keep the process alive while closing its last window: references must be
  // invalidated even when Chromium continues running in the background.
  for (const opened of await browser.pages()) await opened.close()
  assert.equal(
    (
      await cdp('Python.getCredentialRequest', {
        credentialContextId: contextId,
        requestId: lastRequest.requestId,
      })
    ).status,
    'expired',
  )
  await browser.close()
  browser = undefined
  // Neither plain UTF-8 nor UTF-16 form values may survive on disk.
  for (const file of await readdir(profile, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue
    const data = await readFile(join(file.parentPath, file.name))
    for (const secret of [fixtureAccount, fixturePassword]) {
      assert(
        !data.includes(Buffer.from(secret)),
        `Credential persisted in ${file.name}`,
      )
      assert(
        !data.includes(Buffer.from(secret, 'utf16le')),
        `Credential persisted in ${file.name}`,
      )
    }
  }
  // The profile is reused deliberately; none of the memory references survive.
  browser = await launch()
  const restarted = await browser.target().createCDPSession()
  await assert.rejects(
    restarted.send(
      'Python.requestCredentials' as never,
      {
        credentialContextId: contextId,
        conversationId,
        skillId: 'trigger-finance-audit',
      } as never,
    ),
    /expired/,
  )
  console.log(
    'PASS: native form submit, opaque references, reuse, isolation, replacement, cancel, clear and restart invalidation',
  )
} finally {
  await browser?.close()
  if (portGuard.listening)
    await new Promise<void>((resolve) => portGuard.close(() => resolve()))
  // The only removed directory is the profile/extension created by mkdtemp above.
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  })
}
