/**
 * End-to-end tool tests for dsh-sculta against the deployed Sculta binaries.
 * Run with: npm test  (requires `dsh-sculta-deploy deploy` or an existing deployment;
 * this suite uses $SCULTA_HOME or ~/.dsh/sculta and creates its own temp workspace).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRuntime, resolveConfig } from '../lib/context.js'
import { deploymentStatus, resolveDeployment } from '../lib/deploy.js'
import { loadBundledSkills } from '../lib/skills.js'
import { toLosslessJson } from '../lib/runner.js'
import { registerCliTools } from '../lib/tools-cli.js'
import { registerSessionTools } from '../lib/tools-session.js'
import { registerInterfaceTools } from '../lib/tools-interfaces.js'

const workDir = mkdtempSync(path.join(tmpdir(), 'dsh-sculta-test-'))

const runtimeConfig = resolveConfig({
  scultaHome: process.env.SCULTA_HOME || '',
  sourceDir: process.env.SCULTA_SOURCE_DIR || '',
  workDir,
  serverPort: 18911,
  commandTimeoutMs: 120000,
})
const runtime = createRuntime(runtimeConfig, {
  info: () => {},
  warn: (msg) => console.error(`[test][warn] ${msg}`),
})

function createToolContext() {
  const registered = new Map()
  const effects = []
  return {
    tools: {
      register(definition) {
        registered.set(definition.name, definition)
        return () => registered.delete(definition.name)
      },
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') effects.push(disposer)
      return () => {}
    },
    inject() { /* optional services are not exercised in unit tests */ },
    registered,
  }
}

const safeDefineTool = (options) => ({
  ...options,
  async execute(args, exec) {
    return toLosslessJson(await options.execute(args, exec))
  },
})

const ctx = createToolContext()
registerCliTools(ctx, runtime, { defineTool: safeDefineTool })
const sessionTools = registerSessionTools(ctx, runtime, { defineTool: safeDefineTool })
const interfaceTools = registerInterfaceTools(ctx, runtime, { defineTool: safeDefineTool })

function tool(name) {
  const definition = ctx.registered.get(name)
  assert.ok(definition, `tool ${name} is registered`)
  return async (args) => {
    const signal = new AbortController().signal
    const value = await definition.execute(args, { signal, agent: { id: 'test-agent' } })
    // Every canonical value must pass a JSON round trip (DSH lossless JSON requirement).
    const roundTripped = JSON.parse(JSON.stringify(value))
    assert.deepEqual(roundTripped, value, `${name} returned lossless JSON`)
    return value
  }
}

