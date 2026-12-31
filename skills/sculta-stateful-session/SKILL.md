---
name: sculta-stateful-session
description: "Sculta 有状态 MCP 会话快速调用：用 sculta_mcp 的 eval/inspect/tx/export 保留标量变量与场景跨调用迭代，使用 checkpoint/rollback/undo/reset、按零件 inspect 与 export、resources/prompts。"
whenToUse: "当需要分多轮逐步修改同一模型、保留变量/场景状态、做实验性编辑并回滚、检查单个零件特征，或对齐 sculta-mcp JSON-RPC 接口时使用。"
---

# 有状态会话（sculta_mcp）

`sculta_mcp` 在插件进程内维护 `sculta-mcp` 子进程会话，按 `session` 名称持久化；标量变量和场景在多次 `eval` 之间保留，文件访问默认限制在 `workdir`（可用 `root` 覆盖）。

## 基本流程

```jsonc
// 1) 第一轮：建模（标量持久，后续可复用）
{ "action": "eval", "code": "units(\"mm\")\nw = 40\nh = 30\nt = 6\nplate = box(w, h, t, z0=0)" }

// 2) 查看场景（不改变状态）
{ "action": "inspect" }

// 3) 检查单零件 CAD 特征（平面/孔/凸台/对称/壁厚）
{ "action": "inspect", "part": "plate" }

// 4) 布置检查点后实验
{ "action": "tx", "txAction": "checkpoint", "tag": "v1" }
{ "action": "eval", "code": "plate = plate | cut(cyl(4, 12, at=(-12,0,0))) | cut(cyl(4, 12, at=(12,0,0)))" }

// 5) 回滚或前进
{ "action": "tx", "txAction": "rollback", "tag": "v1" }
{ "action": "tx", "txAction": "undo" }

// 6) 导出 + 预览（同一会话）
{ "action": "export", "paths": ["plate.glb", "preview.png"], "view": "quad", "size": 1024, "scene": true }
```

## 动作说明

| action | 参数 | 说明 |
| --- | --- | --- |
| `eval` | `code`, `strict`, `out`, `part`, `scene`, `size`, `view`, `mode`, `inline` | 事务性求值；strict 失败自动回滚；`out` 同轮导出/渲染；标量持久 |
| `inspect` | `topic` / `part` / `lint` | 场景状态、单零件特征、工艺 lint+接触图、主题规范（`patterns deform curves uv normals remesh scene stdlib limits`） |
| `tx` | `txAction`: `checkpoint|rollback|undo|reset`, `tag` | O(1) 场景快照（含标量变量） |
| `export` | `path` 或 `paths`, `part`, `scene`, `size`, `view`, `mode`, `inline` | 导出/渲染当前会话场景 |
| `call` | `toolName`, `toolArgs` | 原始 MCP 工具调用 |
| `list` | — | MCP `tools/list` |
| `resources` | `uri`（可选） | 列资源或 `resources/read`（例如 `sculta://spec/...`） |
| `prompts` | `prompt`, `promptArgs`（可选） | 列 prompts 或 `prompts/get`（如 `print-ready-part`、`visual-review`、`assembly-check`） |
| `open` / `close` / `reset` / `ping` | `root`, `logFile`, `session` | 会话生命周期与心跳 |

## 要点

- 会话语义：不同 `session` 名互不干扰；插件卸载时自动关闭；`close` 后再 `eval` 会重新打开（场景清空）。
- 文件沙箱：`eval`/`export` 的相对路径在 `workdir`（或 `root`）内解析；绝对路径必须在 `root` 内；需要多个目录用 `root:["dir1","dir2"]`。
- `inline` PNG 会保存到 `<workdir>/.sculta/` 并返回路径（DSH 文本模型不直接吃 base64）。
- 日志：需要审计时给 `open` 传 `logFile:"mcp.jsonl"`（等价 `--log`），记录每轮 JSON-RPC。
- 典型节奏：`eval` 建主体 → `inspect` 看不变量 → `eval` 加细节 → `export` 出图检查 → 需要时 `tx rollback` 回退。
