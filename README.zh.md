# dsh-sculta

[English](README.md) | 中文

面向 [Sculta](https://github.com/wrong-nebula/sculta)（纯 Rust、无头、为 AI Agent 设计的 3D 多面体建模引擎）的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）插件。

- **安装时自动部署**：`postinstall` / `prepare` 与插件首次激活都会自动克隆/编译/安装并验证 Sculta（`sculta`、`sculta-mcp`、`sculta-server`、`sculta-cad`、`sculta-sheet`、`sculta-fem`、`sculta-print`、`sculta.wasm`、JS API、Python API），部署到 `$SCULTA_HOME`（默认 `$DSH_HOME/sculta`，即 `~/.dsh/sculta`）。
- **保留全部功能接口**：原生 CLI、有状态 MCP、HTTP 微服务、JavaScript/WASM API、Python CAD API 与伴随二进制全部注册为 DSH 工具。
- **常用快速调用技能**：内置 7 个技能（快速建模、预览导出、检查转换、有状态会话、CAD/打印扩展、API 接入、部署排障）。
- **斜杠命令**：`/sculta status|deploy [--force]|verify|doctor|spec [topic]`。

## 安装

```sh
# 本地目录安装
dsh plugin --profile web add /workspace

# 或者从 git 安装（pnpm ≥10 需要在 profile 的 pnpm-workspace.yaml 增加 allowBuilds: { "dsh-sculta": true }）
dsh plugin --profile web add github:Sq7th/dsh-sculta
```

然后启动 Web UI：

```sh
dsh web
```

安装阶段会自动部署 Sculta；如果包管理器屏蔽了 link/git 包的安装脚本，插件首次激活仍会自动执行同样的部署（`autoDeploy: true`）。可随时检查或重建：

```sh
dsh-sculta-deploy status
dsh-sculta-deploy deploy --force
dsh-sculta-deploy verify
```

如需直接从已有源码构建而不是重新克隆，设置 `SCULTA_SOURCE_DIR=/path/to/sculta`（或配置项 `sourceDir`）。没有 `cargo` 时会回退下载 GitHub Releases 的 `sculta`/`sculta-mcp`/`sculta-server` 并用 npm `sculta-3d` 提供 JS/WASM。

## 工具接口（完整覆盖）

| 工具 | 覆盖的 Sculta 接口 |
| --- | --- |
| `sculta_eval` | `sculta eval`：建模 + 严格水密检查 + 导出/渲染/蓝图一次完成（支持全部参数） |
| `sculta_lint` | `sculta lint`：确定性工艺 lint + 装配接触图 |
| `sculta_render` | `sculta render`：零 GPU PNG 预览（视角/尺寸/模式/抗锯齿/相机文件） |
| `sculta_draw` | `sculta draw`：三视图 SVG 工程图（标注/配合） |
| `sculta_inspect` | `sculta inspect`：读取现有 3D/2D 文件不变量与特征 |
| `sculta_convert` | `sculta convert` / `sculta-cad convert`：20 格式转换、单位/轴、修复、剖面、体素 |
| `sculta_spec` | `sculta spec`：语言规范、专题、GBNF 语法 |
| `sculta_mcp` | `sculta-mcp`：有状态 `eval`/`inspect`/`tx`/`export`，原始 `call`、`resources`、`prompts`、会话管理 |
| `sculta_http` | `sculta-server`：启停 + `/health`、`/spec`、`/v1/eval`、`/v1/process` 与任意请求 |
| `sculta_js` | `sculta-3d` JS/WASM API：`evalPipe`、`exportMesh`、`renderPng`、`drawSvg`、`getSpec*` 及完整 `ScultaSession` 操作 |
| `sculta_python` | `sculta_api` Python CAD API：自动配置 `SCULTA_BIN`/`PYTHONPATH` 后运行代码/脚本 |
| `sculta_cli` | `sculta` 原始 CLI 透传（任意子命令/参数，向前兼容） |
| `sculta_ext` | 伴随二进制透传：`sculta-cad`、`sculta-print`、`sculta-sheet`、`sculta-fem`、`sculta-server`、`sculta-mcp` |
| `sculta_status` | 部署状态、manifest、deploy、verify、`sculta doctor` |

## 技能

| 技能 | 用途 |
| --- | --- |
| `sculta-quickstart` | 核心建模流程、Sculta-Pipe 语法速查、常见坑、验证配方 |
| `sculta-preview-export` | 预览图、蓝图、格式选择、材质、scene 多零件导出 |
| `sculta-convert-inspect` | 检查/转换/修复已有文件、lint |
| `sculta-stateful-session` | `sculta_mcp` 多轮有状态会话、检查点、单零件 inspect |
| `sculta-cad-print` | STEP 导入/CNC DFM/配合/紧固件/参数/探针、打印 DFM/3MF、钣金、FEM |
| `sculta-api-interfaces` | HTTP / JS/WASM / Python / 原始 CLI 接口 |
| `sculta-deploy-troubleshoot` | 部署目录、status/verify/doctor、常见故障处理 |

## 配置

在 `$DSH_HOME/profiles/web/cordis.patch.yml` 里覆盖 id 为 `sculta` 的行（patch 会整体替换该行 config，请保留需要的字段）：

```yaml
- id: sculta
  config:
    autoDeploy: true
    scultaHome: /root/.dsh/sculta
    sourceDir: /workspace/sculta
    repoUrl: https://github.com/wrong-nebula/sculta.git
    ref: main
    workDir: /workspace
    pythonBin: python3
    serverBind: 127.0.0.1
    serverPort: 18790
    commandTimeoutMs: 120000
    mcpRoots: []
```

## 在 dsh web 中用 OpenAI Chat Completions 兼容 API 测试

插件与模型供应商无关；已使用存储的 OpenAI 兼容 API（模型 `GLM-4.5-Flash`）在 `dsh web` 内完成端到端验证。在 web profile 的 `cordis.patch.yml` 加入：

```yaml
- id: llm-pi-ai
  config:
    providers:
      glm:
        displayName: GLM (Zhipu)
        api: openai-completions
        baseURL: https://open.bigmodel.cn/api/paas/v4
        apiKeyEnv: apikey
        compat:
          maxTokensField: max_tokens
        models:
          - id: GLM-4.5-Flash
            name: GLM-4.5-Flash
            contextWindow: 131072
- id: agent-default-model
  config:
    provider: glm
    model: GLM-4.5-Flash
```

`apiKeyEnv: apikey` 会解析运行环境中存储的 `apikey`（或 `$DSH_HOME/.credentials.yaml` 中的 `refs.apikey`）；`baseURL` 也可以取自 `$base_url`。

## 开发

```sh
npm test
node scripts/deploy.mjs deploy --home /tmp/sculta-home --source ../sculta
```

## 许可

MIT；Sculta 本身由 wrong-nebula 以 MIT 许可发布。
