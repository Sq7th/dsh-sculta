/**
 * Package prepare hook (runs for git-dependency installs): same automatic
 * deployment as postinstall, without failing source checkouts that lack a
 * Rust toolchain yet — the plugin retries on first load.
 */

import process from 'node:process'
import { deploySculta } from '../lib/deploy.js'

if (process.env.DSH_SCULTA_SKIP_POSTINSTALL === '1') {
  process.exit(0)
}

try {
  const manifest = await deploySculta({
    homeDir: process.env.SCULTA_HOME || undefined,
    sourceDir: process.env.SCULTA_SOURCE_DIR || undefined,
    log: (message, level = 'info') => {
      const prefix = level === 'warn' ? '[dsh-sculta][warn]' : '[dsh-sculta]'
      console.error(`${prefix} ${message}`)
    },
  })
  console.error(`[dsh-sculta] deployment ready: ${manifest.cliVersion || manifest.version}`)
} catch (error) {
  console.error(`[dsh-sculta] prepare deployment failed: ${error?.message || error}`)
  console.error('[dsh-sculta] will retry on first plugin load; run `dsh-sculta-deploy deploy` to retry now')
}
