/**
 * Process runner and path helpers shared by the dsh-sculta tools.
 * @module dsh-sculta/runner
 */

import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

/** Maximum characters kept from a child process stream in a tool result. */
export const STREAM_LIMIT = 200_000

/**
 * Normalize a string-or-array path input into an array of non-empty strings.
 * Comma-separated strings are accepted because Sculta CLI accepts them.
 * @param {string | string[] | undefined | null} value raw input
 * @returns {string[]} normalized paths
 */
export function toPathArray(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) {
    return value.flatMap((entry) => toPathArray(entry))
  }
  if (typeof value !== 'string') return []
  const trimmed = value.trim()
  if (!trimmed) return []
  return trimmed.split(',').map((part) => part.trim()).filter(Boolean)
}

/** Truncate long text while telling the reader how much was removed. */
function truncate(text, limit = STREAM_LIMIT) {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n[... truncated ${text.length - limit} chars ...]`
}

/**
 * Run a child process, capturing stdout/stderr and honoring cancellation.
 * @param {string} command executable path or name
 * @param {string[]} args arguments
 * @param {object} [options]
 * @param {string | Uint8Array} [options.input] stdin data
 * @param {string} [options.cwd] working directory
 * @param {number} [options.timeoutMs] kill the process after this many milliseconds
 * @param {AbortSignal} [options.signal] cancellation signal
 * @param {Record<string, string | undefined>} [options.env] environment overrides (merged over process.env)
 * @param {(line: string) => void} [options.onStderrLine] live stderr line callback
 * @param {(line: string) => void} [options.onStdoutLine] live stdout line callback
 * @returns {Promise<{exitCode: number | null, stdout: string, stderr: string, timedOut: boolean, durationMs: number}>}
 */
export function runProcess(command, args = [], options = {}) {
  const {
    input,
    cwd,
    timeoutMs,
    signal,
    env,
    onStderrLine,
    onStdoutLine,
  } = options

  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    let child
    try {
      child = spawn(command, args, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      reject(error)
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let stdoutPartial = ''
    let stderrPartial = ''

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }

    const killChild = () => {
      if (child.exitCode !== null || child.killed) return
      try {
        child.kill('SIGKILL')
      } catch {
        // The process already exited.
      }
    }

    const onAbort = () => {
      killChild()
      const reason = signal?.reason
      const error = reason instanceof Error ? reason : Object.assign(new Error('Tool call aborted'), { name: 'AbortError' })
      finish(reject, error)
    }

    const timer = timeoutMs && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          killChild()
        }, timeoutMs)
      : undefined

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')

    child.stdout?.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > STREAM_LIMIT * 4) {
        stdout = stdout.slice(0, STREAM_LIMIT * 2)
      }
      if (onStdoutLine) {
        stdoutPartial += chunk
        let idx
        while ((idx = stdoutPartial.indexOf('\n')) >= 0) {
          const line = stdoutPartial.slice(0, idx)
          stdoutPartial = stdoutPartial.slice(idx + 1)
          try { onStdoutLine(line) } catch { /* listener errors are not fatal */ }
        }
      }
    })

    child.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > STREAM_LIMIT * 4) {
        stderr = stderr.slice(0, STREAM_LIMIT * 2)
      }
      if (onStderrLine) {
        stderrPartial += chunk
        let idx
        while ((idx = stderrPartial.indexOf('\n')) >= 0) {
          const line = stderrPartial.slice(0, idx)
          stderrPartial = stderrPartial.slice(idx + 1)
          try { onStderrLine(line) } catch { /* listener errors are not fatal */ }
        }
      }
    })

    child.on('error', (error) => {
      finish(reject, error)
    })

    child.on('close', (code) => {
      if (stdoutPartial && onStdoutLine) {
        try { onStdoutLine(stdoutPartial) } catch { /* ignore */ }
      }
      if (stderrPartial && onStderrLine) {
        try { onStderrLine(stderrPartial) } catch { /* ignore */ }
      }
      finish(resolve, {
        exitCode: code,
        stdout: truncate(stdout),
        stderr: truncate(stderr),
        timedOut,
        durationMs: Date.now() - startedAt,
      })
    })

    if (input !== undefined && input !== null) {
      child.stdin?.end(input)
    } else {
      child.stdin?.end()
    }
  })
}

/**
 * Resolve a tool's working directory, creating it when needed.
 * @param {object} config resolved plugin config
 * @param {{ workdir?: string } | undefined} args tool arguments
 * @returns {Promise<string>} absolute working directory
 */
export async function resolveWorkDir(config, args) {
  const base = config.workDir || process.cwd()
  const raw = typeof args?.workdir === 'string' && args.workdir.trim() ? args.workdir.trim() : ''
  const dir = path.resolve(base, raw || '.')
  if (raw) await mkdir(dir, { recursive: true })
  return dir
}

/**
 * Resolve a user-supplied path against a working directory.
 * @param {string} workDir absolute working directory
 * @param {string} filePath relative or absolute path
 * @returns {string} absolute path
 */
export function resolvePath(workDir, filePath) {
  return path.resolve(workDir, filePath)
}

/**
 * Create the parent directory of a file path.
 * @param {string} filePath absolute path
 */
export async function ensureParentDir(filePath) {
  await mkdir(path.dirname(filePath), { recursive: true })
}

/**
 * Describe files produced by a call with absolute paths and sizes.
 * @param {string[]} files output paths (may be relative to workDir)
 * @param {string} workDir absolute working directory
 * @returns {Promise<Array<{path: string, bytes: number | null}>>}
 */
export async function describeFiles(files, workDir) {
  const seen = new Set()
  const out = []
  for (const file of files) {
    if (!file) continue
    const abs = path.isAbsolute(file) ? file : path.resolve(workDir, file)
    if (seen.has(abs)) continue
    seen.add(abs)
    let bytes = null
    try {
      const { stat } = await import('node:fs/promises')
      bytes = (await stat(abs)).size
    } catch {
      bytes = null
    }
    out.push({ path: abs, bytes })
  }
  return out
}

/**
 * Recursively coerce a tool result into lossless JSON: non-finite numbers and
 * negative zero become valid JSON numbers, and undefined/function/symbol
 * values are dropped (or null inside arrays) so DSH's lossless-JSON validation
 * accepts CLI outputs that contain `-0.0`.
 * @param {unknown} value raw tool result
 * @returns {unknown} lossless JSON value
 */
export function toLosslessJson(value) {
  if (value === null) return null
  const type = typeof value
  if (type === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (type === 'string' || type === 'boolean') return value
  if (type === 'bigint') return value.toString()
  if (type === 'undefined' || type === 'function' || type === 'symbol') return null
  if (Array.isArray(value)) {
    return value.map((item) => toLosslessJson(item))
  }
  if (type === 'object') {
    if (typeof value.toJSON === 'function') return toLosslessJson(value.toJSON())
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue
      out[key] = toLosslessJson(item)
    }
    return out
  }
  return null
}

/**
 * Compose a compact text rendering of a CLI process result.
 * @param {object} value canonical result
 * @param {string} [title] optional heading
 * @returns {string}
 */
export function renderProcessResult(value, title) {
  if (value === null || typeof value !== 'object') return String(value)
  const parts = []
  if (title) parts.push(title)
  if (value.ok !== undefined) {
    parts.push(`ok=${value.ok}${value.exitCode !== undefined && value.exitCode !== null ? ` exit=${value.exitCode}` : ''}${value.timedOut ? ' (timed out)' : ''}`)
  } else if (value.exitCode !== undefined) {
    parts.push(`exit=${value.exitCode ?? 'null'}${value.timedOut ? ' (timed out)' : ''}`)
  }
  let body = typeof value.stdout === 'string' ? value.stdout : ''
  if (value.json && typeof value.json === 'object' && typeof value.json.text === 'string') {
    body = value.json.text
  }
  if (body) parts.push(body.trimEnd())
  else if (value.json !== undefined) parts.push(JSON.stringify(value.json, null, 2))
  if (value.error) parts.push(`error: ${value.error}`)
  if (value.stderr) parts.push(`[stderr]\n${String(value.stderr).trimEnd()}`)
  if (Array.isArray(value.files) && value.files.length > 0) {
    parts.push(`files:\n${value.files.map((f) => `- ${f.path}${f.bytes === null || f.bytes === undefined ? '' : ` (${f.bytes} B)`}`).join('\n')}`)
  }
  return parts.join('\n')
}
