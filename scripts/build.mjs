// Builds the publishable package: dist/cli.js (CLI + server, one ESM file, no runtime deps) and dist/web (UI).
import { build } from 'esbuild'
import { build as viteBuild } from 'vite'
import { readFileSync, rmSync, chmodSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true })

await viteBuild({ configFile: new URL('../web/vite.config.ts', import.meta.url).pathname, logLevel: 'warn' })

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: false,
  legalComments: 'none',
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  define: { __VERSION__: JSON.stringify(pkg.version) },
  logLevel: 'warning',
})
chmodSync('dist/cli.js', 0o755)
console.log(`built pr-xray ${pkg.version} → dist/`)
