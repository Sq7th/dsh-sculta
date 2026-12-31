---
name: sculta-cad-print
description: "Sculta 工程与打印扩展快速调用：通过 sculta_ext 使用 sculta-cad（STEP 检查/导入、CNC DFM、ISO 286 配合、紧固件表、参数化滑块、表面探针）、sculta-print（打印 DFM/摆放/3MF 导出）、sculta-sheet（钣金展开/折弯）、sculta-fem（静力检查）。"
whenToUse: "当任务涉及 STEP 文件读取、CNC 可制造性、公差配合/螺栓孔表、打印检查与摆放、3MF 打印导出、钣金展开或简单有限元检查时使用。"
---

# 工程与打印扩展（sculta-cad / print / sheet / fem）

这些伴随二进制通过 `sculta_ext` 原始参数调用（也都有 `--mcp` 模式可配合 `sculta_mcp`/`sculta_ext` 用 JSON-RPC 粘合）。

## sculta-cad（STEP/NURBS/CNC/配合/参数/探针）

```jsonc
// 读取 STEP 摘要（不三角化）
{ "binary": "sculta-cad", "args": ["inspect-step", "assembly.step", "--json"] }

// 导入 STEP 并预览/转 GLB
{ "binary": "sculta-cad", "args": ["import-step", "assembly.step", "--out", "preview.png", "--view", "quad", "--size", "1024"] }

// STEP 转其它格式
{ "binary": "sculta-cad", "args": ["convert", "in.step", "-o", "out.glb,out.3mf,cut.dxf", "--section", "0", "--json"] }

// CNC 可制造性（3axis/5axis/lathe；alu6061/steel304/brass360/delrin）
{ "binary": "sculta-cad", "args": ["cnc-check", "bracket.sculta", "--machine", "3axis", "--material", "alu6061", "--json"] }

// ISO 286 配合与紧固件表
{ "binary": "sculta-cad", "args": ["fit", "20", "H7", "g6", "--json"] }
{ "binary": "sculta-cad", "args": ["hardware", "M4", "--json"] }

// 参数化脚本：提取滑块 schema / 覆盖参数重建
{ "binary": "sculta-cad", "args": ["params", "flange.sculta", "--json"] }
{ "binary": "sculta-cad", "args": ["params", "flange.sculta", "--set", "width=80", "--set", "bore_r=10", "--out", "flange_v2.step"] }

// 表面探针（点命中平面/圆柱孔/锥/球/环面）
{ "binary": "sculta-cad", "args": ["probe", "bracket.sculta", "--point", "7.9,0,0", "--json"] }
```

## sculta-print（3D 打印 DFM/摆放/导出）

```jsonc
// 打印检查（打印机/材料/层高/喷嘴/热力图）
{ "binary": "sculta-print", "args": ["check", "part.glb", "--printer", "bambu_x1c", "--material", "pla", "--json", "--detail", "compact"] }

// 推荐摆放/朝向
{ "binary": "sculta-print", "args": ["orient", "part.glb", "--json"] }

// 打印预处理并导出 3MF/STEP/STL/OBJ/GLB
{ "binary": "sculta-print", "args": ["export", "part.glb", "--out", "print.3mf", "--orient", "--json"] }

// 配合间隙 / 打印机配置列表
{ "binary": "sculta-print", "args": ["fit", "--shaft", "8", "--clearance", "0.2", "--orientation", "vertical", "--json"] }
{ "binary": "sculta-print", "args": ["profiles", "--json"] }
```
先用 `profiles` 查询可用 `--printer` / `--material` id；`check` 失败时不要只看总结果，查看 `--detail full` 与 `--heatmap out.png`。

## sculta-sheet（钣金）

```jsonc
{ "binary": "sculta-sheet", "args": ["bend", "2", "3", "90", "0.42"] }
{ "binary": "sculta-sheet", "args": ["materials"] }
{ "binary": "sculta-sheet", "args": ["unfold", "spec.json", "flat.dxf"] }
{ "binary": "sculta-sheet", "args": ["fold", "spec.json", "folded.step"] }
```

## sculta-fem（静力有限元）

```jsonc
{ "binary": "sculta-fem", "args": ["materials"] }
{ "binary": "sculta-fem", "args": ["check", "mesh.stl", "PLA", "min_z", "max_z", "0", "0", "-50", "1.0", "--json"] }
```
`check` 参数：`<mesh> <material> <fixed_plane> <load_plane> <fx> <fy> <fz> [displacement_limit_mm]`。

## 提示

- 每个工具都接受 `workdir`；输出父目录会自动创建。
- 查看帮助：`{ "binary": "sculta-cad", "args": ["--help"] }`。
- 需要 `--mcp` 交互会话时可把 JSON-RPC 行通过 `input` 传给 `sculta_ext`，或直接使用 `sculta_mcp` 对接核心 `sculta-mcp`。
