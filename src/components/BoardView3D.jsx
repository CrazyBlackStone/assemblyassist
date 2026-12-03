import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js'
import { packageGeometry, packageExtent, toBoard, markerOutside } from '../lib/bom/packages.js'
import { RAW_3D, kicadName, fetchModel, fetchFootprint, parseKicadMod, parseKicadWrl, loadModelIndex, findModel, isStep } from '../lib/models/kicad.js'
import { loadStep } from '../lib/models/step.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { STATUS } from '../state/projects.js'
import { Icon } from './ui.jsx'

// Panel 2: the board in 3D. The slab is textured with the rendered Gerbers (top and bottom);
// every part is a model built from its pads and package dimensions (body size and seated
// height). Placed parts sit on the board, the current part hovers and lands when placed.
// Board coordinates: mm, X right, Y up, Z out of the top surface.

const T = 1.6 // board thickness, mm
const TILT = 0.2 // camera tilt from straight down (rad): enough to read heights, little parallax

/** How high the current part hovers: clear of its pads, in proportion to its size. */
const hoverFor = (ex, g) => Math.min(3.2, Math.max(1.0, Math.hypot(ex.w, ex.h) * 0.35 + g.height))

/**
 * Amber marker on the board, just outside the footprint, where the part's mark must go:
 * a dot at the pin-1 corner, or a bar at the banded end (cathode, + or −). It sits outside
 * the part so it stays visible while the part hovers above its pads.
 */
function targetMark(g, ex) {
  const m = markerOutside(g, ex)
  if (!m) return null
  const mat = new THREE.MeshBasicMaterial({ color: '#ffb000', transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide })
  const mesh = new THREE.Mesh(m.shape === 'dot' ? new THREE.CircleGeometry(m.r, 32) : new THREE.PlaneGeometry(m.w, m.h), mat)
  mesh.position.set(m.x, m.y, 0.04)
  mesh.renderOrder = 3
  mesh.visible = false
  return mesh
}

const MAT = {
  metal: () => new THREE.MeshStandardMaterial({ color: '#dfe3e8', metalness: 0.95, roughness: 0.28 }),
  gold: () => new THREE.MeshStandardMaterial({ color: '#e6bd62', metalness: 0.95, roughness: 0.32 }),
  black: () => new THREE.MeshStandardMaterial({ color: '#1d1d20', metalness: 0.05, roughness: 0.55 }),
  ceramic: () => new THREE.MeshStandardMaterial({ color: '#b99872', metalness: 0, roughness: 0.65 }),
  grey: () => new THREE.MeshStandardMaterial({ color: '#4a4a4f', metalness: 0.1, roughness: 0.6 }),
  tant: () => new THREE.MeshStandardMaterial({ color: '#d9a52b', metalness: 0, roughness: 0.45 }),
  tantBand: () => new THREE.MeshStandardMaterial({ color: '#7d5612', roughness: 0.5 }),
  led: () => new THREE.MeshPhysicalMaterial({ color: '#f4f2ea', roughness: 0.25, transmission: 0.2, thickness: 0.5 }),
  ledMark: () => new THREE.MeshStandardMaterial({ color: '#30d158', roughness: 0.4 }),
  band: () => new THREE.MeshStandardMaterial({ color: '#d7d9de', roughness: 0.4 }),
  dimple: () => new THREE.MeshStandardMaterial({ color: '#3b3c42', roughness: 0.4 }),
  beige: () => new THREE.MeshStandardMaterial({ color: '#dccba4', roughness: 0.55 }),
  steel: () => new THREE.MeshStandardMaterial({ color: '#aab0b8', metalness: 0.85, roughness: 0.35 }),
  alu: () => new THREE.MeshStandardMaterial({ color: '#c9ced6', metalness: 0.8, roughness: 0.3 }),
  pcb: () => new THREE.MeshStandardMaterial({ color: '#1f2a33', metalness: 0.05, roughness: 0.6 }),
}

function box(group, w, h, d, x, y, z0, mat, radius = 0) {
  const geo = radius > 0 ? new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d)
  const m = new THREE.Mesh(geo, mat)
  m.position.set(x, y, z0 + d / 2)
  m.castShadow = true
  m.receiveShadow = true
  group.add(m)
  return m
}

function cyl(group, r, d, x, y, z0, mat) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d, 32), mat)
  m.rotation.x = Math.PI / 2
  m.position.set(x, y, z0 + d / 2)
  m.castShadow = true
  group.add(m)
  return m
}

/** Cylinder lying along X (axial parts) or standing along Y (disc capacitors). */
function cylAlong(group, r, len, x, y, z, axis, mat) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 32), mat)
  if (axis === 'x') m.rotation.z = Math.PI / 2
  m.position.set(x, y, z)
  m.castShadow = true
  group.add(m)
  return m
}

/** Wire between two points (leads of through-hole parts). */
function wire(group, a, b, r, mat) {
  const A = new THREE.Vector3(...a)
  const B = new THREE.Vector3(...b)
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, A.distanceTo(B), 12), mat)
  m.position.copy(A).add(B).multiplyScalar(0.5)
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize())
  group.add(m)
}

