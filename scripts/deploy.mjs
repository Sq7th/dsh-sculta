#!/usr/bin/env node
/**
 * Command-line entry for the Sculta deployment managed by dsh-sculta.
 *
 *   dsh-sculta-deploy status            show deployment status (JSON)
 *   dsh-sculta-deploy deploy [--force]  clone/build/install/verify Sculta
 *   dsh-sculta-deploy verify            run smoke checks against the deployment
 *   dsh-sculta-deploy paths             print deployment paths
 *
 * Options: --home DIR, --source DIR, --repo URL, --ref REF, --json
 */

import process from 'node:process'

import {
  DEFAULT_REF,
  DEFAULT_REPO_URL,
  deploySculta,
  deploymentStatus,
  resolveDeployment,
  verifyExisting,
} from '../lib/deploy.js'

function parseArgs(argv) {
  const args = { command: 'status', force: false, json: false }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]
    if (item === '--force' || item === '-f') args.force = true
    else if (item === '--json') args.json = true
    else if (item === '--home' || item === '--sculta-home') args.homeDir = argv[++i]
    else if (item === '--source' || item === '--source-dir') args.sourceDir = argv[++i]
    else if (item === '--repo') args.repoUrl = argv[++i]
    else if (item === '--ref') args.ref = argv[++i]
    else if (item === '--help' || item === '-h') args.help = true
    else if (!item.startsWith('-')) rest.push(item)
    else throw new Error(`Unknown option: ${item}`)
  }
  if (rest.length > 0) args.command = rest[0]
  args.repoUrl = args.repoUrl || process.env.SCULTA_REPO_URL || DEFAULT_REPO_URL
  args.ref = args.ref || process.env.SCULTA_REF || DEFAULT_REF
  return args
}

function printHelp() {
  console.log(`dsh-sculta-deploy — deploy and inspect the Sculta engine

Usage:
  dsh-sculta-deploy status [--json]
  dsh-sculta-deploy deploy [--force] [--home DIR] [--source DIR] [--repo URL] [--ref REF]
  dsh-sculta-deploy verify [--json]
  dsh-sculta-deploy paths [--json]

Environment:
  SCULTA_HOME        deployment home (default: $DSH_HOME/sculta or ~/.dsh/sculta)
  SCULTA_SOURCE_DIR  existing Sculta checkout to build from (default: clone the repo)
  SCULTA_WORKSPACE   default workspace directory for tool calls
`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return 0
  }
  if (args.command === 'paths') {
    const paths = resolveDeployment(args)
    console.log(JSON.stringify(paths, null, 2))
    return 0
  }
  if (args.command === 'status') {
    const status = await deploymentStatus(args)
    console.log(JSON.stringify(status, null, 2))
    return status.ready ? 0 : 1
  }
  if (args.command === 'verify') {
    const report = await verifyExisting({ ...args, log: (msg) => console.error(`[dsh-sculta] ${msg}`) })
    console.log(JSON.stringify(report, null, 2))
    return report.ok ? 0 : 1
  }
  if (args.command === 'deploy') {
    try {
      const manifest = await deploySculta({
        ...args,
        log: (msg) => console.error(`[dsh-sculta] ${msg}`),
      })
      console.log(JSON.stringify(manifest, null, 2))
      return 0
    } catch (error) {
      console.error(`[dsh-sculta] deployment failed: ${error?.message || error}`)
      return 1
    }
  }
  console.error(`Unknown command: ${args.command}`)
  printHelp()
  return 2
}

main().then((code) => {
  process.exitCode = code
}, (error) => {
  console.error(`[dsh-sculta] ${error?.stack || error}`)
  process.exitCode = 1
})
