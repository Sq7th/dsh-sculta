/**
 * Idempotent local deployment of the Sculta project for the dsh-sculta plugin.
 *
 * Deployment layout under `<scultaHome>` (default `$DSH_HOME/sculta` or `~/.dsh/sculta`):
 *   src/                     source checkout (clone of the upstream repository unless sourceDir is supplied)
 *   bin/                     sculta, sculta-mcp, sculta-server, sculta-cad, sculta-sheet, sculta-fem, sculta-print
 *   js/lib, js/wasm          JavaScript/WASM API copied from the build for stable imports
 *   python/sculta_api        typed Python API package
 *   wasm/sculta.wasm         WebAssembly core (also copied under js/wasm)
 *   manifest.json            deployment record (version, commit, binaries, checks)
 *
 * The module is used by the plugin at activation time and by `scripts/deploy.mjs`
 * (also wired to package `postinstall`/`prepare`) so installation completes the
 * deployment automatically.
 * @module dsh-sculta/deploy
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runProcess } from './runner.js'

/** Binaries required for every documented interface. */
export const CORE_BINARIES = ['sculta', 'sculta-mcp', 'sculta-server']
/** Companion binaries built from the same workspace (optional on download-only fallback). */
export const EXTRA_BINARIES = ['sculta-cad', 'sculta-sheet', 'sculta-fem', 'sculta-print']
/** All native executables the plugin can invoke. */
export const ALL_BINARIES = [...CORE_BINARIES, ...EXTRA_BINARIES]
/** Default upstream repository. */
export const DEFAULT_REPO_URL = 'https://github.com/wrong-nebula/sculta.git'
/** Default upstream ref deployed (the repository's main branch). */
export const DEFAULT_REF = 'main'

const CORE_CARGO_PACKAGES = ['sculta-cli', 'sculta-mcp', 'sculta-server']
const EXTRA_CARGO_PACKAGES = ['sculta-cad', 'sculta-sheet', 'sculta-fem', 'sculta-print']

const IS_WINDOWS = process.platform === 'win32'

/** Executable file name on the current platform. */
function targetBinaryName(name) {
  return IS_WINDOWS ? `${name}.exe` : name
}

/**
 * Resolve the installed path of a deployed binary, accounting for `.exe` on Windows.
 * Returns the expected path even when missing so callers can report it.
 * @param {string} binDir deployment bin directory
 * @param {string} name logical binary name (e.g. `sculta`)
 */
export function resolveBinaryPath(binDir, name) {
  const preferred = path.join(binDir, targetBinaryName(name))
  if (fs.existsSync(preferred)) return preferred
  const plain = path.join(binDir, name)
  if (plain !== preferred && fs.existsSync(plain)) return plain
  return preferred
}

/** In-process deployment promise so concurrent tool calls share one deployment. */
let inFlightDeployment = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Compute the directory layout of one deployment.
 * @param {object} [options] resolved plugin config or CLI options
 * @returns {{homeDir: string, srcDir: string, binDir: string, jsDir: string, wasmFile: string, pythonDir: string, manifestPath: string, lockPath: string, sourceDir: string | null}}
 */
export function resolveDeployment(options = {}) {
  const env = options.env ?? process.env
  const rawHome = options.homeDir || options.scultaHome || env.SCULTA_HOME
    || path.join(env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'sculta')
  const homeDir = path.resolve(rawHome)
  const rawSource = options.sourceDir ?? env.SCULTA_SOURCE_DIR ?? ''
  const sourceDir = rawSource ? path.resolve(rawSource) : null
  const srcDir = sourceDir || path.join(homeDir, 'src')
  return {
    homeDir,
    sourceDir,
    srcDir,
    binDir: path.join(homeDir, 'bin'),
    jsDir: path.join(homeDir, 'js'),
    wasmFile: path.join(homeDir, 'wasm', 'sculta.wasm'),
    pythonDir: path.join(homeDir, 'python'),
    manifestPath: path.join(homeDir, 'manifest.json'),
    lockPath: path.join(homeDir, '.deploy.lock'),
  }
}