/** Build a part model in its own frame (pads and body from packageGeometry, Z up from the board). */
function buildModel(part, g) {
  const model = new THREE.Group()
  const { w, h, cx, cy } = g.body
  const H = g.height
  const markMats = []
  const mk = g.mark
  const along = w >= h // terminations at the ends of the long axis

  if (!['header'].includes(g.style)) {
    for (const p of g.pads) {
      if (p.drill) continue
      box(model, p.w * 0.85, p.h * 0.85, 0.05, p.x, p.y, 0, MAT.metal())
    }
  }

  const caps = (bodyMat, capMat = MAT.metal()) => {
    const capL = (along ? w : h) * 0.2
    box(model, along ? w - 2 * capL : w, along ? h : h - 2 * capL, H * 0.98, cx, cy, 0, bodyMat, 0.04)
    for (const s of [-1, 1]) box(model, along ? capL : w, along ? h : capL, H, along ? cx + s * (w / 2 - capL / 2) : cx, along ? cy : cy + s * (h / 2 - capL / 2), 0, capMat, 0.04)
  }

  switch (g.style) {
    case 'res':
      caps(MAT.black())
      break
    case 'cap':
      caps(MAT.ceramic())
      break
    case 'ind':
      caps(MAT.grey())
      break
    case 'led': {
      box(model, w, h, H * 0.55, cx, cy, 0, MAT.band(), 0.04)
      box(model, w * 0.8, h * 0.8, H * 0.45, cx, cy, H * 0.55, MAT.led(), 0.08)
      if (mk) markMats.push(box(model, w * 0.1, h * 0.8, 0.02, mk.x, mk.y, H, MAT.ledMark()).material)
      break
    }
    case 'tant':
      box(model, w * 0.88, h, H, cx, cy, 0, MAT.tant(), 0.06)
      if (mk) markMats.push(box(model, w * 0.14, h * 0.96, 0.03, mk.x, mk.y, H, MAT.tantBand()).material)
      break
    case 'diode':
      box(model, w * 0.72, h, H, cx, cy, 0.05, MAT.black(), 0.06)
      if (mk) markMats.push(box(model, w * 0.1, h * 0.96, 0.03, mk.x, mk.y, H + 0.05, MAT.band()).material)
      break
    case 'elec': {
      if (!g.tht) box(model, w, h, 0.5, cx, cy, 0, MAT.black(), 0.05)
      cyl(model, w * 0.48, H - 0.5, cx, cy, 0.5, g.tht ? MAT.black() : MAT.alu()).material.color.set(g.tht ? '#1f2b4a' : '#c9ced6')
      if (mk) markMats.push(box(model, w * 0.14, h * 0.7, 0.03, mk.x, mk.y, H, MAT.dimple()).material)
      break
    }
    case 'ic': {
      // Gull-wing leads: from the body edge out to each pad.
      for (const p of g.pads) {
        const outX = Math.abs(p.x - cx) > w / 2 - 0.05
        const outY = Math.abs(p.y - cy) > h / 2 - 0.05
        if (!outX && !outY) continue
        if (outX) {
          const edge = cx + Math.sign(p.x - cx) * (w / 2)
          const tip = p.x + Math.sign(p.x - cx) * (p.w * 0.35)
          box(model, Math.abs(tip - edge), Math.min(p.h * 0.75, 0.5), 0.18, (tip + edge) / 2, p.y, 0.04, MAT.metal())
        } else {
          const edge = cy + Math.sign(p.y - cy) * (h / 2)
          const tip = p.y + Math.sign(p.y - cy) * (p.h * 0.35)
          box(model, Math.min(p.w * 0.75, 0.5), Math.abs(tip - edge), 0.18, p.x, (tip + edge) / 2, 0.04, MAT.metal())
        }
      }
      box(model, w, h, H - 0.1, cx, cy, 0.1, MAT.black(), Math.min(w, h) * 0.04)
      if (mk) markMats.push(cyl(model, Math.max(0.18, Math.min(w, h) * 0.09), 0.02, mk.x, mk.y, H, MAT.dimple()).material)
      break
    }
    case 'axial':
    case 'axial-diode': {
      const lead = MAT.metal()
      const [p1, p2] = g.pads
      if (g.vertical) {
        cyl(model, w / 2, H - 1, p1.x, p1.y, 0.5, g.style === 'axial' ? MAT.beige() : MAT.black())
        wire(model, [p1.x, p1.y, H - 0.5], [p2.x, p2.y, H - 0.5], 0.3, lead)
        wire(model, [p2.x, p2.y, -2], [p2.x, p2.y, H - 0.5], 0.3, lead)
      } else {
        const zc = h / 2 + 0.3
        cylAlong(model, h / 2, w, cx, cy, zc, 'x', g.style === 'axial' ? MAT.beige() : MAT.black())
        for (const p of [p1, p2]) {
          const end = cx + Math.sign(p.x - cx) * (w / 2)
          wire(model, [p.x, p.y, -2], [p.x, p.y, zc], 0.3, lead)
          wire(model, [p.x, p.y, zc], [end, cy, zc], 0.3, lead)
        }
        if (g.style === 'axial-diode' && mk) markMats.push(cylAlong(model, h / 2 + 0.02, w * 0.1, mk.x, cy, zc, 'x', MAT.band()).material)
      }
      break
    }
    case 'disc': {
      const [p1, p2] = g.pads
      const m = cylAlong(model, w / 2, h, cx, cy, 1.5 + w / 2, 'y', MAT.tant())
      m.material.color.set('#e0a23a')
      for (const p of [p1, p2]) wire(model, [p.x, p.y, -2], [p.x, p.y, 1.5 + w * 0.2], 0.25, MAT.metal())
      break
    }
    case 'film':
      box(model, w, h, H, cx, cy, 0.3, MAT.beige(), 0.3).material.color.set('#c9455b')
      break
    case 'header': {
      box(model, w, h, 2.5, cx, cy, 0, MAT.black(), 0.15)
      for (const p of g.pads) box(model, 0.64, 0.64, 11.5, p.x, p.y, -3, MAT.gold())
      if (mk) markMats.push(box(model, 1.2, 1.2, 0.02, mk.x, mk.y, 2.5, MAT.dimple()).material)
      break
    }
    case 'switch':
      box(model, w, h, H, cx, cy, 0, MAT.steel(), 0.2)
      cyl(model, Math.min(w, h) * 0.29, 1.5, cx, cy, H, MAT.black())
      break
    case 'usb':
      box(model, w, h, H, cx, cy, 0, MAT.steel(), Math.min(H, w, h) * 0.3)
      break
    case 'module': {
      // An RF module: its own small board, a metal can over the pins, a bare antenna end.
      const base = Math.min(0.8, H * 0.3)
      box(model, w, h, base, cx, cy, 0, MAT.pcb(), 0.1)
      const sh = g.shield ?? { w: w * 0.9, h: h * 0.9, cx, cy }
      box(model, sh.w, sh.h, H - base, sh.cx, sh.cy, base, MAT.steel(), 0.25)
      // Antenna: a gold meander on the bare end, when the can leaves one.
      const [aw, ah] = [w - sh.w, h - sh.h]
      if (Math.max(aw, ah) > 2) {
        const alongY = ah > aw
        const span = alongY ? (h - sh.h) * 0.7 : (w - sh.w) * 0.7
        const mid = alongY ? cy + Math.sign(cy - sh.cy || 1) * (h / 2 - (h - sh.h) / 2) : cx + Math.sign(cx - sh.cx || 1) * (w / 2 - (w - sh.w) / 2)
        const across = (alongY ? w : h) * 0.8
        for (let i = 0; i < 4; i++) {
          const t = -span / 2 + (span * (i + 0.5)) / 4
          if (alongY) box(model, across, 0.25, 0.04, cx, mid + t, base, MAT.gold())
          else box(model, 0.25, across, 0.04, mid + t, cy, base, MAT.gold())
        }
      }
      break
    }
    case 'fpc': {
      const deep = h < w
      box(model, w, h, H * 0.7, cx, cy, 0, MAT.beige(), 0.05)
      box(model, deep ? w * 0.96 : w * 0.4, deep ? h * 0.4 : h * 0.96, H * 0.3, deep ? cx : cx - w * 0.28, deep ? cy - h * 0.28 : cy, H * 0.7, MAT.black(), 0.04)
      if (mk) markMats.push(cyl(model, 0.2, 0.02, mk.x, mk.y, H, MAT.dimple()).material)
      break
    }
    default:
      box(model, w, h, H, cx, cy, 0, ['connector'].includes(g.style) ? MAT.black() : MAT.grey(), 0.08)
      if (mk) markMats.push(cyl(model, Math.max(0.18, Math.min(w, h) * 0.08), 0.02, mk.x, mk.y, H, MAT.dimple()).material)
  }
  return { model, markMats }
}

