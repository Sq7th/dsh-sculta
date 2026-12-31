/**
 * DSH tools wrapping the Sculta native CLI and companion binaries.
 * Every documented `sculta` subcommand and flag is reachable here or through
 * the raw `sculta_cli` / `sculta_ext` passthrough tools.
 * @module dsh-sculta/tools-cli
 */

import path from 'node:path'

import {
  describeFiles,
  ensureParentDir,
  renderProcessResult,
  resolvePath,
  resolveWorkDir,
  runProcess,
  toPathArray,
} from './runner.js'
import { deploymentStatus, readManifest, verifyExisting } from './deploy.js'

/** Shared parameter schema for script-taking subcommands. */
const SCRIPT_PARAMS = {
  code: { type: 'string', description: 'Sculta-Pipe (or compact) script source, passed on stdin.' },
  file: { type: 'string', description: 'Path to a .sculta script file (relative to workdir). Omit when code is set.' },
  dialect: { type: 'string', enum: ['pipe', 'compact'], description: 'Script dialect (default pipe).' },
  unit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'], description: 'Model unit declared before evaluating.' },
  strict: { type: 'boolean', description: 'true enforces --strict (default), false disables it with --no-strict.' },
  critique: { type: 'boolean', description: 'Append deterministic craftsmanship lint and assembly contact checks.' },
  profile: { type: 'string', enum: ['general', 'mechanical', 'print', 'visual'], description: 'Lint threshold profile.' },
  scene: { type: 'boolean', description: 'Export/render/draw ALL named parts together.' },
  view: { type: 'string', enum: ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'], description: 'Preview camera view.' },
  size: { type: 'integer', description: 'PNG preview dimension in pixels.' },
  mode: { type: 'string', enum: ['shaded', 'section', 'wire', 'scale'], description: 'Preview render mode.' },
  aa: { type: 'boolean', description: 'Enable 2x supersampled antialiasing for PNG previews.' },
  callouts: { type: 'boolean', description: 'Add bore/bolt-circle callouts to SVG blueprints.' },
  fit: { type: 'array', items: { type: 'string' }, description: 'Fit designations for blueprint callouts (e.g. "H7" or "20=H7").' },
  pivot: { type: 'string', enum: ['origin', 'center', 'base'], description: 'glTF node pivot mode.' },
  smooth: { type: 'number', description: 'Default auto-smooth angle in degrees.' },
  chordTol: { type: 'number', description: 'Max radial chord error for circular features.' },
  noFs: { type: 'boolean', description: 'Disable host filesystem imports (--no-fs).' },
  allowImportDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories allowed for load()/import().' },
  rawBox: { type: 'boolean', description: 'Disable automatic box dimension normalisation (--raw-box).' },
  contactTolerance: { type: 'number', description: 'Absolute NEAR_GAP contact tolerance.' },
  reportDisjoint: { type: 'boolean', description: 'List every separate pair and its distance.' },
  json: { type: 'boolean', description: 'Request machine-readable JSON output from the CLI.' },
  extraArgs: { type: 'array', items: { type: 'string' }, description: 'Additional raw CLI arguments appended verbatim.' },
  workdir: { type: 'string', description: 'Working directory for relative paths (defaults to configured workDir).' },
  timeoutMs: { type: 'integer', description: 'Process timeout in milliseconds.' },
}

const SCRIPT_OUTPUT_PARAMS = {
  out: { type: 'array', items: { type: 'string' }, description: 'Export outputs (.glb, .step, .3mf, .stl, .obj, .blend, .png). Repeat or provide several.' },
  render: { type: 'string', description: 'PNG preview path to render alongside the command.' },
  draw: { type: 'string', description: 'SVG blueprint path to draw alongside the command.' },
}

function pushValue(cmd, flag, value) {
  if (value !== undefined && value !== null && value !== '') cmd.push(flag, String(value))
}

function addCommonFlags(cmd, args, { withOutputs = true } = {}) {
  pushValue(cmd, '--dialect', args.dialect)
  pushValue(cmd, '--unit', args.unit)
  pushValue(cmd, '--chord-tol', args.chordTol)
  if (args.strict === true) cmd.push('--strict')
  else if (args.strict === false) cmd.push('--no-strict')
  if (args.noFs) cmd.push('--no-fs')
  for (const dir of toPathArray(args.allowImportDirs)) cmd.push('--allow-import-dir', dir)
  if (args.json) cmd.push('--json')
  if (args.critique) cmd.push('--critique')
  pushValue(cmd, '--profile', args.profile)
  if (args.rawBox) cmd.push('--raw-box')
  pushValue(cmd, '--contact-tolerance', args.contactTolerance)
  if (args.reportDisjoint) cmd.push('--report-disjoint')
  if (args.scene) cmd.push('--scene')
  pushValue(cmd, '--pivot', args.pivot)
  pushValue(cmd, '--smooth', args.smooth)
  if (withOutputs) {
    for (const out of toPathArray(args.out)) cmd.push('--out', out)
    pushValue(cmd, '--render', args.render)
    pushValue(cmd, '--draw', args.draw)
  }
  if (args.callouts) cmd.push('--callouts')
  for (const fit of toPathArray(args.fit)) cmd.push('--fit', fit)
  pushValue(cmd, '--size', args.size)
  pushValue(cmd, '--view', args.view)
  pushValue(cmd, '--mode', args.mode)
  if (args.aa) cmd.push('--aa')
  if (Array.isArray(args.extraArgs)) cmd.push(...args.extraArgs.map(String))
}

async function prepareOutputs(workDir, outputPaths) {
  for (const raw of toPathArray(outputPaths)) {
    if (!raw || raw.startsWith('-')) continue
    await ensureParentDir(resolvePath(workDir, raw))
  }
}

function outputsOf(args, extra = []) {
  return [
    ...toPathArray(args.out),
    ...(typeof args.render === 'string' ? [args.render] : []),
    ...(typeof args.draw === 'string' ? [args.draw] : []),
    ...extra,
  ]
}

async function runSculta(runtime, args, cmdArgs, {
  input,
  workDir,
  outputs = [],
  binary = 'sculta',
  signal,
} = {}) {
  const binPath = await runtime.bin(binary)
  await prepareOutputs(workDir, outputs)
  const result = await runProcess(binPath, cmdArgs, {
    input,
    cwd: workDir,
    timeoutMs: args.timeoutMs ?? runtime.config.commandTimeoutMs,
    signal,
    env: runtime.env(),
  })
  const value = {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    stdout: result.stdout,
    stderr: result.stderr,
    files: await describeFiles(outputs, workDir),
  }
  if (args.json && result.stdout.trim()) {
    try {
      value.json = JSON.parse(result.stdout)
    } catch {
      value.jsonParseError = 'stdout was not valid JSON'
    }
  }
  return value
}

function resolveScriptInput(args) {
  if (typeof args.code === 'string' && args.code.length > 0) {
    return { inputSpec: '-', input: args.code }
  }
  if (typeof args.file === 'string' && args.file.length > 0) {
    return { inputSpec: args.file, input: undefined }
  }
  throw new Error('Provide either "code" (Sculta script text) or "file" (path to a .sculta script).')
}

function textOutput(name) {
  return {
    schema: { type: 'json' },
    render: (_args, value) => [{ type: 'text', text: renderProcessResult(value, name) }],
  }
}

/**
 * Register CLI-backed Sculta tools on the DSH tools registry.
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis context with `tools`
 * @param {ReturnType<import('./context.js').createRuntime>} runtime plugin runtime
 * @param {{ defineTool: Function }} dshTools injected defineTool implementation
 */
export function registerCliTools(ctx, runtime, { defineTool }) {
  ctx.tools.register(defineTool({
    name: 'sculta_eval',
    description:
      'Evaluate a Sculta-Pipe 3D modeling script, verify watertight invariants, and optionally export/render/draw in one call. '
      + 'Supports every `sculta eval` flag (dialect, unit, strict, critique, profile, scene, out, render, draw, view, size, mode, aa, callouts, fit, pivot, smooth, chord-tol, no-fs, contact tolerance, JSON).',
    parameters: {
      ...SCRIPT_PARAMS,
      ...SCRIPT_OUTPUT_PARAMS,
    },
    output: textOutput('sculta_eval'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const { inputSpec, input } = resolveScriptInput(args)
      const cmd = ['eval']
      addCommonFlags(cmd, args)
      cmd.push(inputSpec)
      return runSculta(runtime, args, cmd, { input, workDir, outputs: outputsOf(args), signal: exec.signal })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_lint',
    description:
      'Run Sculta deterministic Layer A craftsmanship lint and pairwise assembly contact checks on a script, with optional exports. '
      + 'Supports every `sculta lint` flag.',
    parameters: {
      ...SCRIPT_PARAMS,
      ...SCRIPT_OUTPUT_PARAMS,
    },
    output: textOutput('sculta_lint'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const { inputSpec, input } = resolveScriptInput(args)
      const cmd = ['lint']
      addCommonFlags(cmd, args)
      cmd.push(inputSpec)
      return runSculta(runtime, args, cmd, { input, workDir, outputs: outputsOf(args), signal: exec.signal })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_render',
    description:
      'Render a zero-GPU studio PNG preview of a Sculta script (`sculta render`). Supports view, size, mode, aa, scene, camera file, style flags and extraArgs.',
    parameters: {
      ...SCRIPT_PARAMS,
      out: { type: 'string', required: true, description: 'Output PNG path (or .jpg when built with JPEG).' },
      camera: { type: 'string', description: 'Path to a JSON camera frame (eye, target, up, width, height, ortho_height or fov_y_degrees).' },
    },
    output: textOutput('sculta_render'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const { inputSpec, input } = resolveScriptInput(args)
      const cmd = ['render']
      const { camera, ...rest } = args
      addCommonFlags(cmd, rest)
      pushValue(cmd, '--camera', camera)
      cmd.push(inputSpec)
      return runSculta(runtime, args, cmd, {
        input,
        workDir,
        outputs: [args.out],
        signal: exec.signal,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_draw',
    description:
      'Generate a 3-view orthographic SVG engineering drawing of a Sculta script (`sculta draw`), with optional callouts, fit designations and preview render.',
    parameters: {
      ...SCRIPT_PARAMS,
      out: { type: 'string', required: true, description: 'Output SVG blueprint path.' },
      render: { type: 'string', description: 'Optional PNG preview path rendered alongside the drawing.' },
    },
    output: textOutput('sculta_draw'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const { inputSpec, input } = resolveScriptInput(args)
      const cmd = ['draw']
      addCommonFlags(cmd, args)
      cmd.push(inputSpec)
      return runSculta(runtime, args, cmd, {
        input,
        workDir,
        outputs: [args.out, ...(args.render ? [args.render] : [])],
        signal: exec.signal,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_inspect',
    description:
      'Inspect invariants and features of an existing 3D/2D file (.glb, .gltf, .obj, .stl, .3mf, .ply, .off, .usd*, .dae, .amf, .x3d, .wrl, .fbx, .vox, .dxf, .svg) using `sculta inspect`.',
    parameters: {
      file: { type: 'string', required: true, description: 'Input file path relative to workdir.' },
      unit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'], description: 'Unit override for measurement output.' },
      yup: { type: 'boolean', description: 'true forces Y-up interpretation, false forces Z-up.' },
      json: { type: 'boolean', description: 'Return JSON output.' },
      extraArgs: { type: 'array', items: { type: 'string' }, description: 'Additional raw CLI arguments.' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: textOutput('sculta_inspect'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const cmd = ['inspect']
      pushValue(cmd, '--unit', args.unit)
      if (args.yup === true) cmd.push('--yup')
      else if (args.yup === false) cmd.push('--no-yup')
      if (args.json) cmd.push('--json')
      if (Array.isArray(args.extraArgs)) cmd.push(...args.extraArgs.map(String))
      cmd.push(args.file)
      return runSculta(runtime, args, cmd, { workDir, signal: exec.signal })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_convert',
    description:
      'Convert 3D/2D assets and .sculta scripts across 20 formats with units, axis conversion, merge, repair, ASCII/binary, extrude, section, voxelization, pivot, smoothing and preview options (`sculta convert`; STEP input is routed to `sculta-cad convert`).',
    parameters: {
      input: { type: 'string', required: true, description: 'Input file (.sculta scripts supported; .step/.stp routed to sculta-cad).' },
      output: { type: 'string', description: 'Single output path (positional).' },
      out: { type: 'array', items: { type: 'string' }, description: 'One or more output paths, passed as -o a,b,c for multi-output conversion.' },
      from: { type: 'string', description: 'Explicit input format override.' },
      to: { type: 'string', description: 'Explicit output format override.' },
      dialect: { type: 'string', enum: ['pipe', 'compact'], description: 'Script dialect for .sculta input.' },
      fromUnit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'] },
      toUnit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'] },
      unit: { type: 'string', enum: ['m', 'cm', 'mm', 'um', 'in', 'ft'], description: 'Alias for target unit (--unit).' },
      fromUp: { type: 'string', enum: ['auto', 'y', 'z'] },
      toUp: { type: 'string', enum: ['auto', 'y', 'z'] },
      merge: { type: 'boolean' },
      repair: { type: 'boolean' },
      ascii: { type: 'boolean' },
      binary: { type: 'boolean' },
      extrude: { type: 'number', description: 'Extrusion depth for 2D DXF/SVG imports.' },
      section: { type: 'number', description: 'Section elevation Z for 2D output.' },
      voxelRes: { type: 'integer', description: 'Voxel resolution (4..128) for .vox export.' },
      pivot: { type: 'string', enum: ['origin', 'center', 'base'] },
      smooth: { type: 'number' },
      size: { type: 'integer' },
      view: { type: 'string', enum: ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'] },
      json: { type: 'boolean' },
      extraArgs: { type: 'array', items: { type: 'string' } },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: textOutput('sculta_convert'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const isStep = /\.(step|stp)$/i.test(args.input) || String(args.from || '').toLowerCase() === 'step'
      const binary = isStep ? 'sculta-cad' : 'sculta'
      const cmd = ['convert']
      pushValue(cmd, '--from', args.from)
      pushValue(cmd, '--to', args.to)
      pushValue(cmd, '--dialect', args.dialect)
      pushValue(cmd, '--from-unit', args.fromUnit)
      if (args.toUnit) cmd.push('--to-unit', args.toUnit)
      else if (args.unit) cmd.push('--unit', args.unit)
      pushValue(cmd, '--from-up', args.fromUp)
      pushValue(cmd, '--to-up', args.toUp)
      if (args.merge) cmd.push('--merge')
      if (args.repair) cmd.push('--repair')
      if (args.ascii) cmd.push('--ascii')
      if (args.binary) cmd.push('--binary')
      pushValue(cmd, '--extrude', args.extrude)
      pushValue(cmd, '--section', args.section)
      pushValue(cmd, '--voxel-res', args.voxelRes)
      pushValue(cmd, '--pivot', args.pivot)
      pushValue(cmd, '--smooth', args.smooth)
      pushValue(cmd, '--size', args.size)
      pushValue(cmd, '--view', args.view)
      if (args.json) cmd.push('--json')
      if (Array.isArray(args.extraArgs)) cmd.push(...args.extraArgs.map(String))
      const outPaths = toPathArray(args.out)
      if (outPaths.length > 0) cmd.push('-o', outPaths.join(','))
      cmd.push(args.input)
      if (args.output) cmd.push(args.output)
      const outputs = [...(args.output ? [args.output] : []), ...outPaths]
      const value = await runSculta(runtime, args, cmd, { workDir, outputs, binary, signal: exec.signal })
      value.binary = binary
      return value
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_spec',
    description:
      'Print the compiled Sculta-Pipe/compact language specification, a progressive topic spec (patterns, deform, curves, uv, normals, remesh, scene, stdlib, limits), or the GBNF grammar (`sculta spec`).',
    parameters: {
      dialect: { type: 'string', enum: ['pipe', 'compact'] },
      topic: { type: 'string', description: 'Topic name: patterns, deform, curves, uv, normals, remesh, scene, stdlib, limits.' },
      gbnf: { type: 'boolean', description: 'Print the GBNF grammar instead of the spec text.' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: textOutput('sculta_spec'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const cmd = ['spec']
      pushValue(cmd, '--dialect', args.dialect)
      pushValue(cmd, '--topic', args.topic)
      if (args.gbnf) cmd.push('--gbnf')
      return runSculta(runtime, args, cmd, { workDir, signal: exec.signal })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_cli',
    description:
      'Escape hatch to the complete Sculta native CLI (`sculta <args...>`): any subcommand or future flag (eval, lint, render, draw, inspect, convert, ledger, spec, doctor, version, help), with optional stdin. Preserves the full CLI interface.',
    parameters: {
      args: { type: 'array', required: true, items: { type: 'string' }, description: 'Arguments after the sculta executable, e.g. ["eval","--strict","-"].' },
      input: { type: 'string', description: 'Text piped to stdin.' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: textOutput('sculta_cli'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      // Resolve --out/-o targets so their parent folders exist.
      const outputs = []
      for (let i = 0; i < args.args.length; i++) {
        if ((args.args[i] === '--out' || args.args[i] === '-o') && typeof args.args[i + 1] === 'string') {
          outputs.push(...toPathArray(args.args[i + 1]))
        }
      }
      return runSculta(runtime, args, args.args, {
        input: args.input,
        workDir,
        outputs,
        signal: exec.signal,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_ext',
    description:
      'Run any Sculta companion executable with raw arguments: sculta-cad (STEP/NURBS/CNC/fits/hardware/params/probe/convert), sculta-print (print DFM/orient/export/fit/profiles), sculta-sheet (bend/materials/unfold/fold), sculta-fem (materials/check), sculta-server, or sculta-mcp. Preserves companion CLI and `--mcp` interfaces.',
    parameters: {
      binary: {
        type: 'string',
        required: true,
        enum: ['sculta-cad', 'sculta-print', 'sculta-sheet', 'sculta-fem', 'sculta-server', 'sculta-mcp'],
        description: 'Companion executable to run.',
      },
      args: { type: 'array', items: { type: 'string' }, description: 'Raw arguments passed to the executable.' },
      input: { type: 'string', description: 'Text piped to stdin (e.g. JSON-RPC lines for an MCP server).' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: textOutput('sculta_ext'),
    async execute(args, exec) {
      const workDir = await resolveWorkDir(runtime.config, args)
      const outputHints = []
      for (let i = 0; i < (args.args || []).length; i++) {
        if ((args.args[i] === '--out' || args.args[i] === '-o' || args.args[i] === '--heatmap') && typeof args.args[i + 1] === 'string') {
          outputHints.push(args.args[i + 1])
        }
      }
      return runSculta(runtime, args, args.args || [], {
        input: args.input,
        workDir,
        outputs: outputHints,
        binary: args.binary,
        signal: exec.signal,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sculta_status',
    description:
      'Inspect or manage the local Sculta deployment created by this plugin: status, manifest, deploy (build/install), verify (smoke checks), or doctor (Sculta environment self-check).',
    parameters: {
      action: {
        type: 'string',
        enum: ['status', 'manifest', 'deploy', 'verify', 'doctor'],
        description: 'Action to perform (default status).',
      },
      force: { type: 'boolean', description: 'For deploy: rebuild and redeploy even when ready.' },
      workdir: { type: 'string' },
      timeoutMs: { type: 'integer' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: renderStatus(value) }],
    },
    async execute(args, exec) {
      const action = args.action || 'status'
      if (action === 'status') {
        const status = await deploymentStatus(runtime.deployOptions)
        return {
          ok: status.ready,
          action,
          deployed: status.deployed,
          ready: status.ready,
          homeDir: status.homeDir,
          srcDir: status.srcDir,
          binDir: status.binDir,
          jsDir: status.jsDir,
          pythonDir: status.pythonDir,
          missing: status.missing,
          binaries: Object.fromEntries(Object.entries(status.binaries).map(([name, info]) => [name, { present: info.present, bytes: info.bytes }])),
          js: status.js,
          python: status.python,
          manifest: status.manifest,
        }
      }
      if (action === 'manifest') {
        const manifest = await readManifest(runtime.paths.homeDir)
        return { ok: Boolean(manifest), action, manifest }
      }
      if (action === 'deploy') {
        try {
          const manifest = await runtime.deploy({ force: Boolean(args.force) })
          return { ok: true, action, manifest }
        } catch (error) {
          return { ok: false, action, error: String(error?.message || error) }
        }
      }
      if (action === 'verify') {
        const report = await verifyExisting(runtime.deployOptions)
        return { action, ...report }
      }
      if (action === 'doctor') {
        const workDir = await resolveWorkDir(runtime.config, args)
        const cmd = ['doctor', '--json']
        return runSculta(runtime, args, cmd, { workDir, signal: exec.signal }).then((value) => ({ action, ...value }))
      }
      return { ok: false, error: `Unknown action: ${action}` }
    },
  }))
}

function renderStatus(value) {
  if (!value || typeof value !== 'object') return String(value)
  if (value.manifest || value.ready !== undefined) {
    const m = value.manifest
    const lines = [
      `Sculta deployment: ${value.ready ? 'ready' : value.deployed ? 'incomplete' : 'not deployed'}`,
      `home: ${value.homeDir || m?.homeDir || ''}`,
    ]
    if (m) {
      lines.push(`version: ${m.version || 'unknown'} (${m.cliVersion || 'cli unknown'})`)
      lines.push(`source: ${m.sourceDir || ''}${m.commit ? ` @ ${String(m.commit).slice(0, 12)}` : ''}`)
      if (m.checks) lines.push(`checks: ${Object.entries(m.checks).map(([k, v]) => `${k}=${v}`).join(', ')}`)
      if (m.warnings?.length) lines.push(`warnings:\n${m.warnings.map((w) => `- ${w}`).join('\n')}`)
    }
    if (value.missing?.length) lines.push(`missing binaries: ${value.missing.join(', ')}`)
    if (value.error) lines.push(`error: ${value.error}`)
    return lines.join('\n')
  }
  return renderProcessResult(value)
}
