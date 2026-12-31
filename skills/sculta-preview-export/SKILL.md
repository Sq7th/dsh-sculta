---
name: sculta-preview-export
description: "Sculta 预览与导出快速调用：一条 sculta_eval/sculta_render/sculta_draw 生成 PNG 四视图、SVG 工程图，导出 GLB/STEP/3MF/STL/OBJ/BLEND，并处理 scene 多零件、单位、视角、材质。"
whenToUse: "当用户需要渲染预览图、生成蓝图、导出 3D 打印/CAD/Web 格式，或询问导出格式/单位/视角/材质参数时使用。"
---

# Sculta 预览与导出（preview-export）

## 一键导出 + 预览（最常用）

调用 `sculta_eval`，把多个产物放在一次调用里：

```jsonc
{
  "code": "units(\"mm\")\nbase = box(40, 30, 6, z0=0)\npin = cyl(3, 18, z0=6)",
  "scene": true,
  "out": ["assembly.glb", "assembly.step", "assembly.3mf"],
  "render": "assembly.png",
  "draw": "assembly.svg",
  "view": "quad",
  "size": 1024
}
```

- `scene:true`：导出/渲染所有命名零件（多零件必需；否则只导出最后修改的零件）。
- `out` 可传数组；`render` 生成 PNG；`draw` 生成 SVG 蓝图。
- 单独渲染用 `sculta_render`（`out` 必填，可加 `view/size/mode/aa/camera`）；单独蓝图用 `sculta_draw`（`out` 必填，可加 `callouts/fit`）。
- 尺寸/比例检查：先看观察文本中的 `size=[x,y,z]`、`vol`、`WT=ok NM=0 B=0`，再决定是否修形。

## 格式选择

| 用途 | 格式 |
| --- | --- |
| Web / 游戏 / Blender / Three.js | `.glb`（glTF 2.0 Y-up、PBR+UV） |
| CAD / 机械交换 | `.step`（解析 B-Rep AP214） |
| 3D 打印 | `.3mf`（带单位/多对象）或 `.stl` |
| 通用网格 | `.obj`、`.ply`、`.off`、`.usd*`、`.dae`、`.amf`、`.x3d`、`.wrl` |
| 2D / 工程图 | `.svg`、`.dxf` |
| 体素/动画 | `.vox`、`.fbx`、`.blend`（Blender bridge） |

单位：脚本开头 `units("mm")`（`.3mf/.step` 会声明毫米；`.glb` 自动换算米；`.stl/.obj` 保留模型单位）。

## 预览选项速查

| 参数 | 取值 | 说明 |
| --- | --- | --- |
| `view` | `quad`(默认) `front` `back` `right` `left` `top` `iso` | 相机视角 |
| `size` | 整数像素（如 512/1024） | PNG 尺寸 |
| `mode` | `shaded`(默认) `section` `wire` `scale` | 剖面/线框/标尺诊断视图 |
| `aa` | `true` | 2x 超采样抗锯齿 |
| `pivot` | `origin` `center` `base` | glTF 节点原点（打印常用 `base`） |
| `smooth` | 角度（默认 35，0=flat） | 自动平滑角 |
| `callouts` / `fit` | `true` / `["H7"]` | 蓝图标注孔/配合 |
| `camera` | JSON 文件路径（仅 `sculta_render`） | 精确相机位姿 |
| `extraArgs` | 字符串数组 | 透传其它 CLI 参数 |

## 材质与场景

```sculta
units("mm")
base = box(60, 40, 4, z0=0)
  | mat("anodized", color=(0.2, 0.5, 0.8), metallic=0.8, roughness=0.3)
glass = box(20, 20, 20, z0=4)
  | mat("glass", color=(0.8, 0.9, 1.0), alpha=0.25, transmission=0.9, ior=1.5)
```
颜色输入为 sRGB；`alpha`/`transmission` 会转成 glTF `alphaMode:"BLEND"` 与 `KHR_materials_transmission`。

## 常见问题

- 导出只出现一个零件 → 忘记 `scene:true` / 没加 `--scene`。
- 数值单位错 1000 倍 → 检查 `units("mm")` 或 `unit` 参数。
- 预览图看不到细节 → 用 `view:"iso"`、`size:1024`、`mode:"section"`，或单独渲染单视角。
- 打印尺寸/朝向问题 → 用 `sculta_print`（见 `sculta-cad-print` 技能）或导出时加 `pivot:"base"`。
- 需要读取已导出文件的指标 → `sculta_inspect`（见 `sculta-convert-inspect`）。
