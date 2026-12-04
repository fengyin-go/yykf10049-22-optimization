#!/usr/bin/env node
// 单元测试运行器：用 esbuild 把 TS 测试（含 @/ 别名）打成 ESM，再交给 node:test 执行。
// 不引入额外测试框架依赖，断言统一使用 node:test + node:assert。
import { build } from 'esbuild'
import { rmSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'node_modules', '.test-bundle')
const entryDir = join(root, 'tests')

function collectFiles(dir, suffix) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...collectFiles(full, suffix))
    else if (name.endsWith(suffix)) out.push(full)
  }
  return out
}

const entryPoints = collectFiles(entryDir, '.test.ts')
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

await build({
  entryPoints,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outdir: outDir,
  alias: { '@': join(root, 'src') },
  logLevel: 'warning',
})

const bundles = collectFiles(outDir, '.test.js')
let failed = 0
for (const bundle of bundles) {
  const proc = spawnSync(process.execPath, ['--test', bundle], {
    stdio: 'inherit',
    cwd: root,
  })
  if (proc.status !== 0) failed += 1
}
if (failed) console.error(`\n${failed} 个测试文件未通过`)
process.exit(failed ? 1 : 0)
