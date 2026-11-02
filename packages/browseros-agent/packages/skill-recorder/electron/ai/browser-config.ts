/** 按需向浏览器父进程读取当前模型，配置只保存在本次调用的内存中，不回退本地文件。 */
import { createHash, randomUUID } from 'node:crypto'
import type { AiModelInfo } from '../../common/ipc'
import { createLogger } from '../logger'
import type { AiConfigSnapshot, AiConfigSource } from './config-source'
import { AiError, aiErrorDiagnostic, redactAiText } from './errors'
import { validateAiConfig } from './config-validation'

interface BrowserConfigChannel {
  connected?: boolean
  send?: (
    message: { type: string; id: string },
    callback: (error: Error | null) => void,
  ) => unknown
  on(event: string, listener: (input?: unknown) => void): unknown
  off(event: string, listener: (input?: unknown) => void): unknown
}

const log = createLogger('AI/browser-config')

export class BrowserAiConfigSource implements AiConfigSource {
  private pending: Promise<AiConfigSnapshot> | null = null

  constructor(
    private readonly channel: BrowserConfigChannel = process,
    private readonly timeoutMs = 10_000,
  ) {}

  /** 同时请求共享一次读取；下次业务操作重新读取，确保模型和密钥修改及时生效。 */
  load(): Promise<AiConfigSnapshot> {
    if (this.pending) return this.pending
    const task = this.request()
    this.pending = task
    void task
      .finally(() => {
        if (this.pending === task) this.pending = null
      })
      .catch(() => undefined)
    return task
  }

  private async request(): Promise<AiConfigSnapshot> {
    if (!this.channel.connected || !this.channel.send) {
      throw new AiError(
        'CONFIG_MISSING',
        '未连接 AI 浏览器，请从浏览器的“技能录制”入口打开记录器。模型配置仅从浏览器读取。',
      )
    }
    const id = randomUUID()
    try {
      return await new Promise<AiConfigSnapshot>((resolve, reject) => {
        const finish = (error?: Error, snapshot?: AiConfigSnapshot) => {
          clearTimeout(timer)
          this.channel.off('message', onMessage)
          this.channel.off('disconnect', onDisconnect)
          if (error) reject(error)
          else resolve(snapshot!)
        }
        const onDisconnect = () =>
          finish(
            new AiError(
              'CONFIG_READ_FAILED',
              'AI 浏览器服务连接已断开，请从浏览器重新打开记录器。',
            ),
          )
        const onMessage = (input: unknown) => {
          if (!input || typeof input !== 'object') return
          const message = input as {
            type?: string
            id?: string
            ok?: boolean
            config?: unknown
            providerId?: string
            providerName?: string
            error?: string
            code?: string
          }
          if (
            message.type !== 'skill-recorder:config-response' ||
            message.id !== id
          )
            return
          try {
            if (!message.ok)
              throw new AiError(
                message.code === 'CONFIG_MISSING'
                  ? 'CONFIG_MISSING'
                  : message.code === 'CONFIG_READ_FAILED'
                    ? 'CONFIG_READ_FAILED'
                    : 'CONFIG_INVALID',
                message.error ?? '无法读取浏览器模型，请检查浏览器模型设置。',
              )
            const config = validateAiConfig(message.config, {
              allowNoAuth: true,
            })
            const secrets = [
              config.apiKey,
              ...Object.values(config.headers ?? {}),
            ]
            const source = `AI 浏览器当前模型（${redactAiText(message.providerName ?? '默认模型', secrets)}）`
            const version = createHash('sha256')
              .update(
                JSON.stringify({ config, providerId: message.providerId }),
              )
              .digest('hex')
            finish(undefined, Object.freeze({ config, version, source }))
          } catch (error) {
            finish(
              error instanceof Error
                ? error
                : new AiError('CONFIG_INVALID', '浏览器模型配置格式无效。'),
            )
          }
        }
        const timer = setTimeout(
          () =>
            finish(
              new AiError(
                'CONFIG_READ_FAILED',
                '读取浏览器模型配置超时，请检查 AI 浏览器本地服务后重试。',
              ),
            ),
          this.timeoutMs,
        )
        this.channel.on('message', onMessage)
        this.channel.on('disconnect', onDisconnect)
        try {
          this.channel.send!(
            { type: 'skill-recorder:config-request', id },
            (error) => {
              if (error)
                finish(
                  new AiError(
                    'CONFIG_READ_FAILED',
                    '无法向 AI 浏览器请求模型配置，请重新打开记录器。',
                  ),
                )
            },
          )
        } catch {
          finish(
            new AiError(
              'CONFIG_READ_FAILED',
              'AI 浏览器模型通信已中断，请重新打开记录器。',
            ),
          )
        }
      })
    } catch (error) {
      log.error('读取浏览器模型失败', {
        function: 'BrowserAiConfigSource.request',
        requestId: id,
        ...aiErrorDiagnostic(error),
      })
      throw error
    }
  }
}

export const browserAiConfigSource = new BrowserAiConfigSource()

/** 状态只返回模型名称、服务主机和配置来源，密钥及自定义认证头不进入界面和调试包。 */
export async function getBrowserAiConfigStatus(): Promise<AiModelInfo> {
  try {
    const snapshot = await browserAiConfigSource.load()
    const secrets = [
      snapshot.config.apiKey,
      ...Object.values(snapshot.config.headers ?? {}),
    ]
    return {
      ok: true,
      source: 'browser',
      path: snapshot.source,
      model: redactAiText(snapshot.config.model, secrets),
      serviceHost: redactAiText(new URL(snapshot.config.baseUrl).host, secrets),
    }
  } catch (error) {
    return {
      ok: false,
      source: 'browser',
      path: 'AI 浏览器当前模型',
      model: null,
      serviceHost: null,
      error: error instanceof Error ? error.message : '无法读取浏览器模型。',
      errorCode: error instanceof AiError ? error.code : 'CONFIG_READ_FAILED',
    }
  }
}
