// KiCad library access: footprint files (land pattern, body outline, 3D model reference) and
// 3D models (VRML). The models are the KiCad 3D library (CC-BY-SA 4.0 with an exception for
// designs), read from GitHub's raw file host, which sends CORS headers. The current library
// on GitLab only has STEP files, and jsDelivr refuses the 3D repository (over its 50 MB
// limit), so the WRL files come from the GitHub copy (2020, about 6,200 models). Footprint
// files come from the same copy, or from the current library on GitLab when they are newer.
// Pure parsing helpers plus small fetch helpers with caches; nothing here touches the DOM.

export const RAW_3D = 'https://raw.githubusercontent.com/KiCad/kicad-packages3D/master'
export const RAW_FP = 'https://raw.githubusercontent.com/KiCad/kicad-footprints/master'
// jsDelivr first: a CDN without request limits. It serves most files of these repositories one
// by one but refuses some (403, the repositories are over its size limit); GitHub's file host
// is the fallback, and it limits bursts (429), so it is asked second.
const CDN_3D = 'https://cdn.jsdelivr.net/gh/KiCad/kicad-packages3D@master'
const CDN_FP = 'https://cdn.jsdelivr.net/gh/KiCad/kicad-footprints@master'
const GITLAB_FP = 'https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-footprints/repository/files'

// ---------------- s-expressions ----------------

/** Parse a KiCad s-expression into nested arrays of strings. */
export function parseSexpr(text) {
  const stack = [[]]
  const re = /\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))/gy
  let m
  while ((m = re.exec(text)) && m[0]) {
    if (m[1]) stack.push([])
    else if (m[2]) {
      const done = stack.pop()
      if (!stack.length) break
      stack[stack.length - 1].push(done)
    } else stack[stack.length - 1].push(m[3] != null ? m[3].replace(/\\(.)/g, '$1') : m[4])
  }
  return stack[0][0] ?? null
}

const child = (node, name) => node.find((c) => Array.isArray(c) && c[0] === name)
const children = (node, name) => node.filter((c) => Array.isArray(c) && c[0] === name)
const nums = (node) => (node ? node.slice(1).map(Number).filter((n) => Number.isFinite(n)) : [])
const layerOf = (node) => {
  const l = child(node, 'layer')
  return l ? String(l[1]) : null
}

// ---------------- footprint files ----------------

/**
 * A footprint file -> { pads, fab, courtyard, model } in the part frame (mm, Y up, origin at
 * the footprint origin, which is the pick-and-place point). Pads: [{ pin, x, y, w, h, drill,
 * shape }] without mounting holes; fab and courtyard: bounding boxes or null; model: the first
 * 3D model with its offset (mm), scale and rotation, or null.
 */
