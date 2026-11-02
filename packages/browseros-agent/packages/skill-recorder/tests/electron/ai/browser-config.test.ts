/** 验证浏览器模型读取、配置变更和通信失败；不读取真实密钥、不连接外网。 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { BrowserAiConfigSource } from '../../../electron/ai/browser-config'

const config = {
  schemaVersion: 1,
  protocol: 'openai-chat-completions',
  baseUrl: 'http://127.0.0.1:9999/v1',
  apiKey: 'synthetic-browser-key',
  model: 'browser-model',
  headers: { 'x-api-key': 'synthetic-header-key' },
}

/** 仅模拟私有进程通道，让测试能控制请求先后和服务断开。 */
class BrowserChannel extends EventEmitter {
  connected = true
  requests: { type: string; id: string }[] = []
  send(
    message: { type: string; id: string },
    callback: (error: Error | null) => void,
  ) {
    this.requests.push(message)
    callback(null)
  }
  reply(value: object) {
    this.emit('message', {
      type: 'skill-recorder:config-response',
      id: this.requests.at(-1)!.id,
      ...value,
    })
  }
}

test('配置来自浏览器，同步请求合并，后续读取跟随模型与认证头变更', async () => {
  const channel = new BrowserChannel()
  const source = new BrowserAiConfigSource(channel)
  const first = source.load()
  assert.equal(source.load(), first)
  assert.equal(channel.requests.length, 1)
  channel.reply({
    ok: true,
    config,
    providerId: 'one',
    providerName: '浏览器模型',
  })
  const snapshot = await first
  assert.equal(snapshot.config.model, 'browser-model')
  assert.match(snapshot.source, /AI 浏览器/)
  assert.ok(Object.isFrozen(snapshot.config))
  assert.ok(Object.isFrozen(snapshot.config.headers))
  const changed = source.load()
  channel.reply({
    ok: true,
    config: {
      ...config,
      model: 'another-model',
      headers: { 'x-api-key': 'changed-key' },
    },
    providerId: 'two',
  })
  const next = await changed
  assert.equal(next.config.model, 'another-model')
  assert.notEqual(next.version, snapshot.version)
  assert.equal(channel.listenerCount('message'), 0)
  assert.equal(channel.listenerCount('disconnect'), 0)
})

test('浏览器未配置、断开或读取失败时明确报错，不沿用旧快照或本地配置', async () => {
  const channel = new BrowserChannel()
  const source = new BrowserAiConfigSource(channel)
  const first = source.load()
  channel.reply({ ok: true, config })
  await first
  const next = source.load()
  const failure = assert.rejects(next, { code: 'CONFIG_MISSING' })
  channel.reply({ ok: false, code: 'CONFIG_MISSING', error: '浏览器没有模型' })
  await failure
  channel.connected = false
  await assert.rejects(source.load(), { code: 'CONFIG_MISSING' })
  assert.equal(channel.requests.length, 2)
})

test('免认证模型可用，非法地址不能通过，超时和断开均清理监听器', async () => {
  const channel = new BrowserChannel()
  const source = new BrowserAiConfigSource(channel, 10)
  const local = source.load()
  channel.reply({ ok: true, config: { ...config, apiKey: '' } })
  assert.equal((await local).config.apiKey, '')
  const invalid = source.load()
  const invalidResult = assert.rejects(invalid, { code: 'CONFIG_INVALID' })
  channel.reply({ ok: true, config: { ...config, baseUrl: 'file:///private' } })
  await invalidResult
  await assert.rejects(source.load(), { code: 'CONFIG_READ_FAILED' })
  const disconnected = source.load()
  const disconnectedResult = assert.rejects(disconnected, {
    code: 'CONFIG_READ_FAILED',
  })
  channel.emit('disconnect')
  await disconnectedResult
  assert.equal(channel.listenerCount('message'), 0)
  assert.equal(channel.listenerCount('disconnect'), 0)
})