/** Read the deployment manifest, returning null when missing or malformed. */
export async function readManifest(homeDir) {
  try {
    const raw = await fsp.readFile(path.join(homeDir, 'manifest.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function exists(filePath) {
  try {
    await fsp.access(filePath)
    return true
  } catch {
    return false
  }
}

async function fileSize(filePath) {
  try {
    return (await fsp.stat(filePath)).size
  } catch {
    return 0
  }
}

/**
 * Inspect the current deployment without changing disk state.
 * @param {object} [options] resolved plugin config or CLI options
 */
export async function deploymentStatus(options = {}) {
  const paths = resolveDeployment(options)
  const manifest = await readManifest(paths.homeDir)
  const binaries = {}
  const missing = []
  for (const name of ALL_BINARIES) {
    const binPath = resolveBinaryPath(paths.binDir, name)
    const present = await exists(binPath)
    binaries[name] = { path: binPath, present, bytes: present ? await fileSize(binPath) : 0 }
    if (!present) missing.push(name)
  }
  const corePresent = CORE_BINARIES.every((name) => binaries[name].present)
  const jsLib = path.join(paths.jsDir, 'lib', 'index.mjs')
  const jsWasm = path.join(paths.jsDir, 'wasm', 'sculta.wasm')
  const pythonPkg = path.join(paths.pythonDir, 'sculta_api', '__init__.py')
  const ready = Boolean(manifest) && corePresent && await exists(jsLib) && await exists(jsWasm)
  return {
    deployed: Boolean(manifest),
    ready,
    homeDir: paths.homeDir,
    sourceDir: paths.sourceDir,
    srcDir: paths.srcDir,
    binDir: paths.binDir,
    jsDir: paths.jsDir,
    wasmFile: paths.wasmFile,
    pythonDir: paths.pythonDir,
    manifestPath: paths.manifestPath,
    binaries,
    missing,
    corePresent,
    js: { lib: jsLib, wasm: jsWasm, available: await exists(jsLib) && await exists(jsWasm) },
    python: { package: pythonPkg, available: await exists(pythonPkg) },
    manifest,
  }
}

async function acquireLock(lockPath, { waitMs = 15 * 60 * 1000, staleMs = 60 * 60 * 1000 } = {}) {
  await fsp.mkdir(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const handle = await fsp.open(lockPath, 'wx')
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))
      await handle.close()
      return async () => {
        try { await fsp.rm(lockPath, { force: true }) } catch { /* lock already gone */ }
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        const st = await fsp.stat(lockPath)
        if (Date.now() - st.mtimeMs > staleMs) {
          await fsp.rm(lockPath, { force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() > deadline) {
        throw new Error(`Sculta deployment lock is busy: ${lockPath}`)
      }
      await sleep(1000)
    }
  }
}

async function copyFileExecutable(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  await fsp.copyFile(src, dest)
  await fsp.chmod(dest, 0o755)
}

async function copyDir(src, dest) {
  await fsp.rm(dest, { recursive: true, force: true })
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  await fsp.cp(src, dest, { recursive: true, force: true })
}

async function sha256(filePath) {
  const hash = createHash('sha256')
  const data = await fsp.readFile(filePath)
  hash.update(data)
  return hash.digest('hex')
}

function makeLogger(options) {
  if (typeof options.log === 'function') {
    return (message) => options.log(message)
  }
  const target = options.log || {}
  const info = typeof target.info === 'function' ? target.info.bind(target)
    : typeof target.log === 'function' ? target.log.bind(target)
      : null
  const warn = typeof target.warn === 'function' ? target.warn.bind(target) : info
  return (message, level = 'info') => {
    if (level === 'warn' && warn) warn(message)
    else if (info) info(message)
  }
}

async function commandWorks(command, args = ['--version']) {
  try {
    const result = await runProcess(command, args, { timeoutMs: 15000 })
    return result.exitCode === 0
  } catch {
    return false
  }
}

async function findSource(paths, options, log) {
  if (paths.sourceDir) {
    if (!await exists(path.join(paths.sourceDir, 'Cargo.toml'))) {
      throw new Error(`sourceDir is not a Sculta checkout (missing Cargo.toml): ${paths.sourceDir}`)
    }
    return paths.sourceDir
  }
  if (await exists(path.join(paths.srcDir, 'Cargo.toml'))) {
    return paths.srcDir
  }
  const repoUrl = options.repoUrl || process.env.SCULTA_REPO_URL || DEFAULT_REPO_URL
  const ref = options.ref || process.env.SCULTA_REF || DEFAULT_REF
  log(`cloning ${repoUrl} (${ref}) -> ${paths.srcDir}`)
  if (!await commandWorks('git')) {
    throw new Error('Cannot clone Sculta: git is not available and no sourceDir was configured')
  }
  // Clear a stale or interrupted checkout (no Cargo.toml) in the managed
  // deployment directory so git clone does not fail on a non-empty target.
  if (await exists(paths.srcDir)) {
    log(`removing incomplete source checkout at ${paths.srcDir}`, 'warn')
    await fsp.rm(paths.srcDir, { recursive: true, force: true })
  }
  await fsp.mkdir(path.dirname(paths.srcDir), { recursive: true })
  const tmpDir = `${paths.srcDir}.tmp-${process.pid}`
  await fsp.rm(tmpDir, { recursive: true, force: true })
  const result = await runProcess('git', ['clone', '--depth', '1', '--branch', ref, repoUrl, tmpDir], {
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.exitCode !== 0) {
    await fsp.rm(tmpDir, { recursive: true, force: true })
    throw new Error(`git clone failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`)
  }
  await fsp.rename(tmpDir, paths.srcDir)
  return paths.srcDir
}

async function detectVersion(srcDir) {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(srcDir, 'package.json'), 'utf8'))
    if (typeof pkg.version === 'string') return pkg.version
  } catch { /* fall through */ }
  try {
    const cargo = await fsp.readFile(path.join(srcDir, 'Cargo.toml'), 'utf8')
    const match = cargo.match(/^version\s*=\s*"([^"]+)"/m)
    if (match) return match[1]
  } catch { /* fall through */ }
  return 'unknown'
}

