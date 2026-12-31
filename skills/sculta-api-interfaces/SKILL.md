---
name: sculta-api-interfaces
description: "Sculta 全接口快速调用：sculta_http 启动/调用 HTTP 微服务（/health /spec /v1/eval /v1/process），sculta_js 调用 JS/WASM API，sculta_python 调用 Python CAD API，sculta_cli/sculta_ext 透传全部 CLI 与伴随二进制。"
whenToUse: "当需要以 HTTP、JavaScript/WASM、Python 或原始 CLI/MCP 接口使用 Sculta，或验证服务与多语言 API 时使用。"
---

# Sculta 全接口速查（HTTP / JS / Python / CLI）

## 1. HTTP 微服务：`sculta_http`

自动启动 `sculta-server`（默认 `127.0.0.1:18790`，配置项 `serverBind`/`serverPort`），插件卸载时自动停止。

```jsonc
// 启动 / 状态 / 停止
{ "action": "start" }
{ "action": "status" }
{ "action": "stop" }

// 健康检查与规范
{ "action": "health" }
{ "action": "spec", "topic": "deform" }          // 等价 GET /spec?topic=deform
{ "action": "spec", "gbnf": true }

// JSON 观察
{ "action": "eval", "code": "p = box(40,20,6) | cut(cyl(5,10))", "unit": "mm", "strict": true }

// 二进制输出保存到文件（响应头含 X-Sculta-* 指标）
{ "action": "eval", "code": "p = box(1,1,1)", "format": "step", "out": "box.step" }
{ "action": "eval", "code": "p = box(1,1,1)", "format": "png", "size": 1024, "out": "box.png" }

// /v1/process：清理/缩放/减面外部网格（assetBase64 必填）
{ "action": "process", "assetBase64": "<base64 glb>", "inputFormat": "glb", "outputFormat": "glb",
  "decimate": 0.5, "centerZ0": true, "yup": true, "out": "clean.glb" }

// 任意 HTTP 请求
{ "action": "request", "method": "GET", "path": "/health" }
```
服务端限制：请求体 ≤16 MiB、引用外部文件仅通过 `assets` base64、每脚本 ≤1024 语句、健康 worker 队列满返回 503。

## 2. JavaScript / WASM API：`sculta_js`

对应 npm 包 `sculta-3d` 的全量 API（内部直接 import 已部署的 `lib/index.mjs` + `wasm/sculta.wasm`）：

```jsonc
{ "action": "evalPipe", "code": "p = box(2,2,2)", "strict": true }
{ "action": "exportMesh", "code": "p = box(2,2,2)", "format": "glb", "out": "p.glb" }
{ "action": "renderPng", "code": "p = sphere(1)", "size": 512, "out": "p.png" }
{ "action": "drawSvg", "code": "p = sphere(1)", "out": "p.svg" }
{ "action": "spec", "gbnf": true }
{ "action": "specTopic", "topic": "deform" }

// 有状态 ScultaSession 全部方法
{
  "action": "session",
  "ops": [
    { "op": "setUnit", "unit": "mm" },
    { "op": "eval", "code": "p = box(20,20,10)", "strict": true },
    { "op": "inspect" },
    { "op": "tx", "action": "checkpoint", "tag": "v1" },
    { "op": "eval", "code": "p = p | cut(cyl(3, 20))" },
    { "op": "syncStatus" },
    { "op": "lint" },
    { "op": "invariants", "part": "p" },
    { "op": "features", "part": "p" },
    { "op": "exportViewPngBytes", "view": "iso", "size": 512, "out": "iso.png" },
    { "op": "exportSceneBytes", "format": "glb", "out": "scene.glb" },
    { "op": "free" }
  ]
}
```
其它 session op：`inspectPart`、`insertAsset`、`exportBytes`、`exportScenePngBytes`、`markRendered`、`exportSceneSvg`。

## 3. Python API：`sculta_python`

`sculta_api` 是零依赖的强类型 Python CAD API（内部调用已部署的 `sculta` 二进制；`SCULTA_BIN`/`PYTHONPATH` 已自动配置）。

```jsonc
{
  "action": "run",
  "code": "from sculta_api import box, cylinder, Assembly\nplate = box(40, 30, 6, unit='mm')\nfor i, x in enumerate((-12, 12)):\n    plate = plate.cut(cylinder(radius=3, height=10).translated(x, 0, 0), label=f'bore_{i}')\nst = plate.inspect()\nprint(st.watertight, st.genus, st.volume)\nplate.export_step('plate.step')\nplate.render_png('plate.png')\nasm = Assembly(unit='mm').add('plate', plate).add('pin', cylinder(2.5, 12, unit='mm'))\nasm.export('asm.glb')\n"
}
```
- 常用：`box/cylinder/sphere/hull/merge`；`Shape.cut/add/intersect/translated/rotated/scaled/bevel/shell/box_uv/material/to_pipe/inspect/volume/bores/export/export_step/export_glb/export_stl/render_png`；`Assembly.add/export`。
- `action:"verify"` 跑内置冒烟测试；`action:"version"` 查看环境；也可把代码写入文件后用 `file:"script.py"`。

## 4. 原始 CLI 与伴随二进制

- `sculta_cli`：`args` 直接传给 `sculta`（含 `ledger`、`doctor`、`version`、`help` 及未来新增参数）；`input` 提供 stdin。
- `sculta_ext`：运行 `sculta-cad`/`sculta-print`/`sculta-sheet`/`sculta-fem`/`sculta-server`/`sculta-mcp`，`input` 可喂 JSON-RPC 行。
- 部署自检：`sculta_status`（`status|manifest|deploy|verify|doctor`）。
