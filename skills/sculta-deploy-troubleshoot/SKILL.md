---
name: sculta-deploy-troubleshoot
description: "Sculta 部署与排障快速调用：安装时自动部署的目录/状态，sculta_status 检查部署与 doctor，重建/验证，以及工具报错、路径沙箱、超时、代理等常见问题处理。"
whenToUse: "当插件工具报未部署/找不到二进制、需要查看部署状态、手动触发部署或验证、或排查 Sculta 工具调用失败时使用。"
---

# 部署与排障（deploy-troubleshoot）

## 部署从哪里来

- dsh-sculta 安装时（package `postinstall`/`prepare`）以及插件首次激活时（`autoDeploy:true`）会自动执行部署：
  1. 获取源码：使用 `sourceDir`（若配置）或 `$SCULTA_HOME/src`（不存在则 `git clone` 上游仓库，默认 `main`）。
  2. 编译：`cargo build --locked --release -p sculta-cli -p sculta-mcp -p sculta-server`（以及伴随 `sculta-cad/-sheet/-fem/-print`）。
  3. 构建/复制 `wasm/sculta.wasm` 与 JS `lib/`；复制 Python `sculta_api`。
  4. 冒烟验证（`sculta --version`、`eval`、MCP initialize/tools/list）并写 `manifest.json`。
  5. 无 cargo 时回退下载 GitHub Releases 的 `sculta`/`sculta-mcp`/`sculta-server` 并用 npm `sculta-3d` 提供 JS/WASM。
- 默认部署目录：`$SCULTA_HOME` → `$DSH_HOME/sculta` → `~/.dsh/sculta`；结构：`src/ bin/ js/ python/ wasm/ manifest.json`。
- 相关配置（profile `cordis.patch.yml` 里 id `sculta` 的 `config`）：`scultaHome`、`sourceDir`、`ref`、`repoUrl`、`autoDeploy`、`workDir`、`pythonBin`、`serverBind`、`serverPort`、`commandTimeoutMs`、`mcpRoots`。

## 检查与修复

```jsonc
{ "action": "status" }              // 部署目录、缺失二进制、manifest、checks
{ "action": "verify" }              // 重新跑 CLI/eval/MCP/wasm/python 冒烟
{ "action": "doctor" }              // sculta doctor --json（含 wasm/环境自检）
{ "action": "deploy", "force": true } // 强制重建并重新部署
```
命令行等价：`dsh-sculta-deploy status|deploy|verify|paths`（可用 `--home/--source/--ref/--force`）。

## 常见错误

| 现象 | 原因与处理 |
| --- | --- |
| 工具返回 `Sculta is not deployed` | `autoDeploy` 被关闭或部署失败：`sculta_status{action:"deploy"}`；查看 `manifest.json` 的 `warnings/checks` |
| 找不到 `sculta-cad/-print/-sheet/-fem` | 伴随二进制编译失败或走了 release 下载回退：用 `sourceDir` 指向完整源码并用 `deploy --force` 重编 |
| `sculta_mcp` 报路径在 root 外 | 相对路径基于 `workdir`；用 `root:["..."]` 扩展会话根目录或把文件放到 workdir 内 |
| 调用超时 | 复杂网格/高分辨率渲染/大文件：增大工具参数 `timeoutMs`，或配置 `commandTimeoutMs`（毫秒） |
| `SCULTA_BOOLEAN_APPROXIMATE` | 严格模式撤销了近似布尔：查看提示并修改几何（重叠/对齐），或临时 `strict:false` 诊断 |
| `project not found` / `npm` 安装失败 | 检查网络/代理；设置 `sourceDir` 指向已有源码避免 clone；或手动 `dsh-sculta-deploy deploy --source /path/to/sculta` |
| JS 工具不可用 | 需要 `wasm/sculta.wasm` + `js/lib`：`deploy --force` 重建，确认 `rustup target` 有 wasm32 或 npm 回退成功 |
| Python 工具不可用 | 确认 `pythonBin` 可执行且 `$SCULTA_HOME/python/sculta_api` 存在（部署时从源码复制） |

## 手动验证命令

```bash
dsh-sculta-deploy status --json
dsh-sculta-deploy verify
$SCULTA_HOME/bin/sculta --version
$SCULTA_HOME/bin/sculta doctor --json
```