async function detectCommit(srcDir) {
  if (!await commandWorks('git', ['--version'])) return null
  const result = await runProcess('git', ['rev-parse', 'HEAD'], { cwd: srcDir, timeoutMs: 10000 })
  return result.exitCode === 0 ? result.stdout.trim() : null
}

async function buildNative(paths, srcDir, log, warnings) {
  const cargoOk = await commandWorks('cargo')
  if (!cargoOk) {
    log('cargo not found; falling back to published release binaries for sculta/sculta-mcp/sculta-server', 'warn')
    await downloadReleaseBinaries(paths, log, warnings)
    return
  }

  log(`building Sculta release binaries from ${srcDir}`)
  const core = await runProcess('cargo', [
    'build', '--locked', '--release',
    ...CORE_CARGO_PACKAGES.flatMap((pkg) => ['-p', pkg]),
  ], {
    cwd: srcDir,
    timeoutMs: 60 * 60 * 1000,
    onStderrLine: (line) => {
      if (/^\s*(Compiling|Finished|error)/.test(line)) log(`  ${line.trim()}`)
    },
  })
  if (core.exitCode !== 0) {
    throw new Error(`cargo build (core) failed with exit ${core.exitCode}\n${core.stderr.slice(-4000)}`)
  }
  for (const name of CORE_BINARIES) {
    const built = path.join(srcDir, 'target', 'release', targetBinaryName(name))
    if (!await exists(built)) throw new Error(`cargo build succeeded but ${built} is missing`)
    await copyFileExecutable(built, path.join(paths.binDir, targetBinaryName(name)))
  }

  const extra = await runProcess('cargo', [
    'build', '--locked', '--release',
    ...EXTRA_CARGO_PACKAGES.flatMap((pkg) => ['-p', pkg]),
  ], {
    cwd: srcDir,
    timeoutMs: 60 * 60 * 1000,
    onStderrLine: (line) => {
      if (/^\s*(Compiling|Finished|error)/.test(line)) log(`  ${line.trim()}`)
    },
  })
  if (extra.exitCode !== 0) {
    warnings.push(`optional companion build failed: ${extra.stderr.slice(-800)}`)
    log('optional companion binaries failed to build; copying any existing artifacts', 'warn')
  }
  for (const name of EXTRA_BINARIES) {
    const built = path.join(srcDir, 'target', 'release', targetBinaryName(name))
    if (await exists(built)) {
      await copyFileExecutable(built, path.join(paths.binDir, targetBinaryName(name)))
    } else if (extra.exitCode !== 0) {
      warnings.push(`${name} is unavailable`)
    }
  }
}