function assertLossless(value, pointer = '$') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${pointer} finite`)
    assert.ok(!Object.is(value, -0), `${pointer} is not -0`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertLossless(item, `${pointer}[${index}]`))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertLossless(item, `${pointer}.${key}`)
  }
}

test('deployment is ready and manifest records all interfaces', async () => {
  const status = await deploymentStatus({ homeDir: runtimeConfig.scultaHome || undefined, sourceDir: runtimeConfig.sourceDir || undefined })
  assert.equal(status.ready, true, `deployment ready at ${status.homeDir}`)
  assert.equal(status.manifest.checks.cli, true)
  assert.equal(status.manifest.checks.eval, true)
  assert.equal(status.manifest.checks.mcp, true)
  assert.equal(status.manifest.checks.wasm, true)
  assert.equal(status.manifest.checks.python, true)
  for (const name of ['sculta', 'sculta-mcp', 'sculta-server', 'sculta-cad', 'sculta-sheet', 'sculta-fem', 'sculta-print']) {
    assert.equal(status.binaries[name].present, true, `${name} exists`)
  }
})

test('bundled quick-call skills load with frontmatter', () => {
  const skills = loadBundledSkills()
  const names = skills.map((s) => s.name).sort()
  assert.deepEqual(names, [
    'sculta-api-interfaces',
    'sculta-cad-print',
    'sculta-convert-inspect',
    'sculta-deploy-troubleshoot',
    'sculta-preview-export',
    'sculta-quickstart',
    'sculta-stateful-session',
  ])
  for (const skill of skills) {
    assert.ok(skill.description.length > 10, `${skill.name} has a description`)
    assert.ok(skill.content.length > 200, `${skill.name} has instructions`)
    assert.ok(existsSync(skill.path))
  }
})

test('sculta_eval creates, exports, renders and draws in one call', async () => {
  const evalTool = tool('sculta_eval')
  const value = await evalTool({
    code: 'flange = box(4, 2, 0.4)\n  | cut(cyl(0.5, 1.0))\n  | cut(cyl(0.25, 1.0), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])',
    scene: true,
    out: ['flange.glb', 'flange.step'],
    render: 'flange.png',
    draw: 'flange.svg',
    view: 'quad',
    size: 256,
    json: true,
  })
  assert.equal(value.ok, true, value.stderr)
  assert.match(value.stdout, /WT=ok/)
  assert.match(value.stdout, /NM=0/)
  assert.equal(value.json.ok, true)
  assert.equal(value.json.parts.flange.watertight, true)
  assert.equal(value.files.length, 4)
  for (const file of value.files) {
    assert.ok(existsSync(file.path), `${file.path} exists`)
    assert.ok(file.bytes > 500, `${file.path} non-empty`)
  }
  assertLossless(value)
})

test('sculta_lint and sculta_spec work', async () => {
  const lint = await tool('sculta_lint')({
    code: 'p = box(10, 10, 10) | cut(cyl(2, 20))',
    profile: 'print',
    json: true,
  })
  assert.equal(lint.ok, true)
  assert.equal(lint.json.clean, true)

  const spec = await tool('sculta_spec')({ topic: 'limits' })
  assert.equal(spec.ok, true)
  assert.match(spec.stdout, /Statements per eval/)
})

test('sculta_render, sculta_draw, sculta_inspect and sculta_convert', async () => {
  const render = await tool('sculta_render')({
    code: 'p = box(2, 2, 2)',
    out: 'render.png',
    view: 'iso',
    size: 256,
  })
  assert.equal(render.ok, true)
  assert.ok(existsSync(path.join(workDir, 'render.png')))

  const draw = await tool('sculta_draw')({
    code: 'p = box(2, 2, 2)',
    out: 'draw.svg',
    callouts: true,
  })
  assert.equal(draw.ok, true)
  assert.match(readFileSync(path.join(workDir, 'draw.svg'), 'utf8'), /<svg/)

  const inspect = await tool('sculta_inspect')({ file: 'flange.glb', json: true })
  assert.equal(inspect.ok, true)
  assert.ok(inspect.json && typeof inspect.json === 'object')
  assertLossless(inspect)

  const convert = await tool('sculta_convert')({
    input: 'flange.glb',
    out: ['flange.stl'],
    repair: true,
  })
  assert.equal(convert.ok, true, convert.stderr)
  assert.ok(existsSync(path.join(workDir, 'flange.stl')))
})

test('sculta_status reports ready deployment and doctor runs', async () => {
  const status = await tool('sculta_status')({ action: 'status' })
  assert.equal(status.ready, true)
  assert.equal(status.manifest.version, '0.6.0')
  const doctor = await tool('sculta_status')({ action: 'doctor' })
  assert.equal(doctor.ok, true)
  assert.match(doctor.stdout, /"cli"/)
})

test('sculta_mcp supports stateful eval/inspect/tx/export/call/list/resources/prompts', async () => {
  const mcp = tool('sculta_mcp')
  const open = await mcp({ action: 'open', session: 'unit', root: [workDir], workdir: workDir })
  assert.equal(open.ok, true)
  const ping = await mcp({ action: 'ping', session: 'unit', workdir: workDir })
  assert.equal(ping.ok, true)

  const eval1 = await mcp({
    action: 'eval',
    session: 'unit',
    strict: true,
    code: 'units("mm")\nw = 40\nh = 30\nt = 6\nplate = box(w, h, t, z0=0)',
    workdir: workDir,
  })
  assert.equal(eval1.ok, true, eval1.text)
  assert.match(eval1.text, /WT=ok/)

  const eval2 = await mcp({
    action: 'eval',
    session: 'unit',
    strict: true,
    code: 'plate = box(w, h, t, z0=0) | cut(cyl(3, 10, at=(-12,0,0))) | cut(cyl(3, 10, at=(12,0,0)))',
    workdir: workDir,
  })
  assert.equal(eval2.ok, true, eval2.text)
  assert.match(eval2.text, /vol=6919\.070/)

  const inspect = await mcp({ action: 'inspect', session: 'unit', workdir: workDir })
  assert.equal(inspect.ok, true)
  assert.match(inspect.text, /WT=ok/)
  const inspectLint = await mcp({ action: 'inspect', session: 'unit', lint: true, workdir: workDir })
  assert.equal(inspectLint.ok, true)

  const checkpoint = await mcp({ action: 'tx', session: 'unit', txAction: 'checkpoint', tag: 'v1', workdir: workDir })
  assert.equal(checkpoint.ok, true)
  const addBoss = await mcp({
    action: 'eval',
    session: 'unit',
    strict: true,
    code: 'plate = plate | add(cyl(5, 4, z0=6))',
    workdir: workDir,
  })
  assert.equal(addBoss.ok, true, addBoss.text)
  assert.match(addBoss.text, /vol=7231\.214/)
  const undo = await mcp({ action: 'tx', session: 'unit', txAction: 'undo', workdir: workDir })
  assert.equal(undo.ok, true)
  const inspectAfterUndo = await mcp({ action: 'inspect', session: 'unit', workdir: workDir })
  assert.match(inspectAfterUndo.text, /vol=6919\.070/)

  const exportResult = await mcp({
    action: 'export',
    session: 'unit',
    paths: ['mcp_plate.glb', 'mcp_plate.png'],
    scene: true,
    view: 'quad',
    size: 256,
    workdir: workDir,
  })
  assert.equal(exportResult.ok, true, exportResult.text)
  assert.ok(existsSync(path.join(workDir, 'mcp_plate.glb')))
  assert.ok(existsSync(path.join(workDir, 'mcp_plate.png')))
  assert.ok(Array.isArray(exportResult.images))

  const list = await mcp({ action: 'list', session: 'unit', workdir: workDir })
  assert.equal(list.ok, true)
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ['eval', 'export', 'inspect', 'tx'])

  const resources = await mcp({ action: 'resources', session: 'unit', workdir: workDir })
  assert.equal(resources.ok, true)
  const prompts = await mcp({ action: 'prompts', session: 'unit', workdir: workDir })
  assert.equal(prompts.ok, true)
  assert.ok(prompts.result.prompts.length >= 1)

  const rawCall = await mcp({ action: 'call', session: 'unit', toolName: 'inspect', toolArgs: {}, workdir: workDir })
  assert.equal(rawCall.ok, true)

  const close = await mcp({ action: 'close', session: 'unit' })
  assert.equal(close.ok, true)
  assert.equal(close.closed, true)
})

test('sculta_http starts the server and covers health/spec/eval/process/request', async () => {
  const httpTool = tool('sculta_http')
  const start = await httpTool({ action: 'start', port: 18911, workers: 1 })
  assert.equal(start.ok, true, start.error)
  assert.equal(start.health.status, 'ok')

  const health = await httpTool({ action: 'health' })
  assert.equal(health.ok, true)
  assert.equal(health.body.version, '0.6.0')

  const spec = await httpTool({ action: 'spec', topic: 'deform' })
  assert.equal(spec.ok, true)
  assert.ok(String(spec.body).length > 50)

  const evalJson = await httpTool({
    action: 'eval',
    code: 'p = box(20, 20, 10) | cut(cyl(4, 12))',
    unit: 'mm',
    strict: true,
  })
  assert.equal(evalJson.ok, true)
  assert.equal(evalJson.body.ok, true)
  assert.equal(evalJson.body.parts.p.watertight, true)

  const evalGlb = await httpTool({
    action: 'eval',
    code: 'p = box(20, 20, 10) | cut(cyl(4, 12))',
    unit: 'mm',
    format: 'glb',
    out: 'http_box.glb',
  })
  assert.equal(evalGlb.ok, true)
  assert.ok(existsSync(path.join(workDir, 'http_box.glb')))
  assert.ok(evalGlb.bytes > 100)

  const assetBase64 = readFileSync(path.join(workDir, 'http_box.glb')).toString('base64')
  const processed = await httpTool({
    action: 'process',
    assetBase64,
    inputFormat: 'glb',
    outputFormat: 'stl',
    decimate: 0.5,
    out: 'processed.stl',
  })
  assert.equal(processed.ok, true, processed.error || processed.text)
  assert.ok(existsSync(path.join(workDir, 'processed.stl')))

  const request = await httpTool({ action: 'request', method: 'GET', path: '/health' })
  assert.equal(request.ok, true)
  assert.equal(request.body.status, 'ok')

  const stop = await httpTool({ action: 'stop' })
  assert.equal(stop.ok, true)
  assert.equal(stop.stopped, true)
})

test('sculta_js covers evalPipe/exportMesh/renderPng/drawSvg/spec and session ops', async () => {
  const js = tool('sculta_js')
  const evalPipe = await js({ action: 'evalPipe', code: 'p = box(2, 2, 2)', strict: true })
  assert.equal(evalPipe.ok, true)
  assert.equal(evalPipe.result.parts.p.watertight, true)

  const exportMesh = await js({ action: 'exportMesh', code: 'p = box(2, 2, 2)', format: 'glb', out: 'js_box.glb' })
  assert.equal(exportMesh.ok, true)
  assert.ok(exportMesh.bytes > 100)
  assert.ok(existsSync(path.join(workDir, 'js_box.glb')))

  const png = await js({ action: 'renderPng', code: 'p = sphere(1)', size: 256, out: 'js_sphere.png' })
  assert.equal(png.ok, true)
  assert.ok(existsSync(path.join(workDir, 'js_sphere.png')))

  const svg = await js({ action: 'drawSvg', code: 'p = sphere(1)', out: 'js_sphere.svg' })
  assert.equal(svg.ok, true)
  assert.ok(existsSync(path.join(workDir, 'js_sphere.svg')))

  const spec = await js({ action: 'spec' })
  assert.equal(spec.ok, true)
  assert.match(spec.text, /Sculta-Pipe/)
  const topic = await js({ action: 'specTopic', topic: 'deform' })
  assert.equal(topic.ok, true)
  assert.match(topic.text, /solidify/)

  const session = await js({
    action: 'session',
    ops: [
      { op: 'setUnit', unit: 'mm' },
      { op: 'eval', code: 'base = box(20, 20, 4, z0=0)\npin = cyl(3, 10, z0=4)', strict: true },
      { op: 'inspect' },
      { op: 'inspectPart', part: 'base' },
      { op: 'tx', action: 'checkpoint', tag: 'v1' },
      { op: 'eval', code: 'base = base | cut(cyl(4, 10))', strict: true },
      { op: 'tx', action: 'undo' },
      { op: 'syncStatus' },
      { op: 'lint' },
      { op: 'invariants', part: 'base' },
      { op: 'features', part: 'base' },
      { op: 'exportBytes', format: 'glb', part: 'base', out: 'session_base.glb' },
      { op: 'exportSceneBytes', format: 'glb', out: 'session_scene.glb' },
      { op: 'exportViewPngBytes', view: 'iso', size: 256, out: 'session_view.png' },
      { op: 'exportScenePngBytes', size: 256, view: 'quad', out: 'session_scene.png' },
      { op: 'markRendered' },
      { op: 'exportSceneSvg', out: 'session_scene.svg' },
      { op: 'free' },
    ],
  })
  assert.equal(session.ok, true, JSON.stringify(session).slice(0, 800))
  assert.equal(session.results.length, 18)
  for (const op of ['exportBytes', 'exportSceneBytes', 'exportViewPngBytes', 'exportScenePngBytes', 'exportSceneSvg']) {
    const savedPath = session.results.find((r) => r.op === op).path
    assert.ok(savedPath && existsSync(savedPath), `${op} saved at ${savedPath}`)
  }
})

test('sculta_python runs typed Python API code and verify', async () => {
  const py = tool('sculta_python')
  const verify = await py({ action: 'verify' })
  assert.equal(verify.ok, true, verify.stderr)
  assert.match(verify.stdout, /sculta_api ok/)

  const run = await py({
    action: 'run',
    code: [
      'from sculta_api import box, cylinder, Assembly',
      'plate = box(40, 30, 6, unit="mm")',
      'for i, x in enumerate((-12, 12)):',
      '    plate = plate.cut(cylinder(radius=3, height=10).translated(x, 0, 0), label=f"bore_{i}")',
      'st = plate.inspect()',
      'assert st.watertight and st.non_manifold_edges == 0',
      'print("VOLUME", round(st.volume, 3), "GENUS", st.genus)',
      'plate.export_step("py_plate.step")',
      'plate.render_png("py_plate.png")',
      'asm = Assembly(unit="mm").add("plate", plate).add("pin", cylinder(2.5, 12, unit="mm"))',
      'asm.export("py_asm.glb")',
    ].join('\n'),
  })
  assert.equal(run.ok, true, run.stderr)
  assert.match(run.stdout, /VOLUME \d+(\.\d+)? GENUS 2/)
  for (const file of ['py_plate.step', 'py_plate.png', 'py_asm.glb']) {
    assert.ok(existsSync(path.join(workDir, file)), `${file} written by Python API`)
  }

  const version = await py({ action: 'version' })
  assert.equal(version.ok, true)
  assert.match(version.stdout, /sculta_api/)
})

test('sculta_cli and sculta_ext expose raw interfaces', async () => {
  const cli = await tool('sculta_cli')({ args: ['version'] })
  assert.equal(cli.ok, true)
  assert.match(cli.stdout, /sculta 0\.6\.0/)

  const doctor = await tool('sculta_cli')({ args: ['doctor', '--json'] })
  assert.equal(doctor.ok, true)
  assert.match(doctor.stdout, /"cli"/)

  const sheet = await tool('sculta_ext')({ binary: 'sculta-sheet', args: ['materials'] })
  assert.equal(sheet.ok, true)
  assert.ok(sheet.stdout.length > 20)

  const cad = await tool('sculta_ext')({ binary: 'sculta-cad', args: ['hardware', 'M4', '--json'] })
  assert.equal(cad.ok, true)
  assert.match(cad.stdout, /M4|diameter|clearance/i)
})

test('cleanup owned children', async () => {
  await sessionTools.dispose()
  await interfaceTools.dispose()
  await runtime.dispose()
  assert.ok(resolveDeployment({ homeDir: runtimeConfig.scultaHome || undefined }).homeDir)
})
