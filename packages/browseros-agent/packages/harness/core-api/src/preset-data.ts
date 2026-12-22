/**
 * PRESET_ID 取自 DeepSeek Harness agent-presets/src/preset.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type { PresetReference } from './configuration'
import { modelFields, modelRecord } from './ports/model-data'

export const PRESET_ID = /^[a-z0-9][a-z0-9-]*$/
export const PRESET_REVISION = /^[A-Za-z0-9_.-]{1,128}$/u
export const MAX_PRESET_ID_LENGTH = 64
/** 区分显式组合与省略选择的旧请求。实际组合仍由原持久快照完整给出。 */
export const SELECTED_CHAT_CONFIGURATION = 'native-chat-selected-v1'

/** 接纳、SQLite 和 Context 共用严格字段与可选引用校验。 */
export function parseTurnConfigurationFields(input: JsonValue | undefined) {
  const value = modelRecord(input)
  const fields = modelFields(value, [
    'revision',
    'profileId',
    'agent',
    'driver',
    ...(Object.hasOwn(value, 'preset') ? ['preset' as const] : []),
  ])
  let preset: PresetReference | undefined
  if (Object.hasOwn(value, 'preset')) {
    const { kind } = modelRecord(fields.driver)
    const { presetId, revision } = modelFields(value.preset, [
      'presetId',
      'revision',
    ])
    if (
      typeof presetId !== 'string' ||
      presetId.length > MAX_PRESET_ID_LENGTH ||
      !PRESET_ID.test(presetId) ||
      typeof revision !== 'string' ||
      !PRESET_REVISION.test(revision) ||
      (kind !== 'native-loop' && kind !== 'acp')
    )
      throw new Error('Turn Preset 引用或驱动无效')
    preset = Object.freeze({ presetId, revision })
  }
  return { ...fields, preset }
}