export function parseKicadMod(text) {
  const root = parseSexpr(text)
  if (!root || !['footprint', 'module'].includes(root[0])) return null
  const pads = []
  for (const p of children(root, 'pad')) {
    const [, pin, kind, shape] = p
    if (kind === 'np_thru_hole') continue
    const [x = 0, y = 0, a = 0] = nums(child(p, 'at'))
    let [w = 0, h = 0] = nums(child(p, 'size'))
    const turn = Math.round(((((a % 360) + 360) % 360) / 90)) % 2 === 1
    if (turn) [w, h] = [h, w]
    const drill = child(p, 'drill')
    const d = drill ? nums(drill)[0] : null
    pads.push({ pin: pin === '' ? null : String(pin), x: round(x), y: round(-y), w: round(w), h: round(h), shape, drill: kind === 'thru_hole' ? (d ?? 0.8) : null })
  }
  const boxOf = (layer) => {
    const box = emptyBox()
    for (const g of root) {
      if (!Array.isArray(g) || !/^fp_(line|rect|circle|arc|poly)$/.test(g[0]) || layerOf(g) !== layer) continue
      if (g[0] === 'fp_circle') {
        const [cx, cy] = nums(child(g, 'center'))
        const [ex, ey] = nums(child(g, 'end'))
        const r = Math.hypot(ex - cx, ey - cy)
        grow(box, cx - r, -cy - r)
        grow(box, cx + r, -cy + r)
      } else if (g[0] === 'fp_poly') {
        for (const xy of children(child(g, 'pts') ?? [], 'xy')) grow(box, Number(xy[1]), -Number(xy[2]))
      } else {
        for (const key of ['start', 'mid', 'end']) {
          const pt = nums(child(g, key))
          if (pt.length >= 2) grow(box, pt[0], -pt[1])
        }
      }
    }
    return finite(box) ? roundBox(box) : null
  }
  let model = null
  for (const m of children(root, 'model')) {
    if (m.includes('hide') || child(m, 'hide')?.[1] === 'yes') continue
    const xyz = (key) => {
      const n = child(m, key)
      return n ? nums(child(n, 'xyz')) : null
    }
    const at = xyz('at')
    model = {
      path: modelPath(String(m[1])),
      offset: xyz('offset') ?? (at ? at.map((v) => v * 25.4) : [0, 0, 0]),
      scale: xyz('scale') ?? [1, 1, 1],
      rotate: xyz('rotate') ?? [0, 0, 0],
    }
    break
  }
  return { pads, fab: boxOf('F.Fab'), courtyard: boxOf('F.CrtYd'), model }
}

/** "${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step" -> "Package_SO.3dshapes/SOIC-8.wrl" */
export function modelPath(p) {
  return String(p)
    .replace(/^\$\{[A-Z0-9_]+\}\//, '')
    .replace(/^\$\([A-Z0-9_]+\)\//, '')
    .replace(/\.(step|stp|wrl)$/i, '.wrl')
}

const round = (n) => Math.round(n * 1000) / 1000 + 0 // + 0 turns -0 into 0
const emptyBox = () => ({ minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity })
const grow = (b, x, y) => {
  b.minX = Math.min(b.minX, x)
  b.maxX = Math.max(b.maxX, x)
  b.minY = Math.min(b.minY, y)
  b.maxY = Math.max(b.maxY, y)
}
const finite = (b) => Number.isFinite(b.minX) && b.maxX > b.minX && b.maxY > b.minY
const roundBox = (b) => ({ minX: round(b.minX), maxX: round(b.maxX), minY: round(b.minY), maxY: round(b.maxY) })

/** "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm" -> { lib, name } (KiCad library names only). */
export function kicadName(footprint) {
  const m = /^([A-Za-z0-9_.-]+):([A-Za-z0-9_.,+\-]+)$/.exec(String(footprint ?? '').trim())
  return m ? { lib: m[1], name: m[2] } : null
}

// ---------------- 3D models (VRML) ----------------

/** Axis-aligned box of every point in a VRML file, in mm (KiCad VRML units are 0.1 inch). */
export function wrlBox(text) {
  const b = { ...emptyBox(), minZ: Infinity, maxZ: -Infinity }
  for (const m of String(text).matchAll(/point\s*\[([^\]]*)\]/g)) {
    const n = m[1].match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)
    if (!n) continue
    for (let i = 0; i + 2 < n.length; i += 3) {
      const x = Number(n[i]) * 2.54
      const y = Number(n[i + 1]) * 2.54
      const z = Number(n[i + 2]) * 2.54
      grow(b, x, y)
      b.minZ = Math.min(b.minZ, z)
      b.maxZ = Math.max(b.maxZ, z)
    }
  }
  return finite(b) ? b : null
}

const numbers = (s) => {
  const parts = s.split(/[\s,]+/)
  const out = []
  for (const p of parts) if (p !== '') out.push(Number(p))
  return out
}