// Real 3D models from the KiCad library (CC-BY-SA 4.0): see src/lib/models/kicad.js for where
// they come from. Setup decides each part's model and measures it against the pads
// (project.models); the view places it with its footprint's transform, then the turn and shift
// the fit check worked out. Parts whose model didn't fit keep the model built from their pads.
const sceneCache = new Map() // model path -> Promise<THREE.Group | null>
const yieldToPage = () => new Promise((r) => setTimeout(r, 0))

/** Meshes from the fast KiCad VRML reader: one mesh per material, VRML units, Phong like VRML. */
function sceneFromParts(parts) {
  const group = new THREE.Group()
  for (const { material: m, positions } of parts) {
    let geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo = toCreasedNormals(geo, 0.5) // KiCad models use creaseAngle 0.5: flat faces, round cylinders
    // VRML colours are sRGB, as three's own VRML loader reads them.
    const srgb = (c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace)
    const mat = new THREE.MeshPhongMaterial({
      color: srgb(m.diffuse),
      specular: srgb(m.specular),
      emissive: srgb(m.emissive),
      shininess: Math.max(1, m.shininess * 128),
      transparent: m.transparency > 0,
      opacity: 1 - m.transparency,
      side: THREE.DoubleSide,
    })
    group.add(new THREE.Mesh(geo, mat))
  }
  return group
}

/** Meshes read from a STEP model (mm), coloured as the model says. */
function sceneFromStep(step) {
  const group = new THREE.Group()
  for (const m of step.meshes) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3))
    if (m.normals) geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3))
    geo.setIndex(new THREE.BufferAttribute(m.index, 1))
    if (!m.normals) geo.computeVertexNormals()
    const [r, g, b] = m.color
    const grey = Math.abs(r - g) < 0.05 && Math.abs(g - b) < 0.05 && r > 0.45 // metal shells and pins
    group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace), metalness: grey ? 0.75 : 0.05, roughness: grey ? 0.35 : 0.6 })))
  }
  return group
}

function loadScene(path) {
  if (!sceneCache.has(path) && isStep(path)) sceneCache.set(path, loadStep(path).then((st) => (st ? sceneFromStep(st) : null)))
  if (!sceneCache.has(path)) {
    sceneCache.set(
      path,
      fetchModel(path).then(async (text) => {
        if (!text) return null
        await yieldToPage() // one model at a time between frames, so the page stays responsive
        try {
          const parts = parseKicadWrl(text)
          return parts ? sceneFromParts(parts) : new VRMLLoader().parse(text, `${RAW_3D}/${path.split('/')[0]}/`)
        } catch {
          return null
        }
      }),
    )
  }
  return sceneCache.get(path)
}

const IDENTITY = { offset: [0, 0, 0], scale: [1, 1, 1], rotate: [0, 0, 0] }

