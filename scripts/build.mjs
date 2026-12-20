// Builds the app into the skill folder, so the skill runs it with plain `node`, no npm install:
// skills/pr-xray/app/pr-xray.mjs (CLI + server, one ESM file, no runtime deps) and skills/pr-xray/app/web (UI).
import { build } from 'esbuild'
import { build as viteBuild } from 'vite'
import { readFileSync, rmSync, chmodSync } from 'node:fs'

const OUT = 'skills/pr-xray/app'
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
rmSync(new URL(`../${OUT}`, import.meta.url), { recursive: true, force: true })

await viteBuild({ configFile: new URL('../web/vite.config.ts', import.meta.url).pathname, logLevel: 'warn' })

await build({
  entryPoints: ['src/cli/main.ts'],
  outfile: `${OUT}/pr-xray.mjs`,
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
chmodSync(`${OUT}/pr-xray.mjs`, 0o755)
console.log(`built pr-xray ${pkg.version} → ${OUT}/`)
