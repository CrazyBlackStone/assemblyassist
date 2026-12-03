#!/usr/bin/env node
// Writes src/data/kicad-models.json: the names of every KiCad 3D model the app can download,
// grouped by library:
//  - libs: VRML models from KiCad's GitHub copy of the 3D library (2020), the fastest to load;
//  - step: models that only exist as STEP in the current library on GitLab (newer packages,
//    such as USB-C receptacles), read in the browser with occt-import-js.
// Only the file trees are fetched (no model files), so it takes a few seconds:
//   node scripts/kicad-index.mjs

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const out = join(dirname(fileURLToPath(import.meta.url)), '../src/data/kicad-models.json')

function tree(repo, ext) {
  const dir = mkdtempSync(join(tmpdir(), 'kicad3d-'))
  try {
    execFileSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', '--depth', '1', repo, dir], { stdio: 'inherit' })
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 })
    const commit = git('log', '-1', '--format=%h %cs').trim()
    const names = new Map()
    const re = new RegExp(`^([^/]+)\\.3dshapes/([^/]+)\\.${ext}$`)
    for (const path of git('ls-tree', '-r', '--name-only', 'HEAD').split('\n')) {
      const m = re.exec(path)
      if (m) names.set(`${m[1]}/${m[2]}`, [m[1], m[2]])
    }
    return { commit, names }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const wrl = tree('https://github.com/KiCad/kicad-packages3D.git', 'wrl')
const step = tree('https://gitlab.com/kicad/libraries/kicad-packages3D.git', 'step')
const group = (entries) => {
  const libs = {}
  for (const [lib, name] of entries) (libs[lib] ??= []).push(name)
  return libs
}
const stepOnly = [...step.names].filter(([k]) => !wrl.names.has(k)).map(([, v]) => v)
writeFileSync(
  out,
  JSON.stringify({
    source: 'https://github.com/KiCad/kicad-packages3D.git',
    commit: wrl.commit,
    stepSource: 'https://gitlab.com/kicad/libraries/kicad-packages3D.git',
    stepCommit: step.commit,
    license: 'CC-BY-SA 4.0 with design exception (KiCad libraries)',
    count: wrl.names.size,
    stepCount: stepOnly.length,
    libs: group(wrl.names.values()),
    step: group(stepOnly),
  }),
)
console.log(`Wrote ${wrl.names.size} VRML models (${wrl.commit}) and ${stepOnly.length} STEP-only models (${step.commit}) to ${out}`)
