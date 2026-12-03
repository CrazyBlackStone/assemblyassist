import { fetchStep } from './kicad.js'

// STEP models (the current KiCad library only has STEP for newer packages, such as USB-C
// receptacles): downloaded from KiCad's GitLab, read in a worker, cached for the session.
// Returns { meshes: [{ positions, normals, index, color }], box } in mm, or null.

let worker = null
let seq = 0
const waiting = new Map()
const parsed = new Map()

// A large model can take a while to read the first time (the reader itself is 7.6 MB).
const PARSE_LIMIT_MS = 60000

function failAll(error) {
  for (const w of waiting.values()) w.reject(error)
  waiting.clear()
  worker?.terminate()
  worker = null
}

function parseInWorker(bytes) {
  if (!worker) {
    worker = new Worker(new URL('./step.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      const w = waiting.get(data.id)
      if (!w) return
      waiting.delete(data.id)
      if (data.ok) w.resolve({ meshes: data.meshes, box: data.box })
      else w.reject(new Error(data.error))
    }
    // The worker or its WebAssembly failed to load: nothing waiting would ever be answered.
    worker.onerror = (e) => failAll(new Error(e?.message || 'The STEP reader failed to load'))
  }
  const id = ++seq
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (waiting.delete(id)) reject(new Error('Reading the STEP model took too long'))
    }, PARSE_LIMIT_MS)
    const done = (fn) => (v) => {
      clearTimeout(t)
      fn(v)
    }
    waiting.set(id, { resolve: done(resolve), reject: done(reject) })
    worker.postMessage({ id, bytes }, [bytes.buffer])
  })
}

/** Without workers (tests, scripts): read it here. */
async function parseHere(bytes) {
  const { default: occtimportjs } = await import('occt-import-js')
  const { meshesFromOcct } = await import('./stepMeshes.js')
  const occt = await occtimportjs()
  const r = occt.ReadStepFile(bytes, null)
  if (!r.success) throw new Error('Could not read the STEP file')
  return meshesFromOcct(r)
}

export function loadStep(path) {
  if (!parsed.has(path)) {
    const job = (async () => {
      const bytes = await fetchStep(path)
      if (!bytes) return null
      try {
        return typeof Worker !== 'undefined' && typeof window !== 'undefined' ? await parseInWorker(bytes.slice()) : await parseHere(bytes)
      } catch {
        parsed.delete(path) // try again next time (a timeout or a reader that failed to load)
        return null
      }
    })()
    parsed.set(path, job)
  }
  return parsed.get(path)
}
