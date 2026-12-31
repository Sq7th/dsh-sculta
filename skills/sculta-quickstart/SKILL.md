---
name: sculta-quickstart
description: "快速调用 Sculta 建模：用 sculta_eval 一句话生成水密 3D 模型并检查 WT=ok/NM=0；包含 Sculta-Pipe 常用语法、参数、常见错误与工具选择速查。"
whenToUse: "当用户要创建/修改 3D 模型、机械零件、支架、外壳、齿轮、法兰、螺纹、管道、装配体，或需要 Sculta 脚本语法与快速调用工具时使用。"
---

# Sculta 快速建模（quickstart）

Sculta 是纯 Rust 无头 3D 多面体建模引擎（无需 GPU/Blender）。在 dsh 中优先使用 `sculta_eval`（单次完成建模+校验+导出/预览），复杂迭代用 `sculta_mcp`（有状态会话）。

## 1. 最常用调用

```jsonc
// sculta_eval：建模 + 严格校验 + 预览 + 导出
{
  "code": "flange = box(4, 2, 0.4)\n  | cut(cyl(0.5, 1.0))\n  | cut(cyl(0.25, 1.0), at=[(-1.4,-0.5,0),(-1.4,0.5,0),(1.4,-0.5,0),(1.4,0.5,0)])",
  "out": ["flange.glb"],
  "render": "flange.png",
  "view": "quad",
  "size": 1024,
  "scene": true
}
```

- 输入用 `code`（推荐）或 `file`；输出路径相对 `workdir`（默认配置的 workspace）。
- 返回文本包含 `OK/ERR`、`WT=ok NM=0 B=0`、体积/包围盒/尺寸/标签；失败看 `exitCode`/`stderr`。
- 需要 3D 打印尺寸时脚本第一行写 `units("mm")`；默认单位是米，Z 轴向上。
- 多零件脚本导出/渲染一定加 `"scene": true`（否则只导出最后修改的零件）。
- 预览常用：`out:["preview.png"]` 或 `render:"preview.png"` + `view:"iso|quad|front|top|..."` + `size:1024`；蓝图 `draw:"part.svg"`。

## 2. Sculta-Pipe 语法速查（Z-up）

- 赋值/管道：`name = expr | op | op`（可跨行）；`_tmp = ...` 为局部临时量；`del("name")` 删除零件；`def f(a=1) = expr` 宏；`a if cond else b`；列表推导 `[e for i in range(n) if cond]`。
- 数学：`+ - * / // %`，以及 `sqrt sin cos tan asin acos atan atan2 abs pi floor ceil round min max clamp pow rand(i,seed)`；`//` 是整除，`#` 注释。
- 常见图元（均可 `at=(x,y,z)` 或 `at=[...]`、`z0=Z`、`rot=(rx,ry,rz)`）：
  - `box(sx,sy,sz)`、`cyl(r,h,segs=32,axis=z)`、`cone(r0,r1,h)`、`sphere(r)`、`icosphere(r,subdiv=1)`、`torus(R,r)`、`pipe(r_out,r_in,h)`
  - `revolve([(r,z),...])`、`extrude2d([(x,y),...], d0=0, d1=1, holes=, plane="xy"|"xz"|"yz")`
  - `loft([(z,[(x,y),...]),...])`、`sweep([(x,y),...],[(x,y,z),...])`、`tube([(x,y,z),...], r=)`、`arc_tube(center=,rx=,rz=,r=)`
  - `gear(z, module=, h=, bore=)`、`thread(r_minor,r_major,pitch,turns)`、`text3d("TEXT",height=,depth=)`、`sheet(grid,t=)`
- 布尔与操作：`add(b,at=)`、`cut(b,at=)`、`intersect(b)`；`bevel(vertical|top_rim|bottom_rim|outer_rim|sharp|all, w, segs=)`、`shell(t, open_top=true)`、`extrude(faces,d)`、`inset(faces,amt,depth=)`、`subsurf(levels=1,crease=false)`、`mirror(x|y|z)`、`array(n,step)`、`radial(n,r=)`、`map_surface(...)`、`decimate(ratio=)`、`remesh(voxel_size=)`
- 放置/材质：`move(x,y,z)`、`rot(rx,ry,rz)`、`scale(sx,sy,sz)`、`align(...)`、`align_z0(z)`、`on(base,gap=)`、`mat("name", color=(r,g,b), metallic=0.9, roughness=0.25, alpha=, emissive=)`、`group("a/b")`、`inst(proto,at=[...])`
- 查询：`section(part,z)`、`clearance(a,b)`、`features(part)`；输出会显示面积/壁厚/接触等。
- 关键坑：
  1. 打穿孔时切割圆柱要略高于板厚（如 0.4 厚板用 `cyl(0.5,1.0)`）。
  2. 多孔用一次 `cut(cyl(...), at=[...])` 批量布尔。
  3. `add()` 拼接留少量重叠（0.02）；`bevel()` 在 `shell()` 之前。
  4. 同时存在多个零件时导出/预览/蓝图加 `--scene` / `scene:true`。
  5. 严格模式遇到近似布尔会回滚（`SCULTA_BOOLEAN_APPROXIMATE`）；先修正几何或临时 `strict:false` 排查。

## 3. 工具选择

- `sculta_eval`：一次建模+校验+导出/渲染/蓝图（首选）。
- `sculta_mcp`：需要保留标量/场景跨调用迭代、checkpoint/undo、单零件 inspect/export、资源与 prompts 时；`action:"eval"|"inspect"|"tx"|"export"`。
- `sculta_lint`：确定性工艺检查 + 装配接触图。
- `sculta_render` / `sculta_draw`：单独出预览图 / 三视图 SVG 蓝图。
- `sculta_spec`：查看完整语法/主题（`patterns`、`deform`、`curves`、`uv`、`remesh`、`scene`、`stdlib`、`limits`）或 GBNF。
- 复杂开放命题不要一次方块应付：先出轮廓，再按 2–3 轮做细节/材质/倒角并预览检查比例。

## 4. 已验证配方

**5 孔法兰**
```sculta
flange = box(4, 2, 0.4)
  | mat("steel", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)
  | cut(cyl(0.5, 1.0))
  | cut(cyl(0.25, 1.0), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])
```

**带倒角空心外壳**
```sculta
enclosure = box(3.0, 2.0, 1.0, z0=0)
  | bevel(vertical, 0.2, segs=3)
  | shell(0.15, open_top=true)
  | mat("teal", color=(0.18, 0.56, 0.60), metallic=0.7, roughness=0.35)
```

**直齿轮副（mm）**
```sculta
units("mm")
m = 2.0
z1 = 12
z2 = 24
h = 8.0
cd = m * (z1 + z2) / 2
_hole = cyl(2.5, h + 4)
pinion = gear(z1, module=m, h=h, bore=3, z0=0)
wheel = gear(z2, module=m, h=h, bore=4, z0=0)
  | cut(_hole, at=[(13 * cos(2 * pi * i / 6), 13 * sin(2 * pi * i / 6), h / 2) for i in range(6)])
  | rot(0, 0, 180 / z2)
  | move(cd, 0, 0)
```
