// Turn occt-import-js output into plain typed arrays (transferable from a worker) and the
// model's box in mm. KiCad's STEP models are in millimetres (its VRML models are in 0.1 inch).

export function meshesFromOcct(result) {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity }
  const meshes = result.meshes.map((m) => {
    const positions = Float32Array.from(m.attributes.position.array)
    for (let i = 0; i < positions.length; i += 3) {
      box.minX = Math.min(box.minX, positions[i])
      box.maxX = Math.max(box.maxX, positions[i])
      box.minY = Math.min(box.minY, positions[i + 1])
      box.maxY = Math.max(box.maxY, positions[i + 1])
      box.minZ = Math.min(box.minZ, positions[i + 2])
      box.maxZ = Math.max(box.maxZ, positions[i + 2])
    }
    return {
      positions,
      normals: m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null,
      index: Uint32Array.from(m.index.array),
      color: m.color ?? [0.6, 0.6, 0.6],
    }
  })
  return { meshes, box: Number.isFinite(box.minX) ? box : null }
}