function material(body) {
  const v = (key, n) => {
    const m = new RegExp(`${key}\\s+([-\\d.e]+)${n === 3 ? '\\s+([-\\d.e]+)\\s+([-\\d.e]+)' : ''}`, 'i').exec(body)
    return m ? m.slice(1, n + 1).map(Number) : null
  }
  return { diffuse: v('diffuseColor', 3) ?? [0.6, 0.6, 0.6], specular: v('specularColor', 3) ?? [0, 0, 0], emissive: v('emissiveColor', 3) ?? [0, 0, 0], shininess: v('shininess', 1)?.[0] ?? 0.2, transparency: v('transparency', 1)?.[0] ?? 0 }
}

/**
 * Fast reader for KiCad's VRML models (exported by StepUp: material definitions, then flat
 * Shapes of IndexedFaceSet triangles). Much faster than a general VRML parser, so large
 * models don't freeze the page, and shapes sharing a material are merged into one mesh.
 * Returns [{ material, positions: Float32Array (triangles, VRML units) }], or null when the
 * file uses anything else (transforms, other geometry), for the general parser to handle.
 */
export function parseKicadWrl(text) {
  const src = String(text)
  if (/\b(Transform|Group|Inline|Switch|LOD|Billboard|IndexedLineSet|PointSet|Box|Sphere|Cylinder|Cone|Extrusion|ElevationGrid)\s*\{/.test(src)) return null
  const materials = new Map()
  const groups = new Map() // material name -> { material, chunks: [] }
  for (const chunk of src.split(/\bShape\s*\{/).slice(1)) {
    let name = null
    const def = /material\s+DEF\s+(\S+)\s+Material\s*\{([^}]*)\}/.exec(chunk)
    if (def) {
      materials.set(def[1], material(def[2]))
      name = def[1]
    } else {
      const use = /material\s+USE\s+(\S+)/.exec(chunk)
      if (use) name = use[1]
      else {
        const inline = /material\s+Material\s*\{([^}]*)\}/.exec(chunk)
        if (inline) {
          // Same properties, same mesh: some models repeat one material inline in every shape.
          name = `#${inline[1].replace(/\s+/g, ' ').trim()}`
          if (!materials.has(name)) materials.set(name, material(inline[1]))
        }
      }
    }
    if (!/IndexedFaceSet/.test(chunk)) continue
    const ci = /coordIndex\s*\[([^\]]*)\]/.exec(chunk)
    const pt = /point\s*\[([^\]]*)\]/.exec(chunk)
    if (!ci || !pt) return null
    const idx = numbers(ci[1])
    const pts = numbers(pt[1])
    const tris = []
    let face = []
    const flush = () => {
      for (let i = 1; i + 1 < face.length; i++) tris.push(face[0], face[i], face[i + 1])
      face = []
    }
    for (const n of idx) {
      if (n < 0) flush()
      else face.push(n)
    }
    flush()
    const pos = new Float32Array(tris.length * 3)
    for (let i = 0; i < tris.length; i++) {
      const k = tris[i] * 3
      if (k + 2 >= pts.length) return null
      pos[i * 3] = pts[k]
      pos[i * 3 + 1] = pts[k + 1]
      pos[i * 3 + 2] = pts[k + 2]
    }
    const key = name ?? '#default'
    if (!groups.has(key)) groups.set(key, { name: key, chunks: [] })
    groups.get(key).chunks.push(pos)
  }
  if (!groups.size) return null
  return [...groups.values()].map((g) => {
    const total = g.chunks.reduce((n, c) => n + c.length, 0)
    const positions = new Float32Array(total)
    let o = 0
    for (const c of g.chunks) (positions.set(c, o), (o += c.length))
    return { material: materials.get(g.name) ?? material(''), positions }
  })
}

/**
 * The model's box after the footprint's scale, rotation and offset, the way KiCad places it:
 * v' = offset + Rz(-z) · Ry(-y) · Rx(-x) · scale · v. Returns { minX, maxX, minY, maxY, maxZ }.
 */
