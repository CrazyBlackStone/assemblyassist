#!/usr/bin/env node
// Writes src/data/kicad-models.json: the names of every KiCad 3D model (VRML) the app can
// download, grouped by library. Only the file tree is fetched (no model files), so it takes a
// few seconds:
//   node scripts/kicad-index.mjs
// The 3D view, the setup model check and the AI name check use this list, so a model name is
// only ever used when the file exists.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = 'https://github.com/KiCad/kicad-packages3D.git'
const out = join(dirname(fileURLToPath(import.meta.url)), '../src/data/kicad-models.json')
const dir = mkdtempSync(join(tmpdir(), 'kicad3d-'))
try {
  execFileSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', '--depth', '1', REPO, dir], { stdio: 'inherit' })
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const commit = git('log', '-1', '--format=%h %cs').trim()
  const libs = {}
  for (const path of git('ls-tree', '-r', '--name-only', 'HEAD').split('\n')) {
    const m = /^([^/]+)\.3dshapes\/([^/]+)\.wrl$/.exec(path)
    if (m) (libs[m[1]] ??= []).push(m[2])
  }
  const count = Object.values(libs).reduce((n, l) => n + l.length, 0)
  writeFileSync(out, JSON.stringify({ source: REPO, commit, license: 'CC-BY-SA 4.0 with design exception (KiCad libraries)', count, libs }))
  console.log(`Wrote ${count} models in ${Object.keys(libs).length} libraries (${commit}) to ${out}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
