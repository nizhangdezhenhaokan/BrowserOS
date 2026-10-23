#!/usr/bin/env bun
/**
 * @license
 * Copyright 2025 BrowserOS
 *
 * BrowserOS Server - Entry Point
 */
// 判断当前运行环境是否为 Bun
if (typeof Bun === 'undefined') {
  console.error('Error: This application requires Bun runtime.')
  console.error(
    'Please install Bun from https://bun.sh and run with: bun src/index.ts',
  )
  process.exit(1)
}

import './lib/polyfill'
import { EXIT_CODES } from '@browseros/shared/constants/exit-codes'
import { CommanderError } from 'commander'
import { loadServerConfig } from './config'
import { isPortInUseError } from './lib/port-binding'
import { Application } from './main'

// 加载服务器配置
const configResult = loadServerConfig()

if (!configResult.ok) {
  console.error(configResult.error)
  process.exit(EXIT_CODES.GENERAL_ERROR)
}

const app = new Application(configResult.value)

try {
  await app.start()
} catch (error) {
  if (error instanceof CommanderError) {
    process.exit(error.exitCode)
  }
  if (isPortInUseError(error)) {
    process.exit(EXIT_CODES.PORT_CONFLICT)
  }
  console.error('Failed to start server:', error)
  process.exit(EXIT_CODES.GENERAL_ERROR)
}

// SIGINT->通知程序中断运行
// SIGTERM->通知程序终止运行
process.on('SIGINT', () => app.stop('SIGINT'))
process.on('SIGTERM', () => app.stop('SIGTERM'))
