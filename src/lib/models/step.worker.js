// Reads a STEP model (CAD) into triangle meshes, off the main thread so the page stays smooth.
// occt-import-js is OpenCASCADE compiled to WebAssembly (LGPL); it loads only when a STEP model
// is needed, the first time.
import occtimportjs from 'occt-import-js'
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url'
import { meshesFromOcct } from './stepMeshes.js'

let occt = null

self.onmessage = async ({ data: { id, bytes } }) => {
  try {
    occt ??= occtimportjs({ locateFile: () => wasmUrl })
    const result = (await occt).ReadStepFile(new Uint8Array(bytes), null)
    if (!result.success) throw new Error('Could not read the STEP file')
    const out = meshesFromOcct(result)
    self.postMessage({ id, ok: true, ...out }, out.meshes.flatMap((m) => [m.positions.buffer, m.normals?.buffer, m.index.buffer].filter(Boolean)))
  } catch (e) {
    self.postMessage({ id, ok: false, error: e.message })
  }
}
