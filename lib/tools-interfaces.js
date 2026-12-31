/**
 * DSH tools for the remaining Sculta interfaces:
 * - `sculta_http`: sculta-server lifecycle and full HTTP API (/health, /spec, /v1/eval, /v1/process)
 * - `sculta_js`: the JavaScript/WASM API (`sculta-3d`: evalPipe, exportMesh, renderPng, drawSvg, spec, session)
 * - `sculta_python`: the typed Python CAD API (`sculta_api`)
 * @module dsh-sculta/tools-interfaces
 */

import { spawn } from 'node:child_process'
import http from 'node:http'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  describeFiles,
  ensureParentDir,
  renderProcessResult,
  resolvePath,
  resolveWorkDir,
  runProcess,
} from './runner.js'

function truncate(text, limit = 60_000) {
  if (typeof text !== 'string') return text
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[... truncated ${text.length - limit} chars ...]`
}

function jsonOutput(name) {
  return {
    schema: { type: 'json' },
    render: (_args, value) => [{ type: 'text', text: renderInterfaceResult(value, name) }],
  }
}

function renderInterfaceResult(value, name) {
  if (!value || typeof value !== 'object') return String(value)
  const parts = [`${name}${value.ok === undefined ? '' : ` ok=${value.ok}`}`]
  if (value.action) parts.push(`action=${value.action}`)
  if (value.error) parts.push(`error: ${value.error}`)
  if (value.text) parts.push(truncate(String(value.text), 30_000))
  if (value.body !== undefined) parts.push(truncate(typeof value.body === 'string' ? value.body : JSON.stringify(value.body, null, 2), 30_000))
  if (value.result !== undefined) parts.push(truncate(JSON.stringify(value.result, null, 2), 30_000))
  if (value.stdout) parts.push(String(value.stdout).trimEnd())
  if (value.stderr) parts.push(`[stderr]\n${String(value.stderr).trimEnd()}`)
  if (Array.isArray(value.files) && value.files.length) {
    parts.push(`files:\n${value.files.map((f) => `- ${f.path}${f.bytes == null ? '' : ` (${f.bytes} B)`}`).join('\n')}`)
  }
  if (value.path) parts.push(`saved: ${value.path}${value.bytes ? ` (${value.bytes} B)` : ''}`)
  if (value.status) parts.push(`http_status=${value.status}`)
  return parts.join('\n')
}

// ── sculta_http ────────────────────────────────────────────────────────────

function httpRequest({ host, port, method, requestPath, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      method,
      path: requestPath,
      headers: headers || {},
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          buffer: Buffer.concat(chunks),
        })
      })
    })
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP request timed out after ${timeoutMs} ms`))
    })
    req.on('error', reject)
    if (body !== undefined && body !== null) req.write(body)
    req.end()
  })
}

function pickScultaHeaders(headers) {
  const out = {}
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase().startsWith('x-sculta-') || key.toLowerCase() === 'content-type') out[key] = value
  }
  return out
}

async function handleHttpResponse(response, { workDir, out, saveBase64 = false }) {
  const contentType = String(response.headers?.['content-type'] || '')
  const headers = pickScultaHeaders(response.headers)
  const value = {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    headers,
  }
  if (contentType.includes('application/json')) {
    try {
      value.body = JSON.parse(response.buffer.toString('utf8'))
    } catch {
      value.body = response.buffer.toString('utf8')
    }
    value.text = typeof value.body === 'object' ? JSON.stringify(value.body) : String(value.body)
    return value
  }
  if (contentType.startsWith('text/') || contentType.includes('svg')) {
    value.body = response.buffer.toString('utf8')
    value.text = value.body
    if (out) {
      const abs = resolvePath(workDir, out)
      await ensureParentDir(abs)
      await writeFile(abs, response.buffer)
      value.path = abs
      value.bytes = response.buffer.length
    }
    return value
  }
  value.contentType = contentType
  value.bytes = response.buffer.length
  if (out) {
    const abs = resolvePath(workDir, out)
    await ensureParentDir(abs)
    await writeFile(abs, response.buffer)
    value.path = abs
    value.text = `saved binary response (${response.buffer.length} bytes) to ${abs}`
  } else if (saveBase64 && response.buffer.length <= 128 * 1024) {
    value.base64 = response.buffer.toString('base64')
    value.text = `binary response (${response.buffer.length} bytes, base64 included)`
  } else {
    value.text = `binary response (${response.buffer.length} bytes); pass "out" to save it`
  }
  return value
}

