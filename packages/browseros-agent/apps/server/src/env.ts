/**
 * @license
 * Copyright 2025 BrowserOS
 *
 * Build-time inlined environment variables.
 *
 * IMPORTANT: Values here are replaced at build time by Bun's `--env inline` flag.
 * The `process.env.X` access MUST be direct (not via a variable) for inlining to work.
 *
 * These variables are:
 * - Replaced with literal strings in production builds
 * - Read from actual env vars during development
 *
 * Runtime-only feature toggles should be read at their feature boundary.
 */

export const INLINED_ENV = {} as const

/** Bundled default; the runtime override is read separately at the A2A boundary. */
export const A2A_DEFAULT_PRIVATE_HOSTS =
  process.env.BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS ?? ''

export const REQUIRED_FOR_PRODUCTION =
  [] as const satisfies readonly (keyof typeof INLINED_ENV)[]