export function placedBox(box, ref = null) {
  const s = ref?.scale ?? [1, 1, 1]
  const [rx, ry, rz] = (ref?.rotate ?? [0, 0, 0]).map((d) => (-d * Math.PI) / 180)
  const o = ref?.offset ?? [0, 0, 0]
  const out = { ...emptyBox(), maxZ: -Infinity }
  for (const x of [box.minX, box.maxX])
    for (const y of [box.minY, box.maxY])
      for (const z of [box.minZ, box.maxZ]) {
        let [px, py, pz] = [x * s[0], y * s[1], z * s[2]]
        ;[py, pz] = [py * Math.cos(rx) - pz * Math.sin(rx), py * Math.sin(rx) + pz * Math.cos(rx)]
        ;[px, pz] = [px * Math.cos(ry) + pz * Math.sin(ry), -px * Math.sin(ry) + pz * Math.cos(ry)]
        ;[px, py] = [px * Math.cos(rz) - py * Math.sin(rz), px * Math.sin(rz) + py * Math.cos(rz)]
        grow(out, px + o[0], py + o[1])
        out.maxZ = Math.max(out.maxZ, pz + o[2])
      }
  return out
}

// ---------------- library index ----------------

let indexPromise = null
/** The list of 3D models that can be downloaded: Map "Lib.3dshapes/Name.wrl" lowercased -> exact path. */
export function loadModelIndex() {
  indexPromise ??= import('../../data/kicad-models.json').then((m) => buildIndex(m.default ?? m))
  return indexPromise
}

/**
 * Index from the JSON list: every model path by its lowercased form without the extension.
 * VRML wins when a model exists in both formats (it loads faster); STEP covers the rest.
 * `libs` merges both, for searching by name.
 */
export function buildIndex(data) {
  const byLower = new Map()
  // Bare model names ("USB_C_Receptacle_GCT_USB4085"), when only one library has that name.
  const byName = new Map()
  const libs = {}
  const add = (lib, n, ext) => {
    const key = `${lib}.3dshapes/${n}`.toLowerCase()
    if (byLower.has(key)) return
    const path = `${lib}.3dshapes/${n}.${ext}`
    byLower.set(key, path)
    const bare = n.toLowerCase()
    byName.set(bare, byName.has(bare) ? null : path)
    ;(libs[lib] ??= []).push(n)
  }
  for (const [lib, names] of Object.entries(data.libs ?? {})) for (const n of names) add(lib, n, 'wrl')
  for (const [lib, names] of Object.entries(data.step ?? {})) for (const n of names) add(lib, n, 'step')
  return { byLower, byName, libs, commit: `${data.commit ?? ''}${data.stepCommit ? `+${data.stepCommit}` : ''}` }
}

/**
 * The KiCad footprint a part names: "Lib:Name", or just "Name" the way KiCad's placement file
 * (.pos) writes it, found by the model of the same name. A common misspelling is forgiven.
 */
export function kicadFootprint(index, footprint) {
  const kn = kicadName(footprint)
  if (kn) return kn
  const bare = String(footprint ?? '').trim().replace(/receptable/gi, 'Receptacle')
  if (!/^[A-Za-z0-9_.,+-]+$/.test(bare)) return null
  const path = index?.byName?.get(bare.toLowerCase())
  const m = path && /^([^/]+)\.3dshapes\/(.+)\.(wrl|step)$/.exec(path)
  return m ? { lib: m[1], name: m[2] } : null
}

