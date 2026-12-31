---
name: sculta-convert-inspect
description: "Sculta 文件检查与转换快速调用：sculta_inspect 读取现有 GLB/STL/OBJ/3MF 等文件的不变量与特征，sculta_convert 做 20 格式转换、单位/坐标轴、修复、减面、切片、体素化。"
whenToUse: "当用户给出已有 3D 文件（glb/gltf/obj/stl/3mf/ply/off/usd/dae/amf/x3d/wrl/fbx/vox/dxf/svg/step）要检查、修复、改单位、转格式、抽剖面或体素化时使用。"
---

# 检查与转换（convert-inspect）

## 1. 检查已有文件：`sculta_inspect`

```jsonc
{ "file": "part.glb", "json": true }
```

- 支持：`.glb .gltf .obj .stl .3mf .ply .off .usda .usdz .dae .amf .x3d .wrl .fbx .vox .dxf .svg`。
- 参数：`unit`（输出单位）、`yup`（true=Y-up，false=Z-up）、`json`。
- STEP 文件用 `sculta_ext` 或 `sculta_cad` 的 `inspect-step`（见 `sculta-cad-print` 技能）。
- 观察重点：`watertight`、`non_manifold_edges`、`boundary_edges`、`volume`、`bbox_min/max`、`size`、`genus`、`components`。

## 2. 转换：`sculta_convert`

```jsonc
{
  "input": "in.stl",
  "out": ["out.glb", "out.step", "preview.png"],
  "repair": true,
  "fromUnit": "mm",
  "toUnit": "m",
  "view": "quad",
  "size": 1024
}
```

- 多输出：`out` 数组会合并为 `-o a,b,c` 单次转换；也可用单数 `output`。
- `.sculta` 脚本可作为输入（`dialect` 选 `pipe|compact`）。
- `.step/.stp` 输入自动路由到 `sculta-cad convert`（并返回 `binary:"sculta-cad"`）。
- 常用参数：`from`/`to` 格式覆盖、`fromUnit`/`toUnit`/`unit`、`fromUp`/`toUp`（`auto|y|z`）、`merge`、`repair`、`ascii`/`binary`、`extrude`（2D DXF/SVG 拉伸高度）、`section`（Z 剖面输出 DXF/SVG）、`voxelRes`（4..128）、`pivot`、`smooth`、`size`、`view`、`json`。
- 输出 PNG 时可用 `size`/`view`；导出 `.step` 保留解析曲面。

## 3. 质量检查：`sculta_lint`

```jsonc
{ "code": "bracket = box(40,20,6) | cut(cyl(4,12))", "profile": "print", "json": true, "critique": true }
```

- `profile`：`general | mechanical | print | visual`。
- 输出 JSON 含 `clean`、`findings`、`contacts`；`critique:true` 在紧凑文本后附加检查结果。
- 检查项：薄壁、悬空壳体、间隙、干涉、接触图等；打印专用检查可再用 `sculta-print`（`sculta_ext` 调用）。

## 4. 修复/预处理典型流程

1. `sculta_inspect` 看问题（非水密、反向、多连通、尺寸单位）。
2. `sculta_convert` 加 `repair:true` + 单位/轴修正，输出 `.glb`/`.stl`。
3. 重新 `sculta_inspect` 验证 `watertight=true`、`non_manifold_edges=0`。
4. 需要减面/切片/体素化：在 `sculta_convert` 用 `extraArgs` 或 `sculta_cli` 调完整选项（例如 `--decimate` 相关由 `sculta-server /v1/process` 提供）。

## 5. 大文件或程序化处理

- 原始 CLI 全参数透传：`sculta_cli`（`args:["convert","in.glb","-o","out.step","--json"]`）或 `sculta_ext`。
- 需要 `load("path")` / `repair` / `remesh` / `decimate` 脚本化：在 `sculta_eval` 中写 `p = load("part.stl") | repair() | decimate(ratio=0.5)`（默认禁用 host fs 时可去掉 `noFs`，或使用 `sculta_mcp` 的 root 沙箱）。
- 输出目录不存在会自动创建（工具已处理父目录）。