async function extractReleaseArchive(archivePath, destDir, names, platform) {
  if (platform === 'win32') {
    const escapedPath = archivePath.replace(/'/g, "''")
    const escapedDest = destDir.replace(/'/g, "''")
    const attempts = [
      ['tar', ['-xf', archivePath, '-C', destDir]],
      ['powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${escapedPath}' -DestinationPath '${escapedDest}' -Force`]],
    ]
    for (const [command, args] of attempts) {
      try {
        const result = await runProcess(command, args, { timeoutMs: 120000 })
        if (result.exitCode === 0) return
      } catch { /* try next extractor */ }
    }
    throw new Error(`failed to extract Windows archive ${archivePath}`)
  }
  const result = await runProcess('tar', ['-xzf', archivePath, '-C', destDir, ...names], { timeoutMs: 60000 })
  if (result.exitCode !== 0) {
    throw new Error(`failed to extract ${archivePath}: ${result.stderr || result.stdout}`)
  }
}

async function downloadReleaseBinaries(paths, log, warnings) {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const platform = process.platform
  let asset
  let serverAsset
  let names = ['sculta', 'sculta-mcp']
  let serverNames = ['sculta-server']
  if (platform === 'linux') {
    asset = `sculta-linux-${arch}-musl.tar.gz`
    serverAsset = `sculta-server-linux-${arch}-musl.tar.gz`
  } else if (platform === 'darwin') {
    asset = `sculta-macos-${arch}.tar.gz`
  } else if (platform === 'win32') {
    if (arch !== 'x86_64') {
      throw new Error(`No automatic release download for platform ${platform}/${arch}; install Rust and cargo, or configure sourceDir`)
    }
    asset = 'sculta-windows-x86_64.zip'
    serverAsset = 'sculta-server-windows-x86_64.zip'
    names = ['sculta.exe', 'sculta-mcp.exe']
    serverNames = ['sculta-server.exe']
  } else {
    throw new Error(`No automatic release download for platform ${platform}/${arch}; install Rust and cargo, or configure sourceDir`)
  }
  const ref = process.env.SCULTA_REF || DEFAULT_REF
  const base = /^v?\d/.test(ref) && ref !== 'main'
    ? `https://github.com/wrong-nebula/sculta/releases/download/${ref}`
    : 'https://github.com/wrong-nebula/sculta/releases/latest/download'
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sculta-dl-'))
  try {
    const download = async (name) => {
      const url = `${base}/${name}`
      log(`downloading ${url}`)
      const res = await fetch(url)
      if (!res.ok) throw new Error(`download failed ${res.status} ${res.statusText}: ${url}`)
      const target = path.join(tmp, name)
      await fsp.writeFile(target, Buffer.from(await res.arrayBuffer()))
      return target
    }
    const archive = await download(asset)
    await extractReleaseArchive(archive, tmp, names, platform)
    for (const name of names) {
      const src = path.join(tmp, name)
      if (!await exists(src)) throw new Error(`release archive is missing ${name}`)
      await copyFileExecutable(src, path.join(paths.binDir, name))
    }
    if (serverAsset) {
      try {
        const serverArchive = await download(serverAsset)
        const serverTmp = path.join(tmp, 'server')
        await fsp.mkdir(serverTmp, { recursive: true })
        await extractReleaseArchive(serverArchive, serverTmp, serverNames, platform)
        for (const name of serverNames) {
          const src = path.join(serverTmp, name)
          if (!await exists(src)) throw new Error(`release archive is missing ${name}`)
          await copyFileExecutable(src, path.join(paths.binDir, name))
        }
      } catch (error) {
        warnings.push(`sculta-server download failed: ${String(error.message || error)}`)
      }
    }
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true })
  }
}

async function prepareJavaScript(paths, srcDir, log, warnings) {
  const jsLibDir = path.join(paths.jsDir, 'lib')
  const jsWasmDir = path.join(paths.jsDir, 'wasm')
  if (srcDir && await exists(path.join(srcDir, 'lib', 'index.mjs'))) {
    await copyDir(path.join(srcDir, 'lib'), jsLibDir)
  }

  const trackedWasm = srcDir ? path.join(srcDir, 'wasm', 'sculta.wasm') : null
  const trackedExists = trackedWasm !== null && await exists(trackedWasm)
  let wasmSource = null
  let needsOptimize = false
  // The repository ships an optimized wasm/sculta.wasm; reuse it unless a
  // rebuild is explicitly requested, which keeps install-time deployment fast.
  if (trackedExists && process.env.SCULTA_REBUILD_WASM !== '1') {
    wasmSource = trackedWasm
  } else {
    const cargoOk = await commandWorks('cargo')
    if (cargoOk && srcDir) {
      const targets = await runProcess('rustup', ['target', 'list', '--installed'], { timeoutMs: 15000 })
      if (targets.exitCode === 0 && targets.stdout.includes('wasm32-unknown-unknown')) {
        log('building sculta.wasm from source')
        const wasmBuild = await runProcess('cargo', [
          'build', '--locked', '--profile', 'wasm-release',
          '--target', 'wasm32-unknown-unknown', '-p', 'sculta-wasm',
        ], {
          cwd: srcDir,
          timeoutMs: 30 * 60 * 1000,
          env: {
            RUSTFLAGS: `--remap-path-prefix=${os.homedir()}=/home -C target-feature=+simd128`,
          },
          onStderrLine: (line) => {
            if (/^\s*(Compiling|Finished|error)/.test(line)) log(`  ${line.trim()}`)
          },
        })
        if (wasmBuild.exitCode === 0) {
          wasmSource = path.join(srcDir, 'target', 'wasm32-unknown-unknown', 'wasm-release', 'sculta_wasm.wasm')
          needsOptimize = true
        } else {
          warnings.push(`wasm build failed: ${wasmBuild.stderr.slice(-500)}`)
        }
      }
    }
    if ((!wasmSource || !await exists(wasmSource)) && trackedExists) {
      wasmSource = trackedWasm
      needsOptimize = false
    }
  }

  if (!wasmSource || !await exists(wasmSource)) {
    const npmJs = await installNpmSculta(paths, log, warnings)
    if (npmJs) {
      await copyDir(path.join(npmJs, 'lib'), jsLibDir)
      const npmWasm = path.join(npmJs, 'wasm', 'sculta.wasm')
      if (await exists(npmWasm)) wasmSource = npmWasm
    }
  }

  if (wasmSource && await exists(wasmSource)) {
    await fsp.mkdir(jsWasmDir, { recursive: true })
    const destWasm = path.join(jsWasmDir, 'sculta.wasm')
    await fsp.copyFile(wasmSource, destWasm)
    // Shrink a freshly compiled module with wasm-opt when Binaryen is installed.
    if (needsOptimize && await commandWorks('wasm-opt', ['--version'])) {
      const optTmp = `${destWasm}.opt`
      try {
        const opt = await runProcess('wasm-opt', [
          '-Oz', '--enable-simd', '--enable-bulk-memory', '--enable-sign-ext',
          '--enable-mutable-globals', '--enable-nontrapping-float-to-int',
          destWasm, '-o', optTmp,
        ], { timeoutMs: 180000 })
        if (opt.exitCode === 0 && await exists(optTmp) && await fileSize(optTmp) > 100000) {
          await fsp.rename(optTmp, destWasm)
        } else {
          await fsp.rm(optTmp, { force: true })
        }
      } catch {
        await fsp.rm(optTmp, { force: true }).catch(() => {})
      }
    }
    await fsp.mkdir(path.dirname(paths.wasmFile), { recursive: true })
    await fsp.copyFile(destWasm, paths.wasmFile)
  } else {
    warnings.push('wasm/sculta.wasm is unavailable; JavaScript/WASM API will not work')
  }

  if (!await exists(path.join(jsLibDir, 'index.mjs'))) {
    warnings.push('JavaScript/WASM lib is unavailable; JavaScript API tool will not work')
  }
}

async function installNpmSculta(paths, log, warnings) {
  if (!await commandWorks('npm')) return null
  const npmDir = path.join(paths.homeDir, 'npm')
  log('installing sculta-3d from npm for the JavaScript/WASM API')
  const result = await runProcess('npm', ['install', '--prefix', npmDir, '--no-audit', '--no-fund', 'sculta-3d'], {
    timeoutMs: 5 * 60 * 1000,
  })
  if (result.exitCode !== 0) {
    warnings.push(`npm install sculta-3d failed: ${result.stderr.slice(-400)}`)
    return null
  }
  const pkgDir = path.join(npmDir, 'node_modules', 'sculta-3d')
  return await exists(pkgDir) ? pkgDir : null
}

async function preparePython(paths, srcDir, warnings) {
  if (!srcDir) return false
  const sourcePkg = path.join(srcDir, 'python', 'sculta_api')
  if (!await exists(path.join(sourcePkg, '__init__.py'))) {
    warnings.push('python/sculta_api is unavailable; Python API tool will not work')
    return false
  }
  await copyDir(sourcePkg, path.join(paths.pythonDir, 'sculta_api'))
  return true
}

async function verifyDeployment(paths, manifest, log, warnings) {
  const scultaBin = resolveBinaryPath(paths.binDir, 'sculta')
  const checks = { cli: false, eval: false, mcp: false, wasm: false, python: false }
  let cliVersion = null

  const version = await runProcess(scultaBin, ['--version'], { timeoutMs: 20000 })
  if (version.exitCode === 0) {
    checks.cli = true
    cliVersion = version.stdout.trim()
  } else {
    throw new Error(`sculta --version failed: ${version.stderr || version.stdout}`)
  }

  const evalSmoke = await runProcess(scultaBin, ['eval', '--strict', '-'], {
    input: 'p = box(1, 1, 1)\n',
    timeoutMs: 30000,
  })
  if (evalSmoke.exitCode === 0 && evalSmoke.stdout.includes('WT=ok')) {
    checks.eval = true
  } else {
    throw new Error(`sculta eval smoke test failed: ${evalSmoke.stderr || evalSmoke.stdout}`)
  }

  const mcpBin = resolveBinaryPath(paths.binDir, 'sculta-mcp')
  if (await exists(mcpBin)) {
    const init = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dsh-sculta-deploy', version: '0' } },
    })
    const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const mcp = await runProcess(mcpBin, [], { input: `${init}\n${list}\n`, timeoutMs: 30000 })
    if (mcp.exitCode === 0 && mcp.stdout.includes('"eval"') && mcp.stdout.includes('"export"')) {
      checks.mcp = true
    } else {
      warnings.push(`sculta-mcp smoke test failed: ${mcp.stderr || mcp.stdout}`)
    }
  }

  checks.wasm = await exists(path.join(paths.jsDir, 'lib', 'index.mjs'))
    && await exists(path.join(paths.jsDir, 'wasm', 'sculta.wasm'))
  checks.python = await exists(path.join(paths.pythonDir, 'sculta_api', '__init__.py'))

  manifest.checks = checks
  manifest.cliVersion = cliVersion
  return manifest
}

/**
 * Deploy Sculta (clone/build/install/verify). Idempotent: when a verified
 * deployment already exists and `force` is not set, returns the manifest.
 * @param {object} [options]
 * @param {string} [options.homeDir] override SCULTA_HOME
 * @param {string} [options.sourceDir] existing Sculta checkout to build from
 * @param {string} [options.repoUrl] git repository URL
 * @param {string} [options.ref] git branch/tag
 * @param {boolean} [options.force] rebuild and redeploy even when ready
 * @param {object | ((message: string, level?: string) => void)} [options.log] logger
 */
export async function deploySculta(options = {}) {
  if (inFlightDeployment && !options.force) return inFlightDeployment
  const run = deployScultaInternal(options)
  if (!options.force) {
    inFlightDeployment = run
    try {
      return await run
    } finally {
      inFlightDeployment = null
    }
  }
  return run
}

async function deployScultaInternal(options) {
  const paths = resolveDeployment(options)
  const log = makeLogger(options)
  const warnings = []

  await fsp.mkdir(paths.homeDir, { recursive: true })

  if (!options.force) {
    const current = await deploymentStatus(options)
    if (current.ready) {
      log(`Sculta deployment already ready at ${paths.homeDir} (${current.manifest?.cliVersion || 'deployed'})`)
      return current.manifest
    }
  }

  const releaseLock = await acquireLock(paths.lockPath)
  try {
    if (!options.force) {
      const current = await deploymentStatus(options)
      if (current.ready) return current.manifest
    }

    const srcDir = await findSource(paths, options, log)
    const version = await detectVersion(srcDir)
    const commit = await detectCommit(srcDir)
    await fsp.mkdir(paths.binDir, { recursive: true })

    await buildNative(paths, srcDir, log, warnings)
    await prepareJavaScript(paths, srcDir, log, warnings)
    await preparePython(paths, srcDir, warnings)

    const binaries = {}
    for (const name of ALL_BINARIES) {
      const binPath = resolveBinaryPath(paths.binDir, name)
      if (await exists(binPath)) {
        binaries[name] = {
          path: binPath,
          bytes: await fileSize(binPath),
          sha256: await sha256(binPath),
        }
      }
    }

    const manifest = {
      schema: 1,
      name: 'dsh-sculta-deployment',
      version,
      cliVersion: null,
      deployedAt: new Date().toISOString(),
      repoUrl: options.repoUrl || process.env.SCULTA_REPO_URL || DEFAULT_REPO_URL,
      ref: options.ref || process.env.SCULTA_REF || DEFAULT_REF,
      commit,
      sourceDir: srcDir,
      homeDir: paths.homeDir,
      binDir: paths.binDir,
      jsDir: paths.jsDir,
      wasmFile: paths.wasmFile,
      pythonDir: paths.pythonDir,
      binaries,
      wasm: await exists(path.join(paths.jsDir, 'wasm', 'sculta.wasm'))
        ? {
            path: path.join(paths.jsDir, 'wasm', 'sculta.wasm'),
            bytes: await fileSize(path.join(paths.jsDir, 'wasm', 'sculta.wasm')),
            sha256: await sha256(path.join(paths.jsDir, 'wasm', 'sculta.wasm')),
          }
        : null,
      warnings,
      checks: {},
    }

    await verifyDeployment(paths, manifest, log, warnings)
    manifest.warnings = warnings

    const tmpManifest = `${paths.manifestPath}.tmp-${process.pid}`
    await fsp.writeFile(tmpManifest, JSON.stringify(manifest, null, 2) + '\n')
    await fsp.rename(tmpManifest, paths.manifestPath)
    log(`Sculta ${version} deployed to ${paths.homeDir} (${manifest.cliVersion || 'unknown'})`)
    return manifest
  } finally {
    await releaseLock()
  }
}

/**
 * Ensure a deployment exists; used by the plugin before tool calls.
 * @param {object} options deploy options
 */
export async function ensureDeployment(options = {}) {
  const status = await deploymentStatus(options)
  if (status.ready) return status.manifest
  if (options.autoDeploy === false) {
    throw new Error(`Sculta is not deployed at ${status.homeDir}. Run \`dsh-sculta-deploy deploy\` or enable autoDeploy.`)
  }
  return deploySculta(options)
}

/**
 * Verify an existing deployment by running smoke checks, returning a report.
 * @param {object} [options]
 */
export async function verifyExisting(options = {}) {
  const paths = resolveDeployment(options)
  const manifest = await readManifest(paths.homeDir)
  const warnings = []
  const log = makeLogger(options)
  if (!manifest) {
    return { ok: false, error: 'not deployed', homeDir: paths.homeDir }
  }
  try {
    await verifyDeployment(paths, manifest, log, warnings)
    manifest.warnings = warnings
    await fsp.writeFile(paths.manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    return { ok: true, manifest, warnings }
  } catch (error) {
    return { ok: false, error: String(error?.message || error), manifest, warnings }
  }
}

/** Absolute path to this module's package root (for skills and assets). */
export function packageRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}