/** Exact path for a model name in any common spelling ("Lib/Name", "Lib.3dshapes/Name.step", "Lib:Name"), or null. */
export function findModel(index, name) {
  if (!name) return null
  let p = String(name).trim().replace(/^\$\{[A-Z0-9_]+\}\//, '')
  p = p.replace(/^([A-Za-z0-9_.-]+):/, '$1.3dshapes/').replace(/^([A-Za-z0-9_-]+)\/(?!.*\.3dshapes)/, '$1.3dshapes/')
  p = p.replace(/\.(wrl|step|stp)$/i, '')
  return index.byLower.get(p.toLowerCase()) ?? null
}

export const isStep = (path) => /\.(step|stp)$/i.test(String(path))

// ---------------- fetching (cached) ----------------

const textCache = new Map()
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * GET a text file with a timeout. GitHub's file host answers 429 when asked for many files at
 * once: wait and try again (twice). Only a definite answer (the file, or 404) is cached.
 */
async function getText(url, { timeoutMs = 12000, fetchFn = fetch, retries = 2 } = {}) {
  if (!textCache.has(url)) {
    const job = (async () => {
      for (let attempt = 0; ; attempt++) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
        const t = ctrl && setTimeout(() => ctrl.abort(), timeoutMs)
        let status = 0
        try {
          const res = await fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined)
          status = res.status
          if (res.ok) return { text: await res.text(), final: true }
          if (status === 404 || status === 403 || status === 410) return { text: null, final: true }
        } catch {
          // network error or timeout: maybe temporary
        } finally {
          if (t) clearTimeout(t)
        }
        if (attempt >= retries) return { text: null, final: false }
        await pause(status === 429 ? 1500 * (attempt + 1) : 600)
      }
    })()
    textCache.set(url, job)
    job.then((r) => !r.final && textCache.get(url) === job && textCache.delete(url))
  }
  return (await textCache.get(url)).text
}

/** Footprint file text from the GitHub copy, else the current library on GitLab. Null if neither has it. */
export async function fetchFootprint(lib, name, opts) {
  const file = `${lib}.pretty/${encodeURIComponent(name)}.kicad_mod`
  return (
    (await getText(`${CDN_FP}/${file}`, { ...opts, retries: 0 })) ??
    (await getText(`${RAW_FP}/${file}`, opts)) ??
    getText(`${GITLAB_FP}/${encodeURIComponent(`${lib}.pretty/${name}.kicad_mod`)}/raw?ref=master`, opts)
  )
}

/** Model file text (VRML), or null. */
export async function fetchModel(path, opts) {
  if (isStep(path)) throw new Error('STEP models are read with fetchStep')
  const file = path.split('/').map(encodeURIComponent).join('/')
  return (await getText(`${CDN_3D}/${file}`, { timeoutMs: 20000, ...opts, retries: 0 })) ?? getText(`${RAW_3D}/${file}`, { timeoutMs: 20000, ...opts })
}

const GITLAB_3D = 'https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-packages3D/repository/files'
const stepCache = new Map()
/** A STEP model's bytes from the current KiCad library on GitLab (cached), or null. */
export function fetchStep(path, { timeoutMs = 30000, fetchFn = fetch } = {}) {
  if (!stepCache.has(path)) {
    const job = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
        const t = ctrl && setTimeout(() => ctrl.abort(), timeoutMs)
        try {
          const res = await fetchFn(`${GITLAB_3D}/${encodeURIComponent(path)}/raw?ref=master`, ctrl ? { signal: ctrl.signal } : undefined)
          if (res.ok) return new Uint8Array(await res.arrayBuffer())
          if (res.status === 404) return null
        } catch {
          // network error or timeout: try again
        } finally {
          if (t) clearTimeout(t)
        }
        await pause(1000 * (attempt + 1))
      }
      stepCache.delete(path)
      return null
    })()
    stepCache.set(path, job)
  }
  return stepCache.get(path)
}

/** The footprint that goes with a model path ("Lib.3dshapes/Name.wrl" -> { lib, name }). */
export function footprintForModel(path) {
  const m = /^([^/]+)\.3dshapes\/(.+)\.(wrl|step|stp)$/i.exec(path)
  return m ? { lib: m[1], name: m[2] } : null
}
