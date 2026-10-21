/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { BROWSER_TOOLS } from '@browseros/browser-mcp/registry'
import { Hono } from 'hono'

export function createMcpManagerRoutes() {
  return new Hono().get('/tools', (c) => {
    const tools = BROWSER_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
    }))
    return c.json({ tools })
  })
}
