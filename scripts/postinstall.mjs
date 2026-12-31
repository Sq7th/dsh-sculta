/**
 * Package install hook: deploy Sculta automatically when dsh-sculta is installed.
 * Skipped when DSH_SCULTA_SKIP_POSTINSTALL=1. Set SCULTA_DEPLOY_IGNORE_ERRORS=1 to
 * keep the install successful even when deployment fails (the plugin retries on load).
 */

import process from 'node:process'
import { deploySculta, resolveDeployment } from '../lib/deploy.js'

if (process.env.DSH_SCULTA_SKIP_POSTINSTALL === '1') {
  process.exit(0)
}

const options = {
  homeDir: process.env.SCULTA_HOME || undefined,
  sourceDir: process.env.SCULTA_SOURCE_DIR || undefined,
  log: (message, level = 'info') => {
    const prefix = level === 'warn' ? '[dsh-sculta][warn]' : '[dsh-sculta]'
    console.error(`${prefix} ${message}`)
  },
}

try {
  const paths = resolveDeployment(options)
  console.error(`[dsh-sculta] installing: deploying Sculta to ${paths.homeDir} ...`)
  const manifest = await deploySculta(options)
  console.error(`[dsh-sculta] deployment ready: ${manifest.cliVersion || manifest.version} at ${manifest.homeDir}`)
} catch (error) {
  console.error(`[dsh-sculta] automatic deployment failed: ${error?.message || error}`)
  console.error('[dsh-sculta] the plugin will retry deployment on first load; you can also run:')
  console.error('  dsh-sculta-deploy deploy')
  if (process.env.SCULTA_DEPLOY_IGNORE_ERRORS !== '1') {
    process.exitCode = 1
  }
}