/** A KiCad model in the part frame. VRML units are 0.1 inch; KiCad turns models by -x, -y, -z in Z·Y·X order. */
async function kicadModel(decision) {
  const scene = await loadScene(decision.path)
  if (!scene) return null
  const t = decision.transform ?? IDENTITY
  const inner = scene.clone(true)
  const unit = isStep(decision.path) ? 1 : 2.54 // STEP is in mm, KiCad's VRML in 0.1 inch
  inner.scale.set(unit * t.scale[0], unit * t.scale[1], unit * t.scale[2])
  inner.rotation.set((-t.rotate[0] * Math.PI) / 180, (-t.rotate[1] * Math.PI) / 180, (-t.rotate[2] * Math.PI) / 180, 'ZYX')
  inner.position.set(t.offset[0], t.offset[1], t.offset[2])
  const holder = new THREE.Group()
  holder.add(inner)
  const a = decision.adjust
  if (a) {
    holder.rotation.z = ((a.rot ?? 0) * Math.PI) / 180
    holder.position.set(a.dx ?? 0, a.dy ?? 0, 0)
  }
  holder.userData.shared = true
  holder.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true
      o.receiveShadow = true
    }
  })
  return holder
}

/** Before setup has checked the models (older projects): the model the footprint names, unchecked. */
const byName = new Map()
function decisionByName(footprint) {
  const kn = kicadName(footprint)
  if (!kn) return null
  const key = `${kn.lib}:${kn.name}`
  if (!byName.has(key)) {
    byName.set(
      key,
      (async () => {
        const index = await loadModelIndex()
        const text = await fetchFootprint(kn.lib, kn.name)
        const fp = text ? parseKicadMod(text) : null
        const own = fp?.model && findModel(index, fp.model.path)
        if (own) return { path: own, transform: fp.model }
        const direct = findModel(index, `${kn.lib}.3dshapes/${kn.name}.wrl`)
        return direct ? { path: direct } : null
      })(),
    )
  }
  return byName.get(key)
}

async function svgTexture(svg, vb, maxPx, renderer) {
  const [, , vw, vh] = vb
  const s = maxPx / Math.max(vw, vh)
  const W = Math.round(vw * s)
  const H = Math.round(vh * s)
  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg ', `<svg width="${W}" height="${H}" `))}`
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  canvas.getContext('2d').drawImage(img, 0, 0, W, H)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy()
  return tex
}

