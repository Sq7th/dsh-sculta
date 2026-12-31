/**
 * dsh-sculta — DeepSeek Harness (dsh) plugin for the Sculta 3D modeling engine.
 *
 * - On install (postinstall/prepare) and first activation (autoDeploy), the
 *   plugin deploys Sculta locally: clone/build/install/verify binaries, WASM,
 *   JavaScript API and Python API.
 * - Registers DSH tools covering every Sculta interface: native CLI, stateful
 *   MCP, HTTP server, JS/WASM API, Python API and companion executables.
 * - Registers bundled quick-call skills and a `/sculta` slash command.
 * @module dsh-sculta
 */

import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { createRuntime, resolveConfig } from './context.js'
import { DEFAULT_REF, DEFAULT_REPO_URL, deploymentStatus, verifyExisting } from './deploy.js'
import { renderProcessResult, runProcess, toLosslessJson } from './runner.js'
import { registerCliTools } from './tools-cli.js'
import { registerInterfaceTools } from './tools-interfaces.js'
import { registerSessionTools } from './tools-session.js'
import { registerSkills } from './skills.js'

/** Cordis plugin identity (matches package.json name and cordis.patch.yml id). */
export const name = 'dsh-sculta'

/** Services required before the plugin activates. */
export const inject = ['tools']

/**
 * Plugin configuration schema (validated by Schemastery).
 * Each field can be overridden in a profile's cordis.patch.yml under the `sculta` row.
 */
export const Config = Schema.object({
  autoDeploy: Schema.boolean().default(true),
  scultaHome: Schema.string().default(''),
  sourceDir: Schema.string().default(''),
  repoUrl: Schema.string().default(DEFAULT_REPO_URL),
  ref: Schema.string().default(DEFAULT_REF),
  workDir: Schema.string().default(''),
  pythonBin: Schema.string().default('python3'),
  serverBind: Schema.string().default('127.0.0.1'),
  serverPort: Schema.number().default(18790),
  commandTimeoutMs: Schema.number().default(120000),
  mcpRoots: Schema.array(Schema.string()).default([]),
})

function formatStatusText(status) {
  const m = status.manifest
  const lines = [
    `Sculta 部署状态: ${status.ready ? '就绪' : status.deployed ? '不完整' : '未部署'}`,
    `目录: ${status.homeDir}`,
  ]
  if (m) {
    lines.push(`版本: ${m.version} (${m.cliVersion || 'cli 未记录'})`)
    lines.push(`源码: ${m.sourceDir}${m.commit ? ` @ ${String(m.commit).slice(0, 12)}` : ''}`)
    if (m.checks) lines.push(`自检: ${Object.entries(m.checks).map(([k, v]) => `${k}=${v}`).join(', ')}`)
    if (Array.isArray(m.warnings) && m.warnings.length) lines.push(`警告:\n${m.warnings.map((w) => `- ${w}`).join('\n')}`)
  }
  if (status.missing?.length) lines.push(`缺失二进制: ${status.missing.join(', ')}`)
  lines.push(`二进制: ${Object.entries(status.binaries).map(([k, v]) => `${k}${v.present ? '' : '(缺)'}`).join(', ')}`)
  lines.push(`JS/WASM: ${status.js.available ? '可用' : '不可用'} | Python: ${status.python.available ? '可用' : '不可用'}`)
  return lines.join('\n')
}

async function runScultaCommand(runtime, rawInput) {
  const words = String(rawInput || '').trim().split(/\s+/).filter(Boolean)
  const sub = words[0] || 'status'
  if (sub === 'status') {
    const status = await deploymentStatus(runtime.deployOptions)
    return { kind: 'success', text: formatStatusText(status) }
  }
  if (sub === 'deploy') {
    try {
      const manifest = await runtime.deploy({ force: words.includes('--force') })
      return { kind: 'success', text: `Sculta 已部署: ${manifest.cliVersion || manifest.version}\n目录: ${manifest.homeDir}\n源码: ${manifest.sourceDir}` }
    } catch (error) {
      return { kind: 'error', text: `部署失败: ${error?.message || error}` }
    }
  }
  if (sub === 'verify') {
    const report = await verifyExisting(runtime.deployOptions)
    return report.ok
      ? { kind: 'success', text: `验证通过: ${JSON.stringify(report.manifest?.checks || {})}` }
      : { kind: 'error', text: `验证失败: ${report.error || 'unknown error'}` }
  }
  if (sub === 'doctor' || sub === 'spec') {
    try {
      const bin = await runtime.bin('sculta')
      const args = sub === 'doctor' ? ['doctor', '--json'] : ['spec', ...words.slice(1).flatMap((w) => (w.startsWith('--') ? [w] : ['--topic', w]))]
      const result = await runProcess(bin, args, { cwd: runtime.config.workDir, env: runtime.env(), timeoutMs: runtime.config.commandTimeoutMs })
      return result.exitCode === 0
        ? { kind: 'success', text: renderProcessResult({ ok: true, ...result }) }
        : { kind: 'error', text: renderProcessResult({ ok: false, ...result }) }
    } catch (error) {
      return { kind: 'error', text: String(error?.message || error) }
    }
  }
  return {
    kind: 'success',
    text: '用法: /sculta status | deploy [--force] | verify | doctor | spec [topic]',
  }
}

/**
 * Activate the plugin: start automatic deployment, register tools, skills and the slash command.
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis context
 * @param {Record<string, unknown>} config validated config
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config)
  const logger = {
    info: (message) => {
      try { ctx.logger?.info?.(message) } catch { /* logging is best effort */ }
    },
    warn: (message) => {
      try { ctx.logger?.warn?.(message) } catch { /* logging is best effort */ }
    },
  }
  const runtime = createRuntime(resolved, logger)
  const safeDefineTool = (options) => defineTool({
    ...options,
    async execute(args, exec) {
      return toLosslessJson(await options.execute(args, exec))
    },
  })

  registerCliTools(ctx, runtime, { defineTool: safeDefineTool })
  const sessionTools = registerSessionTools(ctx, runtime, { defineTool: safeDefineTool })
  const interfaceTools = registerInterfaceTools(ctx, runtime, { defineTool: safeDefineTool })

  ctx.effect(() => () => {
    void sessionTools.dispose()
    void interfaceTools.dispose()
    void runtime.dispose()
  })

  // Optional services: register skills and slash command when the composition provides them.
  ctx.inject(['skills'], (skillCtx) => {
    try {
      registerSkills(skillCtx, runtime)
    } catch (error) {
      logger.warn(`[dsh-sculta] failed to register skills: ${error?.message || error}`)
    }
  })
  ctx.inject(['commands'], (commandCtx) => {
    try {
      commandCtx.commands.register({
        name: 'sculta',
        description: 'Sculta 3D：查看部署状态/部署/验证/规范（status | deploy [--force] | verify | doctor | spec [topic]）',
        input: { hint: 'status | deploy | verify | doctor | spec [topic]' },
        handler: (invocation) => runScultaCommand(runtime, invocation?.rawInput),
      })
    } catch (error) {
      logger.warn(`[dsh-sculta] failed to register /sculta command: ${error?.message || error}`)
    }
  })
}
