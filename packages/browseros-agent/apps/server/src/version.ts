/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// 构建时注入版本号 → 运行时读取版本号 → 如果没有注入，则使用开发版本号 0.0.0-dev
declare const __BROWSEROS_VERSION__: string

export const VERSION: string =
  typeof __BROWSEROS_VERSION__ !== 'undefined'
    ? __BROWSEROS_VERSION__
    : '0.0.0-dev'
