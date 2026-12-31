/**
 * Stateful Sculta MCP client exposed as the `sculta_mcp` DSH tool.
 * Preserves the full `sculta-mcp` JSON-RPC interface: eval / inspect / tx / export
 * tools, resources, prompts, ping, plus session management.
 * @module dsh-sculta/tools-session
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { resolvePath, resolveWorkDir, toPathArray } from './runner.js'

const MAX_MCP_OUTPUT = 120_000

function truncate(text, limit = MAX_MCP_OUTPUT) {
  if (typeof text !== 'string') return text
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[... truncated ${text.length - limit} chars ...]`
}

/** One stdio JSON-RPC client bound to a spawned `sculta-mcp` process. */
class McpSession {
  constructor(runtime, { session, roots, logFile, workDir }) {
    this.runtime = runtime
    this.session = session
    this.roots = roots
    this.logFile = logFile
    this.workDir = workDir
    this.child = null
    this.nextId = 0
    this.pending = new Map()
    this.closed = false
    this.serverInfo = null
    this.notifications = []
  }

  async start() {
    const bin = await this.runtime.bin('sculta-mcp')
    const args = []
    for (const root of this.roots) args.push('--root', root)
    if (this.logFile) args.push('--log', this.logFile)
    this.child = spawn(bin, args, {
      cwd: this.workDir,
      env: { ...process.env, ...this.runtime.env() },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.runtime.trackChild(this.child)
    this.stderr = ''
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', (chunk) => {
      this.stderr += chunk
      if (this.stderr.length > 200_000) this.stderr = this.stderr.slice(-100_000)
    })
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (!line.trim()) return
      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.notifications.push({ kind: 'unparsed', line: truncate(line, 2000) })
        return
      }
      if (message && typeof message.id === 'number' && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (timer) clearTimeout(timer)
        if (message.error) reject(new Error(`${message.error.code ?? 'MCP error'}: ${message.error.message || JSON.stringify(message.error)}`))
        else resolve(message.result)
      } else {
        this.notifications.push(message)
        if (this.notifications.length > 100) this.notifications.shift()
      }
    })
    this.child.once('exit', (code, signal) => {
      this.closed = true
      const error = new Error(`sculta-mcp exited (code=${code}, signal=${signal})${this.stderr ? `: ${this.stderr.slice(-500)}` : ''}`)
      for (const { reject, timer } of this.pending.values()) {
        if (timer) clearTimeout(timer)
        reject(error)
      }
      this.pending.clear()
    })
    this.child.once('error', (error) => {
      this.closed = true
      for (const { reject, timer } of this.pending.values()) {
        if (timer) clearTimeout(timer)
        reject(error)
      }
      this.pending.clear()
    })

    const init = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'dsh-sculta', version: '0.1.0' },
    })
    this.serverInfo = init?.serverInfo || null
    this.notify('notifications/initialized', {})
    return init
  }

  notify(method, params) {
    if (this.closed || !this.child?.stdin?.writable) return
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    } catch { /* process closing */ }
  }

  request(method, params, { timeoutMs = 180000 } = {}) {
    if (this.closed) return Promise.reject(new Error('sculta-mcp session is closed'))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`sculta-mcp ${method} timed out after ${timeoutMs} ms`))
      }, timeoutMs) : undefined
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      } catch (error) {
        this.pending.delete(id)
        if (timer) clearTimeout(timer)
        reject(error)
      }
    })
  }

  async close() {
    if (this.closed || !this.child) return
    this.closed = true
    for (const { reject, timer } of this.pending.values()) {
      if (timer) clearTimeout(timer)
      reject(new Error('sculta-mcp session closed'))
    }
    this.pending.clear()
    try { this.child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

async function saveInlineImages(content, { workDir, session }) {
  if (!Array.isArray(content)) return []
  const saved = []
  let index = 0
  for (const block of content) {
    if (!block || block.type !== 'image' || typeof block.data !== 'string') continue
    const mime = typeof block.mimeType === 'string' ? block.mimeType : 'image/png'
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/svg+xml' ? 'svg' : 'png'
    const dir = path.join(workDir, '.sculta')
    await mkdir(dir, { recursive: true })
    const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`
    const file = path.join(dir, `mcp-${session.replace(/[^a-zA-Z0-9_-]/g, '_')}-${stamp}-${index}.${ext}`)
    await writeFile(file, Buffer.from(block.data, 'base64'))
    saved.push({ path: file, mimeType: mime, bytes: Buffer.byteLength(block.data, 'base64') })
    index++
  }
  return saved
}

async function normalizeToolResult(result, { workDir, session, timeoutMs }) {
  const content = Array.isArray(result?.content) ? result.content : []
  const texts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
    else if (block && block.type === 'resource' && typeof block.resource?.text === 'string') texts.push(block.resource.text)
  }
  const images = await saveInlineImages(content, { workDir, session, timeoutMs })
  const text = texts.join('\n')
  const value = {
    isError: Boolean(result?.isError),
    text: truncate(text),
    images,
  }
  if (result?.structuredContent !== undefined) value.structuredContent = result.structuredContent
  if (text && images.length > 0) {
    value.text = truncate(`${text}\n[inline images saved: ${images.map((img) => img.path).join(', ')}]`)
  } else if (!text && images.length > 0) {
    value.text = `[inline images saved: ${images.map((img) => img.path).join(', ')}]`
  }
  return value
}

function renderMcp(value) {
  if (!value || typeof value !== 'object') return String(value)
  const parts = []
  const action = value.action ? `sculta_mcp:${value.action}` : 'sculta_mcp'
  const status = value.ok === undefined ? '' : ` ok=${value.ok}${value.isError ? ' (tool error)' : ''}`
  parts.push(`${action}${status} [session=${value.session || 'default'}]`)
  if (value.text) parts.push(value.text.trimEnd())
  if (value.result !== undefined) parts.push(truncate(JSON.stringify(value.result, null, 2), 40_000))
  if (value.error) parts.push(`error: ${value.error}`)
  if (value.images?.length) {
    parts.push(`images:\n${value.images.map((img) => `- ${img.path} (${img.mimeType}, ${img.bytes} B)`).join('\n')}`)
  }
  return parts.join('\n')
}

/**
 * Register the `sculta_mcp` tool and return a disposer for its sessions.
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis context with `tools`
 * @param {ReturnType<import('./context.js').createRuntime>} runtime plugin runtime
 * @param {{ defineTool: Function }} dshTools injected defineTool implementation
 */
export function registerSessionTools(ctx, runtime, { defineTool }) {
  /** @type {Map<string, Promise<McpSession>>} */
  const sessions = new Map()

  function sessionKey(args, exec) {
    const name = typeof args.session === 'string' && args.session.trim() ? args.session.trim() : 'default'
    return name
  }

  async function openSession({ session, root, logFile, workDir, timeoutMs }) {
    if (sessions.has(session)) return sessions.get(session)
    const promise = (async () => {
      const roots = toPathArray(root).map((entry) => resolvePath(workDir, entry))
      const effectiveRoots = roots.length > 0
        ? roots
        : (runtime.config.mcpRoots.length > 0
            ? runtime.config.mcpRoots
            : [workDir])
      const log = typeof logFile === 'string' && logFile.trim()
        ? resolvePath(workDir, logFile.trim())
        : undefined
      const mcp = new McpSession(runtime, { session, roots: effectiveRoots, logFile: log, workDir })
      try {
        await mcp.start()
      } catch (error) {
        await mcp.close()
        throw error
      }
      return mcp
    })()
    sessions.set(session, promise)
    try {
      return await promise
    } catch (error) {
      sessions.delete(session)
      throw error
    }
  }

  async function getSession(args, exec, workDir) {
    const key = sessionKey(args, exec)
    const existing = sessions.get(key)
    if (existing) return { key, mcp: await existing }
    return { key, mcp: await openSession({ session: key, root: args.root, logFile: args.logFile, workDir, timeoutMs: args.timeoutMs }) }
  }

  async function closeSession(key) {
    const pending = sessions.get(key)
    sessions.delete(key)
    if (!pending) return false
    try {
      const mcp = await pending
      await mcp.close()
    } catch { /* open failed */ }
    return true
  }

  ctx.tools.register(defineTool({
    name: 'sculta_mcp',
    description:
      'Stateful Sculta MCP session (sculta-mcp stdio JSON-RPC): eval (transactional scripts with persistent scalars and out[] exports), inspect (scene invariants/CAD features/lint/topics), tx (checkpoint/rollback/undo/reset), export (path/paths/scene/view/size), plus raw MCP call, resources, prompts, ping, open/close. '
      + 'Sessions are kept alive per `session` name; files are confined to `root` (default: workdir).',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['eval', 'inspect', 'tx', 'export', 'call', 'list', 'resources', 'prompts', 'open', 'close', 'reset', 'ping'],
        description: 'MCP tool or protocol action.',
      },
      session: { type: 'string', description: 'Persistent session name (default "default").' },
      root: { type: 'array', items: { type: 'string' }, description: 'File-access root directories for this session (open).' },
      logFile: { type: 'string', description: 'Optional JSONL session journal path (--log).' },
      code: { type: 'string', description: 'Sculta script for action eval.' },
      strict: { type: 'boolean', description: 'Strict transactional evaluation for eval (default true upstream).' },
      out: { type: 'array', items: { type: 'string' }, description: 'Export/render paths for eval.' },
      part: { type: 'string', description: 'Part name for eval/inspect/export.' },
      scene: { type: 'boolean', description: 'Cover every named part for eval/export.' },
      size: { type: 'integer', description: 'PNG size for eval/export.' },
      view: { type: 'string', enum: ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'] },
      mode: { type: 'string', enum: ['shaded', 'section', 'wire', 'scale'] },
      inline: { type: 'boolean', description: 'Include inline PNG render replies (saved to .sculta/ when returned).' },
      topic: { type: 'string', description: 'Topic for inspect: deform, curves, uv, normals, remesh, scene, patterns, stdlib, limits.' },
      lint: { type: 'boolean', description: 'Run craftsmanship lint and contact graph (inspect).' },
      txAction: { type: 'string', enum: ['checkpoint', 'rollback', 'undo', 'reset'], description: 'Transaction action for action tx.' },
      tag: { type: 'string', description: 'Checkpoint tag for action tx.' },
      path: { type: 'string', description: 'Single export path for action export.' },
      paths: { type: 'array', items: { type: 'string' }, description: 'Multiple export paths for action export.' },
      toolName: { type: 'string', description: 'Raw MCP tool name for action call.' },
      toolArgs: { type: 'json', description: 'Raw MCP tool arguments object for action call.' },
      uri: { type: 'string', description: 'Resource URI for action resources (resources/read); omit to list.' },
      prompt: { type: 'string', description: 'Prompt name for action prompts (prompts/get); omit to list.' },
      promptArgs: { type: 'json', description: 'Prompt arguments object for prompts/get.' },
      workdir: { type: 'string', description: 'Working directory for relative paths.' },
      timeoutMs: { type: 'integer', description: 'Per-request timeout in milliseconds.' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: renderMcp(value) }],
    },
    async execute(args, exec) {
      const action = args.action
      const workDir = await resolveWorkDir(runtime.config, args)
      const timeoutMs = args.timeoutMs ?? runtime.config.commandTimeoutMs

      if (action === 'close' || action === 'reset') {
        const key = sessionKey(args, exec)
        const closed = await closeSession(key)
        if (action === 'reset' && args.root !== undefined) {
          const mcp = await openSession({ session: key, root: args.root, logFile: args.logFile, workDir, timeoutMs })
          return { ok: true, action, session: key, closed, serverInfo: mcp.serverInfo, text: `session reopened${closed ? ' (previous closed)' : ''}` }
        }
        return { ok: true, action, session: key, closed, text: closed ? 'session closed' : 'no open session' }
      }

      if (action === 'open') {
        const key = sessionKey(args, exec)
        if (sessions.has(key)) {
          const mcp = await sessions.get(key)
          return { ok: true, action, session: key, serverInfo: mcp.serverInfo, text: `session already open (roots: ${mcp.roots.join(', ')})` }
        }
        const mcp = await openSession({ session: key, root: args.root, logFile: args.logFile, workDir, timeoutMs })
        return { ok: true, action, session: key, serverInfo: mcp.serverInfo, text: `session opened (roots: ${mcp.roots.join(', ')})` }
      }

      let key
      let mcp
      try {
        const opened = await getSession(args, exec, workDir)
        key = opened.key
        mcp = opened.mcp

        if (action === 'ping') {
          await mcp.request('ping', {}, { timeoutMs })
          return { ok: true, action, session: key, text: 'pong' }
        }
        if (action === 'list') {
          const result = await mcp.request('tools/list', {}, { timeoutMs })
          const tools = Array.isArray(result?.tools)
            ? result.tools.map((tool) => ({
                name: tool.name,
                description: truncate(String(tool.description || ''), 1200),
              }))
            : []
          return { ok: true, action, session: key, result: { tools }, text: `tools: ${tools.map((tool) => tool.name).join(', ')}` }
        }
        if (action === 'resources') {
          if (typeof args.uri === 'string' && args.uri) {
            const result = await mcp.request('resources/read', { uri: args.uri }, { timeoutMs })
            const contents = result?.contents
            const text = Array.isArray(contents) ? contents.map((c) => c.text || c.blob || '').join('\n') : ''
            return { ok: true, action, session: key, result, text: truncate(text) }
          }
          const result = await mcp.request('resources/list', {}, { timeoutMs })
          return { ok: true, action, session: key, result, text: JSON.stringify(result, null, 2) }
        }
        if (action === 'prompts') {
          if (typeof args.prompt === 'string' && args.prompt) {
            const promptArguments = args.promptArgs && typeof args.promptArgs === 'object' ? args.promptArgs : {}
            const result = await mcp.request('prompts/get', { name: args.prompt, arguments: promptArguments }, { timeoutMs })
            return { ok: true, action, session: key, result, text: JSON.stringify(result, null, 2) }
          }
          const result = await mcp.request('prompts/list', {}, { timeoutMs })
          return { ok: true, action, session: key, result, text: JSON.stringify(result, null, 2) }
        }

        let toolName
        let toolArguments = {}
        if (action === 'eval') {
          toolName = 'eval'
          toolArguments = { code: args.code }
          if (args.strict !== undefined) toolArguments.strict = args.strict
          if (args.out !== undefined) toolArguments.out = toPathArray(args.out)
          if (args.part !== undefined) toolArguments.part = args.part
          if (args.scene !== undefined) toolArguments.scene = args.scene
          if (args.size !== undefined) toolArguments.size = args.size
          if (args.view !== undefined) toolArguments.view = args.view
          if (args.mode !== undefined) toolArguments.mode = args.mode
          if (args.inline !== undefined) toolArguments.inline = args.inline
          if (typeof toolArguments.code !== 'string' || !toolArguments.code) throw new Error('action eval requires "code"')
        } else if (action === 'inspect') {
          toolName = 'inspect'
          if (args.topic !== undefined) toolArguments.topic = args.topic
          if (args.part !== undefined) toolArguments.part = args.part
          if (args.lint !== undefined) toolArguments.lint = args.lint
        } else if (action === 'tx') {
          toolName = 'tx'
          if (!args.txAction) throw new Error('action tx requires "txAction" (checkpoint|rollback|undo|reset)')
          toolArguments.action = args.txAction
          if (args.tag !== undefined) toolArguments.tag = args.tag
        } else if (action === 'export') {
          toolName = 'export'
          if (args.path !== undefined) toolArguments.path = args.path
          if (args.paths !== undefined) toolArguments.paths = toPathArray(args.paths)
          if (args.part !== undefined) toolArguments.part = args.part
          if (args.scene !== undefined) toolArguments.scene = args.scene
          if (args.size !== undefined) toolArguments.size = args.size
          if (args.view !== undefined) toolArguments.view = args.view
          if (args.mode !== undefined) toolArguments.mode = args.mode
          if (args.inline !== undefined) toolArguments.inline = args.inline
        } else if (action === 'call') {
          if (typeof args.toolName !== 'string' || !args.toolName) throw new Error('action call requires "toolName"')
          toolName = args.toolName
          toolArguments = args.toolArgs && typeof args.toolArgs === 'object' && !Array.isArray(args.toolArgs) ? args.toolArgs : {}
        } else {
          throw new Error(`Unknown action: ${action}`)
        }

        const result = await mcp.request('tools/call', { name: toolName, arguments: toolArguments }, { timeoutMs })
        const normalized = await normalizeToolResult(result, { workDir, session: key })
        return {
          ok: !normalized.isError,
          action,
          session: key,
          tool: toolName,
          ...normalized,
          ...(mcp.notifications.length ? { notificationCount: mcp.notifications.length } : {}),
        }
      } catch (error) {
        return {
          ok: false,
          action,
          session: key || sessionKey(args, exec),
          error: String(error?.message || error),
          text: String(error?.message || error),
        }
      }
    },
  }))

  return {
    async dispose() {
      await Promise.all([...sessions.keys()].map((key) => closeSession(key)))
    },
  }
}
