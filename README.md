# dsh-sculta

English | [中文](README.zh.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) plugin for [Sculta](https://github.com/wrong-nebula/sculta) — the pure-Rust headless 3D polyhedral modeling engine built for AI agents.

- **Automatic deployment on install.** `postinstall` / `prepare` and first plugin activation clone, build, install and verify Sculta (`sculta`, `sculta-mcp`, `sculta-server`, `sculta-cad`, `sculta-sheet`, `sculta-fem`, `sculta-print`, `sculta.wasm`, JS API, Python API) under `$SCULTA_HOME` (default `$DSH_HOME/sculta`, i.e. `~/.dsh/sculta`).
- **Every Sculta interface preserved as DSH tools.** Native CLI, stateful MCP server, HTTP microservice, JavaScript/WASM API, typed Python CAD API, companion binaries.
- **Quick-call skills.** Seven bundled skills teach the model common workflows (modeling, export/preview, convert/inspect, stateful sessions, CAD/print, API access, deployment troubleshooting).
- **Slash command.** `/sculta status|deploy [--force]|verify|doctor|spec [topic]`.

## Install

```sh
# from a local checkout
dsh plugin --profile web add /path/to/dsh-sculta

# or from git (pnpm ≥10: add `allowBuilds: { "dsh-sculta": true }` to the profile's pnpm-workspace.yaml)
dsh plugin --profile web add github:Sq7th/dsh-sculta
```

Then boot the web profile:

```sh
dsh web
```

Installation automatically deploys Sculta. If your package manager blocks lifecycle scripts for linked/git packages, the first plugin activation still performs the same deployment (`autoDeploy: true`). Check or re-run it at any time:

```sh
dsh-sculta-deploy status   # JSON status
dsh-sculta-deploy deploy --force
dsh-sculta-deploy verify
```

To build from an existing checkout instead of cloning, set `SCULTA_SOURCE_DIR=/path/to/sculta` (or the `sourceDir` config field). Without `cargo`, deployment falls back to the published GitHub release binaries for `sculta`/`sculta-mcp`/`sculta-server` plus the npm `sculta-3d` package for the JS/WASM API.

## Tools

| Tool | Interface covered |
| --- | --- |
| `sculta_eval` | `sculta eval` — modeling + strict watertight check + exports/render/blueprint in one call (all flags) |
| `sculta_lint` | `sculta lint` — Layer A craftsmanship lint + pairwise assembly contact graph |
| `sculta_render` | `sculta render` — zero-GPU PNG preview (view, size, mode, aa, camera file) |
| `sculta_draw` | `sculta draw` — 3-view SVG blueprint with callouts/fit designations |
| `sculta_inspect` | `sculta inspect` — invariants/features of existing 3D/2D files |
| `sculta_convert` | `sculta convert` / `sculta-cad convert` — 20-format conversion, units, axes, repair, section, voxel |
| `sculta_spec` | `sculta spec` — language reference, topics, GBNF grammar |
| `sculta_mcp` | `sculta-mcp` — stateful `eval`/`inspect`/`tx`/`export`, raw `call`, `resources`, `prompts`, sessions |
| `sculta_http` | `sculta-server` — lifecycle + `/health`, `/spec`, `/v1/eval`, `/v1/process`, raw requests |
| `sculta_js` | `sculta-3d` JS/WASM API — `evalPipe`, `exportMesh`, `renderPng`, `drawSvg`, `getSpec*`, full `ScultaSession` ops |
| `sculta_python` | `sculta_api` Python CAD API — run Python code/scripts with `SCULTA_BIN`/`PYTHONPATH` configured |
| `sculta_cli` | Raw `sculta` CLI passthrough (every subcommand/flag, future-proof) |
| `sculta_ext` | Raw companion executables: `sculta-cad`, `sculta-print`, `sculta-sheet`, `sculta-fem`, `sculta-server`, `sculta-mcp` |
| `sculta_status` | Deployment status, manifest, deploy, verify, `sculta doctor` |

## Skills

| Skill | Use |
| --- | --- |
| `sculta-quickstart` | Core modeling workflow, Sculta-Pipe syntax card, pitfalls, recipes |
| `sculta-preview-export` | Previews, blueprints, format selection, materials, scene export |
| `sculta-convert-inspect` | Inspect/convert/repair existing files, lint |
| `sculta-stateful-session` | Multi-turn `sculta_mcp` sessions, checkpoints, per-part inspect |
| `sculta-cad-print` | STEP import/CNC DFM/fits/hardware/params/probe, print DFM/3MF, sheet, FEM |
| `sculta-api-interfaces` | HTTP / JS/WASM / Python / raw CLI interfaces |
| `sculta-deploy-troubleshoot` | Deployment layout, status/verify/doctor, common failures |

## Configuration

Override the `sculta` row in `$DSH_HOME/profiles/web/cordis.patch.yml` (a patch replaces the row's whole config, so restate the fields you keep):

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

## Testing with a custom OpenAI-compatible provider (dsh web)

The plugin is provider-agnostic; it was verified end-to-end in `dsh web` with a stored OpenAI Chat Completions API and `GLM-4.5-Flash`. Add to the web profile's `cordis.patch.yml`:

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

`apiKeyEnv: apikey` resolves the stored environment variable / `$DSH_HOME/.credentials.yaml` ref named `apikey`; `baseURL` can also be set from `$base_url`.

## Development

```sh
npm test                 # plugin unit tests (node:test)
node scripts/deploy.mjs deploy --home /tmp/sculta-home --source ../sculta
```

## License

MIT. Sculta itself is MIT-licensed by wrong-nebula.