/** Texture for boards without Gerbers: soldermask with each part's pads. */
function padsTexture(board, vb, side, renderer) {
  const [vx, vy, vw, vh] = vb
  const s = 1600 / Math.max(vw, vh)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(vw * s)
  canvas.height = Math.round(vh * s)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0d3a2b'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#d8b45a'
  for (const p of Object.values(board.parts)) {
    if (!p.loc) continue
    const g = packageGeometry(p)
    for (const pad of g.pads) {
      if (!pad.drill && (p.loc.side === 'bottom') !== (side === 'bottom')) continue
      const c = toBoard(pad, p.loc)
      const px = side === 'bottom' ? vx + vw - c.x + vx : c.x // bottom view is mirrored
      const X = (px - vx) * s
      const Y = (-c.y - vy) * s
      const r = Math.max(pad.w, pad.h) * s * 0.5
      ctx.fillRect(X - r * (pad.w / Math.max(pad.w, pad.h)), Y - r * (pad.h / Math.max(pad.w, pad.h)), 2 * r * (pad.w / Math.max(pad.w, pad.h)), 2 * r * (pad.h / Math.max(pad.w, pad.h)))
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy()
  return tex
}

/** A rounded rectangular outline around a part's footprint (its highlight). */
function frameGeometry(w, h, boardSpan) {
  const t = Math.min(0.6, Math.max(0.14, boardSpan * 0.005)) // line width
  const m = Math.max(0.25, Math.min(w, h) * 0.15) // gap to the part
  const rr = (W, H, r) => {
    const sh = new THREE.Shape()
    const x = -W / 2
    const y = -H / 2
    sh.moveTo(x + r, y)
    sh.lineTo(x + W - r, y)
    sh.quadraticCurveTo(x + W, y, x + W, y + r)
    sh.lineTo(x + W, y + H - r)
    sh.quadraticCurveTo(x + W, y + H, x + W - r, y + H)
    sh.lineTo(x + r, y + H)
    sh.quadraticCurveTo(x, y + H, x, y + H - r)
    sh.lineTo(x, y + r)
    sh.quadraticCurveTo(x, y, x + r, y)
    return sh
  }
  const W = w + 2 * (m + t)
  const H = h + 2 * (m + t)
  const outer = rr(W, H, Math.min(W, H) * 0.25)
  outer.holes.push(rr(W - 2 * t, H - 2 * t, Math.max(0.01, Math.min(W, H) * 0.25 - t)))
  return new THREE.ShapeGeometry(outer, 6)
}

/** Dispose geometry and materials, except shared library models (cached across boards). */
function disposeTree(obj) {
  if (obj.userData.shared) return
  obj.geometry?.dispose?.()
  if (obj.material) [].concat(obj.material).forEach((m) => (m.map?.dispose?.(), m.dispose?.()))
  for (const c of obj.children) disposeTree(c)
}

const easeOutBack = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2

export default function BoardView3D({ project, side = 'top', highlightRef = null, activeRef = null, calibrateRef = null, reviewItems = null, viewCmd = null, focusRef = null, onPick, onFlip, onRotate = null, onHeading = null, compact = false, modelsPending = false }) {
  const mountRef = useRef(null)
  const labelsRef = useRef(null)
  const eng = useRef(null)
  const props = useRef({})
  const [follow, setFollow] = useState(!compact)
  props.current = { project, side, highlightRef, activeRef, calibrateRef, reviewItems, onPick, onHeading, follow, compact, modelsPending }

  const { board, render } = project
  const vb = render.viewBox
  const boardKey = `${board.id}:${vb.join(',')}:${render.svg?.length ?? 0}:${render.svgBottom?.length ?? 0}:${project.models?.checkedAt ?? 0}`

  // ---------- renderer, camera, controls, loop ----------
  useEffect(() => {
    const el = mountRef.current
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.NeutralToneMapping // keeps soldermask green and pads gold
    renderer.toneMappingExposure = 1.0
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    // Lighting tuned for reading parts against the board: a key light from the upper left for
    // shape and shadows, little fill, so the soldermask stays deep green and parts stand out.
    scene.add(new THREE.HemisphereLight('#ffffff', '#30343a', 0.22))
    const key = new THREE.DirectionalLight('#ffffff', 1.05)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.bias = -0.0004
    scene.add(key, key.target)
    const under = new THREE.DirectionalLight('#ffffff', 0.9)
    scene.add(under, under.target)
    // A soft spotlight that follows the current part, so it stands out from the board.
    const spot = new THREE.SpotLight('#ffffff', 0, 0, 0.3, 0.7, 0)
    scene.add(spot, spot.target)

    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000)
    camera.up.set(0, 0, 1)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.12
    controls.screenSpacePanning = true
    controls.zoomToCursor = true
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }

    const e = { renderer, scene, camera, controls, key, under, spot, parts: new Map(), hits: [], boardGroup: null, pivot: null, anim: null, flipAnim: null, clock: new THREE.Clock(), fit: 50, center: new THREE.Vector3(), viewDir: new THREE.Vector3(0, -Math.sin(TILT), Math.cos(TILT)), prevStatus: {}, labels: new Map() }
    eng.current = e

    const resize = () => {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) return
      renderer.setSize(r.width, r.height, false)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      camera.aspect = r.width / r.height
      camera.updateProjectionMatrix()
      if (!e.size || e.userMoved) return
      const cur = props.current.project.current
      if (props.current.follow && cur && e.parts.has(cur)) focusPart(e, cur, { follow: true, animate: false })
      else frame(e, e.side ?? 'top', props.current.project.settings.viewRotation ?? 0, false)
    }
    controls.addEventListener('start', () => (e.userMoved = true))
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    resize()

    // click = pick, double-click = zoom to that part
    let down = null
    const pickAt = (ev) => {
      const r = renderer.domElement.getBoundingClientRect()
      const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1)
      const ray = new THREE.Raycaster()
      ray.setFromCamera(ndc, camera)
      const hit = ray.intersectObjects(e.hits, false)[0]
      return hit?.object.userData.ref ?? null
    }
    const onDown = (ev) => (down = { x: ev.clientX, y: ev.clientY })
    const onUp = (ev) => {
      if (!down || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) return
      const ref = pickAt(ev)
      if (ref) props.current.onPick?.(ref)
    }
    const onDbl = (ev) => {
      const ref = pickAt(ev)
      if (ref) focusPart(e, ref, { close: true })
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)
    renderer.domElement.addEventListener('dblclick', onDbl)

    let raf
    const loop = () => {
      raf = requestAnimationFrame(loop)
      tick(e, props.current, labelsRef.current)
      controls.update()
      renderer.render(scene, camera)
    }
    loop()

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      renderer.domElement.removeEventListener('dblclick', onDbl)
      disposeTree(scene)
      pmrem.dispose()
      renderer.dispose()
      el.removeChild(renderer.domElement)
      eng.current = null
    }
  }, [])

  // ---------- board slab and part models ----------
  useEffect(() => {
    const e = eng.current
    if (!e) return
    let cancelled = false
    if (e.pivot) {
      e.scene.remove(e.pivot)
      disposeTree(e.pivot)
    }
    // The board turns over about its own Y axis (left and right swap, like turning a real
    // board over), so the pivot sits at the board's centre.
    const group = new THREE.Group()
    const pivot = new THREE.Group()
    pivot.add(group)
    e.boardGroup = group
    e.pivot = pivot
    e.scene.add(pivot)
    e.parts.clear()
    e.hits = []

    const [vx, vy, vw, vh] = vb
    const cx = vx + vw / 2
    const cy = -(vy + vh / 2)
    e.center.set(cx, cy, 0)
    e.size = { w: vw, h: vh }
    pivot.position.set(cx, cy, 0)
    group.position.set(-cx, -cy, 0)
    pivot.rotation.y = props.current.side === 'bottom' ? Math.PI : 0
    e.flipAnim = null
    const edge = new THREE.MeshStandardMaterial({ color: '#36412f', roughness: 0.8 })
    const top = new THREE.MeshStandardMaterial({ color: '#0d3a2b', roughness: 0.62, metalness: 0, envMapIntensity: 0.22, alphaTest: 0.5, transparent: true })
    const bottom = top.clone()
    const slab = new THREE.Mesh(new THREE.BoxGeometry(vw, vh, T), [edge, edge, edge, edge, top, bottom])
    slab.position.set(cx, cy, 0)
    slab.receiveShadow = true
    group.add(slab)
    ;(async () => {
      try {
        const tTop = render.svg ? await svgTexture(render.svg, vb, 2048, e.renderer) : padsTexture(board, vb, 'top', e.renderer)
        const tBot = render.svgBottom ? await svgTexture(render.svgBottom, vb, 2048, e.renderer) : padsTexture(board, vb, 'bottom', e.renderer)
        if (cancelled) return
        top.map = tTop
        bottom.map = tBot
        // Slightly darker than the raw render: a deep green board makes pads and parts stand out.
        top.color.set('#bfc8c3')
        bottom.color.set('#bfc8c3')
        top.needsUpdate = bottom.needsUpdate = true
      } catch {
        // keep the plain soldermask colour
      }
    })()

    for (const p of Object.values(board.parts)) {
      if (!p.loc) continue
      const g = packageGeometry(p)
      const ex = packageExtent(g)
      const place = new THREE.Group()
      place.position.set(p.loc.x, p.loc.y, p.loc.side === 'bottom' ? -T / 2 : T / 2)
      place.rotation.z = (p.loc.rot * Math.PI) / 180
      if (p.loc.side === 'bottom') place.scale.set(-1, 1, -1)
      const { model, markMats } = buildModel(p, g)
      place.add(model)
      const r = Math.max(Math.hypot(ex.w, ex.h) / 2, 0.8)
      const ringMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })
      const ring = new THREE.Mesh(frameGeometry(ex.w, ex.h, Math.max(vw, vh)), ringMat)
      ring.position.set(ex.cx, ex.cy, 0.04)
      place.add(ring)
      const hit = new THREE.Mesh(new THREE.BoxGeometry(ex.w + 0.6, ex.h + 0.6, Math.max(g.height, 0.6) + hoverFor(ex, g)), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }))
      hit.position.set(ex.cx, ex.cy, (Math.max(g.height, 0.6) + hoverFor(ex, g)) / 2)
      hit.userData.ref = p.ref
      place.add(hit)
      e.hits.push(hit)
      const target = targetMark(g, ex)
      if (target) place.add(target)
      group.add(place)
      const entry = { place, model, ring, ringMat, markMats, target, g, ex, r, loc: p.loc, side: p.loc.side, hover: hoverFor(ex, g), landing: null }
      e.parts.set(p.ref, entry)
      // Swap in the KiCad library model when setup found one that fits; keep the built model otherwise.
      const decision = project.models?.byRef?.[p.ref]
      // While Setup is still checking the models, show the built ones (the view redraws when the check is saved).
      const pending = decision ? (decision.status === 'kicad' && decision.path ? kicadModel(decision) : null) : props.current.modelsPending ? null : decisionByName(p.footprint)?.then((d) => (d ? kicadModel(d) : null))
      pending?.then((holder) => {
        if (!holder || cancelled) return
        entry.model.clear()
        entry.model.add(holder)
        entry.markMats = []
        entry.real3d = true
      })
    }

    // Lights and shadow camera sized to the board.
    const span = Math.max(vw, vh)
    e.key.position.set(cx - span * 0.6, cy - span * 0.9, span * 1.6)
    e.key.target.position.set(cx, cy, 0)
    e.under.position.set(cx + span * 0.5, cy - span * 0.6, -span * 1.6)
    e.under.target.position.set(cx, cy, 0)
    const sc = e.key.shadow.camera
    sc.left = sc.bottom = -span
    sc.right = sc.top = span
    sc.near = 1
    sc.far = span * 5
    sc.updateProjectionMatrix()
    e.fit = fitDistance(e)
    e.controls.minDistance = 3
    e.controls.maxDistance = e.fit * 4
    e.prevStatus = { ...project.status }
    const cur = props.current.project.current
    if (props.current.follow && cur && e.parts.has(cur)) {
      frame(e, props.current.side, project.settings.viewRotation ?? 0, false)
      focusPart(e, cur, { follow: true, animate: false })
    } else frame(e, props.current.side, project.settings.viewRotation ?? 0, false)
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardKey])

  // ---------- part states ----------
  useEffect(() => {
    const e = eng.current
    if (!e) return
    const now = performance.now()
    const review = Object.fromEntries((reviewItems ?? []).map((i) => [i.ref, i.status]))
    for (const [ref, pt] of e.parts) {
      const st = project.status[ref]
      const isCur = ref === project.current
      const wasPlaced = e.prevStatus[ref] === STATUS.placed
      pt.model.visible = st === STATUS.placed || isCur
      if (st === STATUS.placed && !wasPlaced) pt.landing = now
      if (st !== STATUS.placed) pt.landing = null
      const v = project.verifications[ref]
      const rv = review[ref]
      let color = null
      if (rv === 'ok') color = '#30d158'
      else if (rv === 'problem') color = '#ff453a'
      else if (rv === 'unclear' || rv === 'error') color = '#ffc61a'
      else if (v?.verdict === 'problem' && v.user !== 'ok') color = '#ff453a'
      else if (st === STATUS.skipped) color = '#ffc61a'
      if (isCur) color = '#ffffff'
      if (ref === highlightRef || ref === calibrateRef) color = '#ffffff'
      if (ref === activeRef) color = '#ffffff'
      pt.ringColor = color
      if (color) pt.ringMat.color.set(color)
      pt.pulse = isCur || ref === highlightRef || ref === calibrateRef || ref === activeRef
      for (const m of pt.markMats) m.emissive?.set(isCur ? '#ffb000' : '#000000')
      if (pt.target) pt.target.visible = isCur
    }
    e.prevStatus = { ...project.status }
  }, [project.status, project.current, project.verifications, highlightRef, activeRef, calibrateRef, reviewItems, boardKey])

  // ---------- side: turn the board over ----------
  useEffect(() => {
    const e = eng.current
    if (!e) return
    setFlip(e, side, true)
    if (!props.current.follow || !project.current) frame(e, side, project.settings.viewRotation ?? 0, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side])

  // ---------- view rotation (the board turned to match the bench) ----------
  useEffect(() => {
    const e = eng.current
    if (!e) return
    frame(e, e.side ?? side, project.settings.viewRotation ?? 0, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.settings.viewRotation])

  // ---------- follow the current part ----------
  useEffect(() => {
    const e = eng.current
    if (!e || !follow || !project.current) return
    focusPart(e, project.current, { follow: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.current, follow, side, project.settings.viewRotation, boardKey])

  // ---------- focus a part picked elsewhere (setup list) ----------
  useEffect(() => {
    const e = eng.current
    if (!e || !focusRef?.ref) return
    focusPart(e, focusRef.ref, { follow: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRef])

  // ---------- view commands (buttons, voice) ----------
  useEffect(() => {
    const e = eng.current
    if (!e || !viewCmd) return
    if (viewCmd.type === 'zoom-in') dolly(e, 0.6)
    if (viewCmd.type === 'zoom-out') dolly(e, 1.6)
    if (viewCmd.type === 'fit') (setFollow(false), frame(e, side, project.settings.viewRotation ?? 0, true))
    if (viewCmd.type === 'focus') focusPart(e, viewCmd.ref ?? project.current, { close: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewCmd?.nonce])

  const cmd = (type) => (ev) => {
    ev.stopPropagation()
    const e = eng.current
    if (!e) return
    if (type === 'zoom-in') dolly(e, 0.6)
    if (type === 'zoom-out') dolly(e, 1.6)
    if (type === 'fit') (setFollow(false), frame(e, side, project.settings.viewRotation ?? 0, true))
    if (type === 'follow') {
      setFollow(!follow)
      if (!follow && project.current) focusPart(e, project.current, { follow: true })
    }
  }

  return (
    <div className="board3d">
      <div ref={mountRef} className="board3d-canvas" />
      <div ref={labelsRef} className="board3d-labels" />
      <div className="corner bl zoom-ctl">
        <button className="btn icon sm" onClick={cmd('zoom-in')} aria-label="Zoom in" title="Zoom in (scroll / pinch)">
          <Icon name="plus" />
        </button>
        <button className="btn icon sm" onClick={cmd('zoom-out')} aria-label="Zoom out" title="Zoom out">
          <Icon name="minus" />
        </button>
        <button className="btn icon sm" onClick={cmd('fit')} aria-label="Whole board" title="Whole board">
          <Icon name="fit" />
        </button>
        {!compact && (
          <button className={`btn icon sm ${follow ? 'on' : ''}`} onClick={cmd('follow')} aria-pressed={follow} aria-label="Follow the current part" title="Follow the current part">
            <Icon name="focus" />
          </button>
        )}
        {!compact && onFlip && (
          <button className="btn icon sm" onClick={onFlip} aria-label={side === 'top' ? 'Show back' : 'Show front'} title={side === 'top' ? 'Turn the board over to the back' : 'Turn the board over to the front'}>
            <Icon name="flip" />
          </button>
        )}
      </div>
      {!compact && <div className="corner tl side-chip chip">{side === 'top' ? 'Front' : 'Back'}</div>}
      {!compact && onRotate && (
        <div className="corner br">
          <button className="btn icon sm" onClick={onRotate} aria-label="Turn board view" title="Turn the board view 90°">
            <Icon name="rotate" />
          </button>
        </div>
      )}
    </div>
  )
}

function fitDistance(e) {
  // Fit the board's width against the horizontal field of view and its height against the vertical one.
  const tanHalf = Math.tan((e.camera.fov * Math.PI) / 360)
  return (Math.max(e.size.w / Math.max(0.2, e.camera.aspect), e.size.h) / (2 * tanHalf)) * 1.4
}

/** Look at the whole board, turned by the view rotation, slightly tilted; turn it over to `side`. */
function frame(e, side, rotationDeg, animate) {
  e.fit = fitDistance(e)
  e.userMoved = false
  const az = (-rotationDeg * Math.PI) / 180
  e.viewDir.set(0, -Math.sin(TILT), Math.cos(TILT)).applyAxisAngle(new THREE.Vector3(0, 0, 1), az)
  moveCamera(e, e.center.clone().add(e.viewDir.clone().multiplyScalar(e.fit)), e.center.clone(), animate)
  setFlip(e, side, animate)
}

/** Turn the board over (about its Y axis) to show `side`. */
function setFlip(e, side, animate) {
  e.side = side
  if (!e.pivot) return
  const to = side === 'bottom' ? Math.PI : 0
  if (!animate) {
    e.pivot.rotation.y = to
    e.pivot.position.z = 0
    e.flipAnim = null
  } else if (Math.abs(e.pivot.rotation.y - to) > 1e-3) {
    e.flipAnim = { t0: performance.now(), dur: 950, from: e.pivot.rotation.y, to }
  }
}

/** Where a part's centre will be once any turn-over has finished (world coordinates). */
function partCentre(e, pt) {
  const b = toBoard({ x: pt.ex.cx, y: pt.ex.cy }, pt.loc)
  return new THREE.Vector3(e.side === 'bottom' ? 2 * e.center.x - b.x : b.x, b.y, 0)
}

/**
 * Bring a part into view. Following frames the part with its neighbours: at least 14 mm, so a
 * 0402 is as readable as a QFN, and about seven times a small part's size; larger parts get
 * less margin (twice their size plus 8 mm), so an SOIC fills the view instead of the whole
 * board showing. `close` zooms in tighter.
 */
function focusPart(e, ref, { follow = false, close = false, animate = true } = {}) {
  const pt = e.parts.get(ref)
  if (!pt) return
  const c = partCentre(e, pt)
  const size = 2 * pt.r
  const span = close ? Math.max(6, size * 3) : Math.max(14, Math.min(size * 7, size * 2 + 8))
  const tanHalf = Math.tan((e.camera.fov * Math.PI) / 360)
  const dist = Math.min(e.fit, span / Math.min(1, Math.max(0.2, e.camera.aspect)) / (2 * tanHalf))
  e.userMoved = false
  e.following = follow
  moveCamera(e, c.clone().add(e.viewDir.clone().multiplyScalar(dist)), c, animate)
}

function dolly(e, factor) {
  const target = e.controls.target.clone()
  const off = e.camera.position.clone().sub(target).multiplyScalar(factor)
  const len = Math.min(e.controls.maxDistance, Math.max(e.controls.minDistance, off.length()))
  moveCamera(e, target.clone().add(off.setLength(len)), target, true)
}

function moveCamera(e, pos, target, animate) {
  if (!animate) {
    e.camera.position.copy(pos)
    e.controls.target.copy(target)
    e.anim = null
    return
  }
  e.anim = { t0: performance.now(), dur: 650, fromPos: e.camera.position.clone(), toPos: pos, fromT: e.controls.target.clone(), toT: target }
}

const _v = new THREE.Vector3()
const _r = new THREE.Vector3()
function tick(e, props, labelsEl) {
  const now = performance.now()
  const t = e.clock.getElapsedTime()
  if (e.anim) {
    const k = Math.min(1, (now - e.anim.t0) / e.anim.dur)
    const s = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2
    e.camera.position.lerpVectors(e.anim.fromPos, e.anim.toPos, s)
    e.controls.target.lerpVectors(e.anim.fromT, e.anim.toT, s)
    if (k >= 1) e.anim = null
  } else if (e.camera.position.distanceToSquared(e.controls.target) > 1e-6) {
    // Remember the viewing direction (including the user's own rotation) for the next focus.
    e.viewDir.copy(e.camera.position).sub(e.controls.target).normalize()
  }
  if (e.flipAnim && e.pivot) {
    const k = Math.min(1, (now - e.flipAnim.t0) / e.flipAnim.dur)
    const s = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2
    e.pivot.rotation.y = e.flipAnim.from + (e.flipAnim.to - e.flipAnim.from) * s
    e.pivot.position.z = Math.sin(k * Math.PI) * Math.max(e.size?.w ?? 20, 10) * 0.18 // lift while turning
    if (k >= 1) (e.flipAnim = null), (e.pivot.position.z = 0)
  }
  const curPt = props.project.current ? e.parts.get(props.project.current) : null
  if (curPt && !props.compact) {
    curPt.place.localToWorld(_v.set(curPt.ex.cx, curPt.ex.cy, 0))
    const h = Math.max(40, (e.fit ?? 60) * 0.6)
    e.spot.position.set(_v.x, _v.y, h)
    e.spot.target.position.copy(_v).setZ(0)
    e.spot.angle = Math.min(0.7, Math.atan((curPt.r * 3 + 2.5) / h))
    e.spot.intensity = 0.3
  } else e.spot.intensity = 0
  if (props.onHeading && now - (e.headingAt ?? 0) > 120) {
    e.headingAt = now
    _r.setFromMatrixColumn(e.camera.matrixWorld, 0)
    const hdg = Math.round((Math.atan2(_r.y, _r.x) * 180) / Math.PI)
    if (hdg !== e.heading) {
      e.heading = hdg
      props.onHeading(hdg)
    }
  }
  for (const [ref, pt] of e.parts) {
    const isCur = ref === props.project.current
    if (isCur) pt.model.position.z = pt.hover + Math.sin(t * 3) * Math.min(0.35, pt.hover * 0.15)
    else if (pt.landing) {
      const k = Math.min(1, (now - pt.landing) / 520)
      pt.model.position.z = pt.hover * (1 - easeOutBack(k))
      if (k >= 1) pt.landing = null
    } else pt.model.position.z = 0
    if (pt.ringColor) {
      pt.ringMat.opacity = pt.pulse ? 0.55 + 0.4 * Math.sin(t * 4) : 0.9
      pt.ring.scale.set(1, 1, 1)
    } else pt.ringMat.opacity = 0
    for (const m of pt.markMats) if (isCur && m.emissive) m.emissiveIntensity = 0.6 + 0.5 * Math.sin(t * 5)
    if (isCur && pt.target) pt.target.material.opacity = 0.7 + 0.3 * Math.sin(t * 5)
  }
  // Labels for the parts that matter right now.
  if (!labelsEl) return
  const want = [props.project.current, props.highlightRef, props.activeRef, props.calibrateRef].filter(Boolean)
  const r = e.renderer.domElement.getBoundingClientRect()
  for (const [ref, div] of e.labels) if (!want.includes(ref)) (div.remove(), e.labels.delete(ref))
  for (const ref of new Set(want)) {
    const pt = e.parts.get(ref)
    if (!pt) continue
    let div = e.labels.get(ref)
    if (!div) {
      div = document.createElement('div')
      div.className = 'board3d-label'
      div.textContent = ref
      labelsEl.appendChild(div)
      e.labels.set(ref, div)
    }
    pt.place.localToWorld(_v.set(pt.ex.cx, pt.ex.cy + pt.ex.h / 2, pt.g.height + (ref === props.project.current ? pt.hover + 0.8 : 0.6)))
    _v.project(e.camera)
    const hidden = _v.z > 1 || (e.side === 'top') !== (pt.side !== 'bottom') // not on the visible side
    div.style.display = hidden && pt.g.style !== 'header' ? 'none' : 'block'
    div.style.transform = `translate(-50%, -110%) translate(${((_v.x + 1) / 2) * r.width}px, ${((1 - _v.y) / 2) * r.height}px)`
  }
}