/**
 * Register the HTTP, JS/WASM, and Python interface tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis context with `tools`
 * @param {ReturnType<import('./context.js').createRuntime>} runtime plugin runtime
 * @param {{ defineTool: Function }} dshTools injected defineTool implementation
 */
export function registerInterfaceTools(ctx, runtime, { defineTool }) {
  // ── sculta_http state ──────────────────────────────────────────────────
  const serverState = {
    child: null,
    bind: null,
    port: null,
    stderr: '',
    stdout: '',
    exited: false,
  }

  async function serverHealthy(bind, port, timeoutMs = 2000) {
    try {
      const res = await httpRequest({
        host: bind,
        port,
        method: 'GET',
        requestPath: '/health',
        timeoutMs,
      })
      if (res.status !== 200) return null
      try { return JSON.parse(res.buffer.toString('utf8')) } catch { return null }
    } catch {
      return null
    }
  }

  async function stopServer() {
    const child = serverState.child
    if (!child) return false
    serverState.child = null
    try { child.kill('SIGKILL') } catch { /* already gone */ }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
    return true
  }

  async function startServer({ bind, port, workers, workDir, timeoutMs }) {
    if (serverState.child && !serverState.exited && await serverHealthy(serverState.bind, serverState.port)) {
      const health = await serverHealthy(serverState.bind, serverState.port)
      return { started: false, bind: serverState.bind, port: serverState.port, health }
    }
    await stopServer()
    const effectiveBind = typeof bind === 'string' && bind ? bind : runtime.config.serverBind
    const requestedPort = Number.isFinite(port) ? Math.trunc(port) : runtime.config.serverPort
    const effectivePort = requestedPort > 0 ? requestedPort : runtime.config.serverPort || 18790
    const bin = await runtime.bin('sculta-server')
    const args = ['--bind', `${effectiveBind}:${effectivePort}`]
    if (Number.isFinite(workers) && workers > 0) args.push('--workers', String(Math.trunc(workers)))
    const child = spawn(bin, args, {
      cwd: workDir,
      env: { ...process.env, ...runtime.env() },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    serverState.child = child
    serverState.bind = effectiveBind
    serverState.port = effectivePort
    serverState.exited = false
    serverState.stderr = ''
    serverState.stdout = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => { serverState.stdout += chunk })
    child.stderr?.on('data', (chunk) => { serverState.stderr += chunk })
    child.once('exit', () => { serverState.exited = true })
    runtime.trackChild(child)
    const deadline = Date.now() + Math.min(Math.max(timeoutMs || 10000, 1000), 60000)
    for (;;) {
      const health = await serverHealthy(effectiveBind, effectivePort)
      if (health) {
        return { started: true, bind: effectiveBind, port: effectivePort, health }
      }
      if (serverState.exited || Date.now() > deadline) {
        await stopServer()
        throw new Error(`sculta-server failed to become healthy on ${effectiveBind}:${effectivePort}${serverState.stderr ? `: ${serverState.stderr.slice(-500)}` : ''}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

  ctx.tools.register(defineTool({
    name: 'sculta_http',
    description:
      'Start/stop the Sculta HTTP microservice (sculta-server) and call its full HTTP API: GET /health, GET /spec, POST /v1/eval (JSON/text/binary formats with X-Sculta telemetry headers), POST /v1/process (mesh cleanup/decimation/unit/axis), or any raw request. Binary replies are saved to `out` when given.',
    parameters: {
      action: {
        type: 'string',
        enum: ['start', 'stop', 'status', 'health', 'spec', 'request', 'eval', 'process'],
        description: 'Server action (default status).',
      },
      bind: { type: 'string', description: 'Bind host (default 127.0.0.1).' },
      port: { type: 'integer', description: 'Port (default configured serverPort 18790).' },
      workers: { type: 'integer', description: 'sculta-server worker count.' },
      method: { type: 'string', enum: ['GET', 'POST', 'HEAD'], description: 'HTTP method for action request.' },
      path: { type: 'string', description: 'Request path for action request (e.g. /health or /spec?topic=deform).' },
      body: { type: 'json', description: 'Request payload override for request/eval/process.' },
      query: { type: 'string', description: 'Query string for action spec (e.g. "topic=deform" or "gbnf=1").' },
      dialect: { type: 'string', enum: ['pipe', 'compact'], description: 'Spec dialect or eval dialect.' },
      topic: { type: 'string', description: 'Spec topic for action spec.' },
      gbnf: { type: 'boolean', description: 'Return GBNF grammar from /spec.' },
      code: { type: 'string', description: 'Sculta script for action eval.' },
      strict: { type: 'boolean', description: 'Strict mode for action eval.' },
      format: { type: 'string', description: 'Response format for /v1/eval: json, text, glb, obj, stl, 3mf, step, png, svg.' },
      size: { type: 'integer', description: 'Preview size for PNG output.' },
      part: { type: 'string', description: 'Part name for exported output.' },
      unit: { type: 'string', description: 'Model unit (m|cm|mm|um|in|ft).' },
      assets: { type: 'json', description: 'Map of asset key to base64 content for load() in /v1/eval.' },
      assetBase64: { type: 'string', description: 'Base64 asset for action process.' },
      inputFormat: { type: 'string', description: 'Input format for action process.' },
      outputFormat: { type: 'string', description: 'Output format for action process (default glb).' },
      yup: { type: 'boolean', description: 'Axis assumption for process.' },
      scale: { type: 'json', description: 'Uniform number or [sx,sy,sz] scale for process.' },
      centerZ0: { type: 'boolean', description: 'Center and place bottom at z=0 for process.' },
      decimate: { type: 'number', description: 'Decimation ratio for process.' },
      targetFaces: { type: 'integer', description: 'Target face count for process.' },
      out: { type: 'string', description: 'File path to save a binary/text response.' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: jsonOutput('sculta_http'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const action = args.action || 'status'
      const timeoutMs = args.timeoutMs ?? runtime.config.commandTimeoutMs
      try {
        if (action === 'stop') {
          const stopped = await stopServer()
          return { ok: true, action, stopped, text: stopped ? 'sculta-server stopped' : 'sculta-server was not running' }
        }
        if (action === 'status') {
          const running = Boolean(serverState.child) && !serverState.exited
          const health = running ? await serverHealthy(serverState.bind, serverState.port) : null
          return {
            ok: true,
            action,
            text: running ? `running on ${serverState.bind}:${serverState.port}` : 'stopped',
            running,
            bind: serverState.bind || runtime.config.serverBind,
            port: serverState.port || runtime.config.serverPort,
            health,
          }
        }

        const started = await startServer({
          bind: args.bind,
          port: args.port,
          workers: args.workers,
          workDir,
          timeoutMs: 15000,
        })
        const bind = started.bind
        const port = started.port

        if (action === 'start') {
          return { ok: true, action, started: started.started, bind, port, health: started.health, text: JSON.stringify(started.health) }
        }
        if (action === 'health') {
          const res = await httpRequest({ host: bind, port, method: 'GET', requestPath: '/health', timeoutMs })
          return { action, ...await handleHttpResponse(res, { workDir, out: args.out, saveBase64: true }) }
        }
        if (action === 'spec') {
          const params = new URLSearchParams()
          if (args.query) {
            const q = String(args.query).replace(/^\?/, '')
            for (const pair of q.split('&')) {
              if (!pair) continue
              const [k, v = ''] = pair.split('=')
              params.append(decodeURIComponent(k), decodeURIComponent(v))
            }
          }
          if (args.dialect) params.set('dialect', args.dialect)
          if (args.topic) params.set('topic', args.topic)
          if (args.gbnf) params.set('gbnf', '1')
          const qs = params.toString()
          const res = await httpRequest({
            host: bind,
            port,
            method: 'GET',
            requestPath: `/spec${qs ? `?${qs}` : ''}`,
            timeoutMs,
          })
          return { action, ...await handleHttpResponse(res, { workDir, out: args.out }) }
        }
        if (action === 'request') {
          if (typeof args.path !== 'string' || !args.path) throw new Error('action request requires "path"')
          const method = args.method || (args.body !== undefined ? 'POST' : 'GET')
          const headers = {}
          let payload
          if (args.body !== undefined) {
            headers['content-type'] = 'application/json'
            payload = JSON.stringify(args.body)
            headers['content-length'] = String(Buffer.byteLength(payload))
          }
          const res = await httpRequest({ host: bind, port, method, requestPath: args.path, headers, body: payload, timeoutMs })
          return { action, ...await handleHttpResponse(res, { workDir, out: args.out, saveBase64: true }) }
        }
        if (action === 'eval') {
          const payload = {
            ...(typeof args.body === 'object' && args.body !== null && !Array.isArray(args.body) ? args.body : {}),
          }
          if (payload.code === undefined) {
            if (typeof args.code !== 'string' || !args.code) throw new Error('action eval requires "code"')
            payload.code = args.code
          }
          if (args.strict !== undefined && payload.strict === undefined) payload.strict = args.strict
          if (args.dialect !== undefined && payload.dialect === undefined) payload.dialect = args.dialect
          if (args.format !== undefined && payload.format === undefined) payload.format = args.format
          if (args.size !== undefined && payload.size === undefined) payload.size = args.size
          if (args.part !== undefined && payload.part === undefined) payload.part = args.part
          if (args.unit !== undefined && payload.unit === undefined) payload.unit = args.unit
          if (args.assets !== undefined && payload.assets === undefined) payload.assets = args.assets
          const data = JSON.stringify(payload)
          const res = await httpRequest({
            host: bind,
            port,
            method: 'POST',
            requestPath: '/v1/eval',
            headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) },
            body: data,
            timeoutMs,
          })
          return { action, ...await handleHttpResponse(res, { workDir, out: args.out, saveBase64: true }) }
        }
        if (action === 'process') {
          const payload = {
            ...(typeof args.body === 'object' && args.body !== null && !Array.isArray(args.body) ? args.body : {}),
          }
          if (args.assetBase64 !== undefined && payload.asset_base64 === undefined) payload.asset_base64 = args.assetBase64
          if (args.inputFormat !== undefined && payload.input_format === undefined) payload.input_format = args.inputFormat
          if (args.outputFormat !== undefined && payload.output_format === undefined) payload.output_format = args.outputFormat
          if (args.size !== undefined && payload.size === undefined) payload.size = args.size
          if (args.yup !== undefined && payload.yup === undefined) payload.yup = args.yup
          if (args.scale !== undefined && payload.scale === undefined) payload.scale = args.scale
          if (args.centerZ0 !== undefined && payload.center_z0 === undefined) payload.center_z0 = args.centerZ0
          if (args.decimate !== undefined && payload.decimate === undefined) payload.decimate = args.decimate
          if (args.targetFaces !== undefined && payload.target_faces === undefined) payload.target_faces = args.targetFaces
          if (args.unit !== undefined && payload.unit === undefined) payload.unit = args.unit
          if (!payload.asset_base64) throw new Error('action process requires "assetBase64"')
          const data = JSON.stringify(payload)
          const res = await httpRequest({
            host: bind,
            port,
            method: 'POST',
            requestPath: '/v1/process',
            headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) },
            body: data,
            timeoutMs,
          })
          return { action, ...await handleHttpResponse(res, { workDir, out: args.out, saveBase64: true }) }
        }
        throw new Error(`Unknown action: ${action}`)
      } catch (error) {
        return { ok: false, action, error: String(error?.message || error) }
      }
    },
  }))

  // ── sculta_js ──────────────────────────────────────────────────────────
  let jsModulePromise = null
  async function loadJsApi() {
    await runtime.ensureReady()
    const libIndex = path.join(runtime.paths.jsDir, 'lib', 'index.mjs')
    const wasmPath = path.join(runtime.paths.jsDir, 'wasm', 'sculta.wasm')
    const fs = await import('node:fs/promises')
    try {
      await fs.access(libIndex)
      await fs.access(wasmPath)
    } catch {
      throw new Error(`JavaScript/WASM API is not deployed at ${runtime.paths.jsDir}. Run "dsh-sculta-deploy deploy --force".`)
    }
    if (!jsModulePromise) {
      jsModulePromise = import(pathToFileURL(libIndex).href)
    }
    return jsModulePromise
  }

  async function writeBytes(bytes, workDir, out) {
    if (!out) return null
    const abs = resolvePath(workDir, out)
    await ensureParentDir(abs)
    await writeFile(abs, bytes)
    return abs
  }

  ctx.tools.register(defineTool({
    name: 'sculta_js',
    description:
      'Call the Sculta JavaScript/WASM API (`sculta-3d`) directly: evalPipe, exportMesh, renderPng, drawSvg, getSpec, getSpecTopic, and stateful ScultaSession operations (eval, inspect, tx, setUnit, exportBytes, exportSceneBytes, exportViewPngBytes, invariants, free).',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['evalPipe', 'exportMesh', 'renderPng', 'drawSvg', 'spec', 'specTopic', 'session'],
        description: 'JavaScript/WASM API action.',
      },
      code: { type: 'string', description: 'Sculta script source.' },
      strict: { type: 'boolean', description: 'Strict evaluation (default true upstream).' },
      dialect: { type: 'string', enum: ['pipe', 'compact'] },
      unit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'] },
      format: { type: 'string', description: 'Export format for exportMesh: glb, step, stp, 3mf, stl, obj, svg, png.' },
      part: { type: 'string', description: 'Part name for export/render/draw.' },
      size: { type: 'integer', description: 'Render size for renderPng/exportMesh png.' },
      gbnf: { type: 'boolean', description: 'Return GBNF grammar for action spec.' },
      topic: { type: 'string', description: 'Topic for action specTopic.' },
      out: { type: 'string', description: 'Output file path for binary/text results.' },
      ops: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: 'Session operations for action session: eval(code,strict,dialect,unit), inspect, inspectPart(part), syncStatus, lint(profile,includeRawBox), tx(action,tag), setUnit(unit), insertAsset(name,assetBase64), exportBytes(format,part,size,view,out), exportSceneBytes(format,out), exportScenePngBytes(size,view,out), exportViewPngBytes(part,size,view,scene,transparent,labels,mode,out), markRendered, exportSceneSvg(out), invariants(part), features(part), free.',
      },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: jsonOutput('sculta_js'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      try {
        const api = await loadJsApi()
        const commonOpts = {}
        if (args.strict !== undefined) commonOpts.strict = args.strict
        if (args.dialect !== undefined) commonOpts.dialect = args.dialect
        if (args.unit !== undefined) commonOpts.unit = args.unit

        if (args.action === 'spec') {
          const specOpts = {}
          if (args.dialect) specOpts.dialect = args.dialect
          if (args.gbnf) specOpts.gbnf = true
          const text = await api.getSpec(specOpts)
          if (args.out) {
            const abs = resolvePath(workDir, args.out)
            await ensureParentDir(abs)
            await writeFile(abs, text)
            return { ok: true, action: args.action, path: abs, bytes: Buffer.byteLength(text), text }
          }
          return { ok: true, action: args.action, bytes: Buffer.byteLength(text), text: truncate(text, 80_000) }
        }
        if (args.action === 'specTopic') {
          if (!args.topic) throw new Error('action specTopic requires "topic"')
          const text = await api.getSpecTopic(args.topic)
          return { ok: true, action: args.action, text: truncate(text, 80_000) }
        }
        if (args.action === 'evalPipe') {
          if (typeof args.code !== 'string') throw new Error('action evalPipe requires "code"')
          const observation = await api.evalPipe(args.code, commonOpts)
          return { ok: Boolean(observation?.ok), action: args.action, result: observation, text: observation?.text || '' }
        }
        if (args.action === 'exportMesh') {
          if (typeof args.code !== 'string') throw new Error('action exportMesh requires "code"')
          const format = args.format || 'glb'
          const opts = { ...commonOpts }
          if (args.part !== undefined) opts.part = args.part
          if (args.size !== undefined) opts.size = args.size
          const bytes = await api.exportMesh(args.code, format, opts)
          const saved = await writeBytes(bytes, workDir, args.out)
          return {
            ok: true,
            action: args.action,
            format,
            bytes: bytes.length,
            ...(saved ? { path: saved, files: await describeFiles([saved], workDir) } : {}),
            text: `exportMesh ${format}: ${bytes.length} bytes${saved ? ` -> ${saved}` : ''}`,
          }
        }
        if (args.action === 'renderPng') {
          if (typeof args.code !== 'string') throw new Error('action renderPng requires "code"')
          const opts = { ...commonOpts }
          if (args.part !== undefined) opts.part = args.part
          const bytes = await api.renderPng(args.code, args.size ?? 512, opts)
          const saved = await writeBytes(bytes, workDir, args.out)
          return {
            ok: true,
            action: args.action,
            bytes: bytes.length,
            ...(saved ? { path: saved, files: await describeFiles([saved], workDir) } : {}),
            text: `renderPng: ${bytes.length} bytes${saved ? ` -> ${saved}` : ''}`,
          }
        }
        if (args.action === 'drawSvg') {
          if (typeof args.code !== 'string') throw new Error('action drawSvg requires "code"')
          const opts = { ...commonOpts }
          if (args.part !== undefined) opts.part = args.part
          const svg = await api.drawSvg(args.code, opts)
          const saved = await writeBytes(Buffer.from(svg, 'utf8'), workDir, args.out)
          return {
            ok: true,
            action: args.action,
            bytes: Buffer.byteLength(svg),
            ...(saved ? { path: saved, files: await describeFiles([saved], workDir) } : { text: truncate(svg, 30_000) }),
            ...(saved ? { text: `drawSvg: ${Buffer.byteLength(svg)} bytes -> ${saved}` } : {}),
          }
        }
        if (args.action === 'session') {
          if (!Array.isArray(args.ops) || args.ops.length === 0) throw new Error('action session requires non-empty "ops"')
          const engine = await api.loadSculta()
          const session = engine.createSession()
          const results = []
          let freed = false
          try {
            for (const rawOp of args.ops) {
              const op = rawOp && typeof rawOp === 'object' ? rawOp : {}
              const kind = op.op
              if (kind === 'eval') {
                const evalOpts = {}
                if (op.strict !== undefined) evalOpts.strict = op.strict
                if (op.dialect !== undefined) evalOpts.dialect = op.dialect
                if (op.unit !== undefined) evalOpts.unit = op.unit
                const obs = session.eval(String(op.code ?? ''), evalOpts)
                results.push({ op: kind, ok: Boolean(obs?.ok), text: obs?.text || '', observation: obs })
              } else if (kind === 'inspect') {
                const obs = session.inspect()
                results.push({ op: kind, ok: Boolean(obs?.ok), text: obs?.text || '', observation: obs })
              } else if (kind === 'inspectPart') {
                const text = session.inspectPart(String(op.part ?? ''))
                results.push({ op: kind, ok: true, text })
              } else if (kind === 'syncStatus') {
                results.push({ op: kind, ok: true, status: session.syncStatus() })
              } else if (kind === 'lint') {
                const lintOpts = {}
                if (op.profile !== undefined) lintOpts.profile = op.profile
                if (op.includeRawBox !== undefined) lintOpts.includeRawBox = op.includeRawBox
                results.push({ op: kind, ok: true, report: session.lint(lintOpts) })
              } else if (kind === 'tx') {
                const msg = session.tx(String(op.action || ''), op.tag)
                results.push({ op: kind, ok: true, message: msg })
              } else if (kind === 'setUnit') {
                const msg = session.setUnit(String(op.unit || ''))
                results.push({ op: kind, ok: true, message: msg })
              } else if (kind === 'insertAsset') {
                if (typeof op.assetBase64 !== 'string') throw new Error('insertAsset requires assetBase64')
                const msg = session.insertAsset(String(op.name ?? ''), Buffer.from(op.assetBase64, 'base64'))
                results.push({ op: kind, ok: true, message: msg })
              } else if (kind === 'exportBytes') {
                const format = String(op.format || 'glb')
                const exportOpts = {}
                if (op.part !== undefined) exportOpts.part = op.part
                if (op.size !== undefined) exportOpts.size = op.size
                if (op.view !== undefined) exportOpts.view = op.view
                const bytes = session.exportBytes(format, exportOpts)
                const saved = await writeBytes(bytes, workDir, op.out)
                results.push({ op: kind, ok: true, format, bytes: bytes.length, ...(saved ? { path: saved } : {}) })
              } else if (kind === 'exportSceneBytes') {
                const bytes = op.format ? session.exportSceneBytes(String(op.format)) : session.exportSceneBytes()
                const saved = await writeBytes(bytes, workDir, op.out)
                results.push({ op: kind, ok: true, bytes: bytes.length, ...(saved ? { path: saved } : {}) })
              } else if (kind === 'exportScenePngBytes') {
                const bytes = session.exportScenePngBytes(op.size, op.view)
                const saved = await writeBytes(bytes, workDir, op.out)
                results.push({ op: kind, ok: true, bytes: bytes.length, ...(saved ? { path: saved } : {}) })
              } else if (kind === 'exportViewPngBytes') {
                const viewOpts = {}
                if (op.part !== undefined) viewOpts.part = op.part
                if (op.size !== undefined) viewOpts.size = op.size
                if (op.view !== undefined) viewOpts.view = op.view
                if (op.transparent !== undefined) viewOpts.transparent = op.transparent
                if (op.labels !== undefined) viewOpts.labels = op.labels
                if (op.scene !== undefined) viewOpts.scene = op.scene
                if (op.mode !== undefined) viewOpts.mode = op.mode
                if (op.markRendered !== undefined) viewOpts.markRendered = op.markRendered
                const bytes = session.exportViewPngBytes(viewOpts)
                const saved = await writeBytes(bytes, workDir, op.out)
                results.push({ op: kind, ok: true, bytes: bytes.length, ...(saved ? { path: saved } : {}) })
              } else if (kind === 'markRendered') {
                session.markRendered()
                results.push({ op: kind, ok: true })
              } else if (kind === 'exportSceneSvg') {
                const svg = session.exportSceneSvg()
                const saved = await writeBytes(Buffer.from(svg, 'utf8'), workDir, op.out)
                results.push({ op: kind, ok: true, bytes: Buffer.byteLength(svg), ...(saved ? { path: saved } : {}) })
              } else if (kind === 'invariants') {
                results.push({ op: kind, ok: true, invariants: session.invariants(op.part) })
              } else if (kind === 'features') {
                results.push({ op: kind, ok: true, features: session.features(op.part) })
              } else if (kind === 'free') {
                session.free()
                freed = true
                results.push({ op: kind, ok: true })
              } else {
                results.push({ op: String(kind), ok: false, error: `unsupported session op: ${String(kind)}` })
              }
            }
          } finally {
            if (!freed) {
              try { session.free() } catch { /* already released */ }
            }
          }
          return {
            ok: results.every((r) => r.ok),
            action: args.action,
            results,
            text: results.map((r, i) => `#${i} ${r.op}: ${r.ok ? 'ok' : 'error'}${r.message ? ` ${r.message}` : ''}${r.text ? `\n${r.text}` : ''}${r.path ? `\n-> ${r.path}` : ''}`).join('\n'),
          }
        }
        throw new Error(`Unknown action: ${args.action}`)
      } catch (error) {
        return { ok: false, action: args.action, error: String(error?.message || error) }
      }
    },
  }))

  // ── sculta_python ──────────────────────────────────────────────────────
  const PY_VERIFY = `from sculta_api import box, cylinder, Assembly
p = box(40, 30, 6, unit="mm")
p = p.cut(cylinder(radius=3, height=10).translated(0, 0, 0), label="bore")
st = p.inspect()
assert st.watertight, "not watertight"
assert st.non_manifold_edges == 0, "non-manifold edges"
print("sculta_api ok", round(st.volume, 3), "genus", st.genus)
`

  ctx.tools.register(defineTool({
    name: 'sculta_python',
    description:
      'Run Python code against the typed Sculta Python CAD API (`sculta_api`: box/cylinder/cone/sphere/torus/prism/loft/revolve/... Shape ops cut/add/union/translate/rotate/scale, inspect/bores/volume/export_step/export_glb/export_stl, Assembly multi-part export). Put code in `code` or point `file` at a .py file; PYTHONPATH and SCULTA_BIN are configured automatically.',
    parameters: {
      action: { type: 'string', enum: ['run', 'verify', 'version'], description: 'run executes code/file; verify runs a built-in API smoke check; version prints Python and sculta_api location.' },
      code: { type: 'string', description: 'Python source passed on stdin (action run).' },
      file: { type: 'string', description: 'Python file path (action run).' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: renderProcessResult(value, 'sculta_python') }],
    },
    async execute(args, exec) {
      await runtime.ensureReady()
      const workDir = await resolveWorkDir(runtime.config, args)
      const action = args.action || 'run'
      const bin = runtime.config.pythonBin
      let cmdArgs
      let input
      if (action === 'run') {
        if (typeof args.code === 'string' && args.code.length > 0) {
          cmdArgs = ['-']
          input = args.code
        } else if (typeof args.file === 'string' && args.file.length > 0) {
          cmdArgs = [args.file]
        } else {
          return { ok: false, exitCode: null, stdout: '', stderr: '', error: 'action run requires "code" or "file"' }
        }
      } else if (action === 'verify') {
        cmdArgs = ['-']
        input = PY_VERIFY
      } else if (action === 'version') {
        cmdArgs = ['-c', 'import sys, sculta_api; print(sys.version.split()[0], sculta_api.__file__)']
      } else {
        return { ok: false, exitCode: null, stdout: '', stderr: '', error: `Unknown action: ${action}` }
      }
      try {
        const result = await runProcess(bin, cmdArgs, {
          input,
          cwd: workDir,
          timeoutMs: args.timeoutMs ?? runtime.config.commandTimeoutMs,
          signal: exec.signal,
          env: runtime.env(),
        })
        return {
          ok: result.exitCode === 0,
          action,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          stdout: result.stdout,
          stderr: result.stderr,
        }
      } catch (error) {
        return { ok: false, action, exitCode: null, stdout: '', stderr: '', error: String(error?.message || error) }
      }
    },
  }))

  return {
    async dispose() {
      await stopServer()
    },
  }
}
