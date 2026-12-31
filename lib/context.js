/**
 * Per-activation runtime state shared by all dsh-sculta tools: config
 * resolution, deployment readiness, child-process ownership and cleanup.
 * @module dsh-sculta/context
 */

import path from 'node:path'

import { deploySculta, deploymentStatus, ensureDeployment, resolveBinaryPath, resolveDeployment } from './deploy.js'

/** Read a config field that may be a Volatile reference or a plain value. */
function readField(config, key, fallback) {
  const value = config?.[key]
  if (value && typeof value === 'object' && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined || current === null || current === '' ? fallback : current
  }
  return value === undefined || value === null || value === '' ? fallback : value
}

/**
 * Normalize plugin config into plain resolved values.
 * @param {Record<string, unknown>} config raw Cordis config
 */
export function resolveConfig(config = {}) {
  const workDir = path.resolve(String(readField(config, 'workDir', process.cwd())))
  const serverPortRaw = Number(readField(config, 'serverPort', 18790))
  const timeoutRaw = Number(readField(config, 'commandTimeoutMs', 120000))
  const rootsRaw = readField(config, 'mcpRoots', [])
  const mcpRoots = Array.isArray(rootsRaw) ? rootsRaw.map(String).filter(Boolean) : []
  return {
    autoDeploy: readField(config, 'autoDeploy', true) !== false,
    scultaHome: String(readField(config, 'scultaHome', '')),
    sourceDir: String(readField(config, 'sourceDir', '')),
    repoUrl: String(readField(config, 'repoUrl', 'https://github.com/wrong-nebula/sculta.git')),
    ref: String(readField(config, 'ref', 'main')),
    workDir,
    pythonBin: String(readField(config, 'pythonBin', process.platform === 'win32' ? 'python' : 'python3')),
    serverBind: String(readField(config, 'serverBind', '127.0.0.1')),
    serverPort: Number.isFinite(serverPortRaw) && serverPortRaw >= 0 ? Math.trunc(serverPortRaw) : 18790,
    commandTimeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.trunc(timeoutRaw) : 120000,
    mcpRoots,
  }
}

/**
 * Create the shared runtime for one plugin activation.
 * @param {ReturnType<typeof resolveConfig>} config resolved config
 * @param {{ info?: (message: string) => void, warn?: (message: string) => void }} [logger]
 */
export function createRuntime(config, logger = {}) {
  const paths = resolveDeployment({
    homeDir: config.scultaHome || undefined,
    sourceDir: config.sourceDir || undefined,
    repoUrl: config.repoUrl,
    ref: config.ref,
  })
  const log = (message, level = 'info') => {
    const fn = level === 'warn' ? (logger.warn || logger.info) : logger.info
    try { fn?.(`[dsh-sculta] ${message}`) } catch { /* logging must never break tools */ }
  }

  const deployOptions = {
    homeDir: config.scultaHome || undefined,
    sourceDir: config.sourceDir || undefined,
    repoUrl: config.repoUrl,
    ref: config.ref,
    log,
  }

  /** Children owned by runtime services (MCP sessions, HTTP server). */
  const children = new Set()

  let deploymentPromise = null
  let deploymentError = null

  function startDeployment({ force = false } = {}) {
    if (deploymentPromise && !force) return deploymentPromise
    deploymentError = null
    deploymentPromise = (async () => {
      if (!config.autoDeploy && !force) {
        const status = await deploymentStatus(deployOptions)
        if (!status.ready) {
          throw new Error(
            `Sculta is not deployed at ${status.homeDir}. Run "dsh-sculta-deploy deploy" or enable autoDeploy.`,
          )
        }
        return status.manifest
      }
      return force ? deploySculta({ ...deployOptions, force: true }) : ensureDeployment(deployOptions)
    })().catch((error) => {
      deploymentError = error
      log(`deployment failed: ${error?.message || error}`, 'warn')
      throw error
    })
    return deploymentPromise
  }

  if (config.autoDeploy) {
    // Kick off installation-time deployment once on plugin activation; tools await it.
    startDeployment().catch(() => {})
  }

  return {
    config,
    paths,
    log,
    deployOptions,
    deploy: startDeployment,
    get deploymentError() { return deploymentError },
    /** Wait for the deployment and return its manifest. */
    async ensureReady() {
      if (deploymentError) throw deploymentError
      const manifest = await startDeployment()
      if (!manifest) throw new Error('Sculta deployment is unavailable')
      return manifest
    },
    /** Wait for the deployment and return the absolute path of one binary. */
    async bin(name) {
      await this.ensureReady()
      const binPath = resolveBinaryPath(paths.binDir, name)
      const fs = await import('node:fs/promises')
      try {
        await fs.access(binPath)
      } catch {
        throw new Error(`Sculta binary "${name}" is not installed at ${binPath}. Run "dsh-sculta-deploy deploy --force".`)
      }
      return binPath
    },
    /** Environment overrides for Sculta child processes. */
    env() {
      const binDir = paths.binDir
      const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'PATH'
      const pathEnv = process.env[pathKey] || ''
      const env = {
        [pathKey]: `${binDir}${path.delimiter}${pathEnv}`,
        SCULTA_HOME: paths.homeDir,
        SCULTA_BIN: resolveBinaryPath(binDir, 'sculta'),
      }
      const pythonPkgRoot = paths.pythonDir
      env.PYTHONPATH = process.env.PYTHONPATH
        ? `${pythonPkgRoot}${path.delimiter}${process.env.PYTHONPATH}`
        : pythonPkgRoot
      return env
    },
    /** Register a child process for teardown. */
    trackChild(child) {
      if (!child) return
      children.add(child)
      const forget = () => children.delete(child)
      child.once?.('exit', forget)
      child.once?.('error', forget)
    },
    /** Kill all owned child processes and closes resources. */
    async dispose() {
      for (const child of [...children]) {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        children.delete(child)
      }
    },
  }
}
