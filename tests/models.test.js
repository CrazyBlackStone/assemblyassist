import { describe, it, expect } from 'vitest'
import { parseKicadMod, parseKicadWrl, wrlBox, placedBox, findModel, kicadName, kicadFootprint, modelPath, buildIndex, isStep } from '../src/lib/models/kicad.js'
import { fitModel, alignPads, moveBox } from '../src/lib/models/fit.js'
import { swapChipSize, boardBox, edgeDirection } from '../src/lib/models/prepare.js'
import { modelCandidates, standardModel } from '../src/lib/models/candidates.js'
import { outlinesOf, fitBodies } from '../src/lib/gerber/assembly.js'
import { sanitizeGerber } from '../src/lib/gerber/render.js'
import * as ModelCheck from '../src/lib/ai/tasks/modelCheck.js'
import { packageGeometry, sizeInfo, moduleSpec } from '../src/lib/bom/packages.js'
import { parseIpc356 } from '../src/lib/bom/ipc356.js'

// A tiny model index in the shape loadModelIndex() returns.
const indexOf = (libs, step = {}) => buildIndex({ libs, step, commit: 'test' })
const INDEX = indexOf({
  Capacitor_SMD: ['C_0402_1005Metric', 'C_0603_1608Metric', 'C_0805_2012Metric'],
  Resistor_SMD: ['R_0402_1005Metric', 'R_0603_1608Metric'],
  Package_SO: ['SOIC-8_3.9x4.9mm_P1.27mm', 'SOIC-8_5.275x5.275mm_P1.27mm', 'TSSOP-20_4.4x6.5mm_P0.65mm'],
  Connector_PinHeader_2: ['PinHeader_1x02_P2.54mm_Vertical'],
  Package_TO_SOT_SMD: ['SOT-23', 'SOT-23-5', 'SOT-223', 'SOT-89-3'],
  Diode_SMD: ['D_SMA', 'D_SOD-123'],
  LED_SMD: ['LED_0603_1608Metric'],
  Capacitor_Tantalum_SMD: ['CP_EIA-3216-18_Kemet-A', 'CP_EIA-3216-12_Kemet-S'],
  RF_Module: ['ESP32-WROOM-32', 'ESP32-WROOM-32U'],
})

const KICAD6 = `(footprint "SOT-23" (version 20221018) (generator pcbnew)
  (layer "F.Cu")
  (fp_text reference "REF**" (at 0 -2.4) (layer "F.SilkS"))
  (fp_line (start -0.7 -1.45) (end 0.7 -1.45) (stroke (width 0.1) (type solid)) (layer "F.Fab"))
  (fp_line (start 0.7 1.45) (end -0.7 1.45) (stroke (width 0.1) (type solid)) (layer "F.Fab"))
  (fp_rect (start -1.9 -1.7) (end 1.9 1.7) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))
  (pad "1" smd roundrect (at -0.9375 -0.95) (size 1.325 0.6) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25))
  (pad "2" smd roundrect (at -0.9375 0.95) (size 1.325 0.6) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "3" smd roundrect (at 0.9375 0 90) (size 0.6 1.325) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "" np_thru_hole circle (at 0 0) (size 1 1) (drill 1) (layers "*.Cu"))
  (model "\${KICAD6_3DMODEL_DIR}/Package_TO_SOT_SMD.3dshapes/SOT-23.wrl"
    (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 90)))
)`

const KICAD5 = `(module PinHeader_1x02 (layer F.Cu) (tedit 59FED5CC)
  (fp_line (start -0.635 -1.27) (end 1.27 -1.27) (layer F.Fab) (width 0.1))
  (fp_line (start 1.27 -1.27) (end 1.27 3.81) (layer F.Fab) (width 0.1))
  (fp_line (start -1.27 3.81) (end -1.27 -0.635) (layer F.Fab) (width 0.1))
  (pad 1 thru_hole rect (at 0 0) (size 1.7 1.7) (drill 1) (layers *.Cu *.Mask))
  (pad 2 thru_hole oval (at 0 2.54) (size 1.7 1.7) (drill oval 1 0.8) (layers *.Cu *.Mask))
  (model \${KISYS3DMOD}/Connector_PinHeader_2.54mm.3dshapes/PinHeader_1x02_P2.54mm_Vertical.wrl
    (at (xyz 0.1 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
)`

describe('KiCad footprint files', () => {
  it('reads pads (Y up, turned pads swapped, mounting holes left out), the fab outline and the model', () => {
    const f = parseKicadMod(KICAD6)
    expect(f.pads).toHaveLength(3)
    expect(f.pads[0]).toMatchObject({ pin: '1', y: 0.95, w: 1.325, h: 0.6, drill: null })
    expect(f.pads[0].x).toBeCloseTo(-0.9375, 2)
    expect(f.pads[2]).toMatchObject({ pin: '3', w: 1.325, h: 0.6 }) // (size 0.6 1.325) turned 90°
    expect(f.fab).toEqual({ minX: -0.7, maxX: 0.7, minY: -1.45, maxY: 1.45 })
    expect(f.courtyard).toEqual({ minX: -1.9, maxX: 1.9, minY: -1.7, maxY: 1.7 })
    expect(f.model).toEqual({ path: 'Package_TO_SOT_SMD.3dshapes/SOT-23.wrl', offset: [0, 0, 0], scale: [1, 1, 1], rotate: [0, 0, 90] })
  })

  it('reads KiCad 5 files: unquoted names, inch offsets, through-hole drills', () => {
    const f = parseKicadMod(KICAD5)
    expect(f.pads.map((p) => [p.pin, p.y, p.drill])).toEqual([['1', 0, 1], ['2', -2.54, 1]])
    expect(f.fab).toEqual({ minX: -1.27, maxX: 1.27, minY: -3.81, maxY: 1.27 })
    expect(f.model.path).toBe('Connector_PinHeader_2.54mm.3dshapes/PinHeader_1x02_P2.54mm_Vertical.wrl')
    expect(f.model.offset[0]).toBeCloseTo(2.54)
  })

  it('names and paths', () => {
    expect(kicadName('Package_SO:SOIC-8_3.9x4.9mm_P1.27mm')).toEqual({ lib: 'Package_SO', name: 'SOIC-8_3.9x4.9mm_P1.27mm' })
    expect(kicadName('HRS_CX70M-24P1')).toBeNull()
    expect(modelPath('${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step')).toBe('Package_SO.3dshapes/SOIC-8.wrl')
    for (const spelling of ['Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl', 'capacitor_smd.3dshapes/c_0402_1005metric', 'Capacitor_SMD/C_0402_1005Metric', 'Capacitor_SMD:C_0402_1005Metric', 'Capacitor_SMD.3dshapes/C_0402_1005Metric.step'])
      expect(findModel(INDEX, spelling)).toBe('Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl')
    expect(findModel(INDEX, 'Connector_USB.3dshapes/USB_C_Receptacle_X')).toBeNull()
  })
})

describe('VRML boxes', () => {
  const wrl = 'Shape { geometry IndexedFaceSet { coord Coordinate { point [ -0.197 -0.098 0, 0.197 0.098 0.197, 0 0 0.1 ] } } }'
  it('measures the points in mm (0.1 inch units)', () => {
    const b = wrlBox(wrl)
    expect(b.maxX - b.minX).toBeCloseTo(1.0, 2)
    expect(b.maxY - b.minY).toBeCloseTo(0.5, 2)
    expect(b.maxZ).toBeCloseTo(0.5, 2)
  })
  it('applies the footprint rotation and offset like KiCad', () => {
    const b = placedBox(wrlBox(wrl), { offset: [1, 0, 0], scale: [1, 1, 1], rotate: [0, 0, 90] })
    expect(b.maxX - b.minX).toBeCloseTo(0.5, 2) // turned a quarter: length is now along Y
    expect(b.maxY - b.minY).toBeCloseTo(1.0, 2)
    expect((b.minX + b.maxX) / 2).toBeCloseTo(1, 2)
  })
})

// A chip part with real pads (netlist), placed at the origin unturned.
const chip = (code, padL, padW, pitch) => ({
  ref: 'C1',
  value: '100n',
  footprint: `Capacitor_SMD:C_${code}`,
  polarity: { polarized: false },
  loc: { x: 0, y: 0, rot: 0, side: 'top' },
  pads: [
    { pin: '1', x: -pitch / 2, y: 0, w: padL, h: padW },
    { pin: '2', x: pitch / 2, y: 0, w: padL, h: padW },
  ],
})
const box = (w, h, cx = 0, cy = 0) => ({ minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, maxZ: 0.5 })

describe('model fit (measured, no AI)', () => {
  const part = chip('0402_1005Metric', 0.59, 0.64, 0.92)
  const g = packageGeometry(part)

  it('accepts the right chip model', () => {
    const r = fitModel(box(1.0, 0.5), part, g, { native: true, modelName: 'Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl' })
    expect(r.ok).toBe(true)
  })
  it('rejects a model named for another chip size', () => {
    const r = fitModel(box(1.6, 0.8), part, g, { native: true, modelName: 'Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl' })
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/0603.*0402/)
  })
  it('rejects a model far smaller than the pads', () => {
    const big = chip('1206_3216Metric', 1.15, 1.8, 2.9)
    const r = fitModel(box(1.0, 0.5), big, packageGeometry(big), { native: false, modelName: 'Some_Lib.3dshapes/Tiny.wrl' })
    expect(r.ok).toBe(false)
  })
  it('turns and centres a substituted model on the body', () => {
    const r = fitModel(box(0.5, 1.0, 0.3, 0), part, g, { native: false, modelName: 'X.3dshapes/Y.wrl' })
    expect(r.ok).toBe(true)
    expect(r.adjust.rot).toBe(90)
    const placed = moveBox(box(0.5, 1.0, 0.3, 0), r.adjust.rot, r.adjust.dx, r.adjust.dy)
    expect((placed.minX + placed.maxX) / 2).toBeCloseTo(0, 3)
  })
  it('lines footprint pads up with the board pads, pin names deciding the half turn', () => {
    const board = [
      { pin: '1', x: 1, y: 0, w: 0.5, h: 0.5 },
      { pin: '2', x: -1, y: 0, w: 0.5, h: 0.5 },
    ]
    const fp = [
      { pin: '1', x: -1, y: 0, w: 0.5, h: 0.5 },
      { pin: '2', x: 1, y: 0, w: 0.5, h: 0.5 },
    ]
    expect(alignPads(fp, board)).toMatchObject({ rot: 180, pinsAgree: 1 })
  })
  it('swaps a chip model for the same model at the part size', () => {
    expect(swapChipSize(INDEX, 'Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl', '0603', '0402')).toBe('Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl')
    expect(swapChipSize(INDEX, 'Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl', '0603', '1206')).toBeNull()
  })
})

describe('assembly drawing outlines', () => {
  const line = (a, b) => ({ type: 'line', start: a, end: b })
  const rect = (x0, y0, x1, y1) => [line([x0, y0], [x1, y0]), line([x1, y0], [x1, y1]), line([x1, y1], [x0, y1]), line([x0, y1], [x0, y0])]
  const tree = {
    units: 'mm',
    children: [
      { type: 'imagePath', segments: [...rect(0, 0, 50, 30), ...rect(9, 9, 12, 11)] }, // board outline + a body
      { type: 'imagePath', segments: [line([20, 20], [21, 21]), line([21, 21], [22, 20])] }, // text stroke: open
    ],
  }
  it('finds closed loops and skips open strokes', () => {
    expect(outlinesOf(tree)).toEqual([
      { minX: 0, maxX: 50, minY: 0, maxY: 30 },
      { minX: 9, maxX: 12, minY: 9, maxY: 11 },
    ])
  })
  it('gives a part the outline around its pads, in its own frame', () => {
    const p = { ref: 'U1', value: 'X', footprint: 'Odd_Module', polarity: { polarized: false }, loc: { x: 10.5, y: 10, rot: 90, side: 'top' }, pads: [
      { pin: '1', x: 10.5, y: 9.4, w: 1.6, h: 0.6 },
      { pin: '2', x: 10.5, y: 10.6, w: 1.6, h: 0.6 },
    ] }
    const other = { ...p, ref: 'U2', loc: { ...p.loc, x: 40, y: 20 }, pads: [{ pin: '1', x: 40, y: 20, w: 1, h: 1 }] }
    const board = { parts: { U1: p, U2: other } }
    const { board: out, matched } = fitBodies(board, { top: outlinesOf(tree), bottom: [] })
    expect(matched).toBe(1)
    // 3 mm along board X is the part's Y after a quarter turn.
    expect(out.parts.U1.body).toMatchObject({ w: 2, h: 3, source: 'assembly drawing' })
    expect(packageGeometry(out.parts.U1).body).toMatchObject({ w: 2, h: 3 })
  })
})

describe('footprint pads and fab outline in the geometry', () => {
  it('uses the footprint land pattern and body when the board has no pads', () => {
    const fp = parseKicadMod(KICAD6)
    const part = { ref: 'Q1', value: 'BC847', footprint: 'Package_TO_SOT_SMD:SOT-23', polarity: { polarized: false }, loc: { x: 0, y: 0, rot: 0, side: 'top' }, pads: null, fp: { pads: fp.pads, fab: fp.fab, model: fp.model } }
    const g = packageGeometry(part)
    expect(g.fromFootprint).toBe(true)
    expect(g.pads.map((p) => p.pin)).toEqual(['1', '2', '3'])
    expect(g.body).toMatchObject({ w: 1.4, h: 2.9 })
    expect(g.bodySource).toBe('footprint')
  })
  it('an unknown package without board pads is no longer sized as a 1206', () => {
    const part = { ref: 'Y1', value: '16MHz', footprint: 'Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm', polarity: { polarized: false }, loc: { x: 0, y: 0, rot: 0, side: 'top' }, fp: { pads: [1, 2, 3, 4].map((n, i) => ({ pin: String(n), x: i % 3 ? 1.1 : -1.1, y: i < 2 ? -0.85 : 0.85, w: 1.4, h: 1.15 })), fab: { minX: -1.6, maxX: 1.6, minY: -1.25, maxY: 1.25 } } }
    expect(sizeInfo(part).dims).toMatch(/^3\.2 × 2\.5/)
  })
})

describe('IPC-D-356 pin names', () => {
  it('a pin named A12 is not read as the access layer (USB-C pins)', () => {
    const rec = (pin, access, x) => `327GND              J1    -${pin.padEnd(4)}       A${access}X+${String(x).padStart(6, '0')}Y+006000X0230Y0850R090 S2`
    const text = ['P  UNITS CUST 1', rec('A1', '06', 7000), rec('A12', '06', 7400), rec('B12', '06', 7800), '327N1                R1    -1          A01X+001000Y+001000X0500Y0500R000 S0'].join('\n')
    const { pads } = parseIpc356(text)
    expect(pads.J1.map((p) => [p.pin, p.side])).toEqual([['A1', 'bottom'], ['A12', 'bottom'], ['B12', 'bottom']])
    expect(pads.R1[0].side).toBe('top')
  })
})

describe('AI model name check (parsing and validation)', () => {
  const items = [
    { id: 'm1', refs: ['C1', 'C2'], value: '100n', footprint: 'Capacitor_SMD:C_0402_1005Metric', facts: '', model: 'Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl', candidates: [] },
    { id: 'm2', refs: ['U1'], value: 'X', footprint: 'SOIC8', facts: '', model: null, candidates: ['Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.wrl'] },
    { id: 'm3', refs: ['J1'], value: '', footprint: 'USB', facts: '', model: null, candidates: [] },
    { id: 'm4', refs: ['R1'], value: '1k', footprint: 'R', facts: '', model: 'Resistor_SMD.3dshapes/R_0402_1005Metric.wrl', candidates: [] },
  ]
  it('keeps valid picks, reports invented models and left-out items', () => {
    const text = ['**m1: ok | matches**', 'm2: use Package_SO/SOIC-8_3.9x4.9mm_P1.27mm | same SOIC-8', 'm3: use Connector_USB.3dshapes/USB_C_Made_Up | invented', 'm9: ok | not an item'].join('\n')
    const { data, issues } = ModelCheck.validate(items, INDEX, text)
    expect(data.get('m1')).toMatchObject({ verdict: 'ok', model: items[0].model })
    expect(data.get('m2')).toMatchObject({ verdict: 'use', model: 'Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.wrl' })
    expect(data.has('m3')).toBe(false)
    expect(issues.join(' ')).toMatch(/USB_C_Made_Up.*not in the KiCad library/)
    expect(issues.join(' ')).toMatch(/m4 \(R1\) was left out/)
    expect(issues.join(' ')).toMatch(/m9/)
  })
  it('"ok" for a part with no model means drawn from pads', () => {
    const { data } = ModelCheck.validate(items, INDEX, 'm3: ok | fine')
    expect(data.get('m3').verdict).toBe('generated')
  })
  it('the prompt lists candidates and the simulation keeps the downloaded models', () => {
    const [sys, user] = ModelCheck.buildMessages(items)
    expect(sys.content).toMatch(/m3: generated \| reason/)
    expect(user.content).toMatch(/candidates: Package_SO.3dshapes\/SOIC-8_3.9x4.9mm_P1.27mm/)
    expect(ModelCheck.simulate(items)).toMatch(/^m1: ok[\s\S]*m2: generated/)
  })
  it('candidates for a chip part are the same size first', () => {
    const c = modelCandidates(INDEX, { ref: 'C5', footprint: 'C0402', value: '100n' }, { pins: 2, chip: '0402', body: { w: 1, h: 0.5 }, style: 'cap' })
    expect(c[0]).toBe('Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl')
    expect(c.every((p) => !/0603|0805/.test(p))).toBe(true)
  })
})

describe('fast VRML reader', () => {
  const wrl = `#VRML V2.0 utf8
Shape { appearance Appearance {material DEF PIN-01 Material { diffuseColor 0.8 0.8 0.78 specularColor 0.3 0.25 0.17 shininess 0.7 transparency 0.0 } } }
Shape { geometry IndexedFaceSet { creaseAngle 0.50 coordIndex [0,1,2,-1,0,2,3,-1]
coord Coordinate { point [0 0 0,1 0 0,1 1 0,0 1 0] } }
appearance Appearance{material USE PIN-01 } }
Shape { geometry IndexedFaceSet { coordIndex [0,1,2,3,-1]
coord Coordinate { point [0 0 1,1 0 1,1 1 1,0 1 1] } }
appearance Appearance{material USE PIN-01 } }
Shape { geometry IndexedFaceSet { coordIndex [0,1,2,-1]
coord Coordinate { point [0 0 2,1 0 2,1 1 2] } }
appearance Appearance{material Material { diffuseColor 0.1 0.1 0.1 } } }`
  it('merges shapes by material into triangle lists', () => {
    const parts = parseKicadWrl(wrl)
    expect(parts).toHaveLength(2)
    expect(parts[0].material.diffuse).toEqual([0.8, 0.8, 0.78])
    expect(parts[0].positions.length / 9).toBe(4) // 2 triangles + a quad split in 2
    expect(parts[1].positions.length / 9).toBe(1)
  })
  it('leaves files with transforms or other geometry to the general parser', () => {
    expect(parseKicadWrl(`Transform { children [ ${wrl} ] }`)).toBeNull()
    expect(parseKicadWrl('Shape { geometry Box { size 1 1 1 } }')).toBeNull()
  })
})

describe('standard models without AI', () => {
  const std = (ref, footprint, facts = {}) => standardModel(INDEX, { ref, footprint, value: '' }, facts)
  it('chip parts by size and kind, whatever the footprint is called', () => {
    expect(std('C3', 'C0402', { chip: '0402', style: 'cap' })).toBe('Capacitor_SMD.3dshapes/C_0402_1005Metric.wrl')
    expect(std('R7', 'RESC1608X55N', { chip: '0603', style: 'res' })).toBe('Resistor_SMD.3dshapes/R_0603_1608Metric.wrl')
    expect(std('D1', 'LED0603', { chip: '0603', style: 'led' })).toBe('LED_SMD.3dshapes/LED_0603_1608Metric.wrl')
    expect(std('C9', 'TANT_A', { chip: '1206', style: 'tant', height: 1.8 })).toBe('Capacitor_Tantalum_SMD.3dshapes/CP_EIA-3216-18_Kemet-A.wrl')
  })
  it('standard packages by name', () => {
    expect(std('Q1', 'SOT-23-3')).toBe('Package_TO_SOT_SMD.3dshapes/SOT-23.wrl')
    expect(std('U4', 'SOT-223-3')).toBe('Package_TO_SOT_SMD.3dshapes/SOT-223.wrl')
    expect(std('U2', 'SOT23-5')).toBe('Package_TO_SOT_SMD.3dshapes/SOT-23-5.wrl')
    expect(std('D2', 'DO-214AC')).toBe('Diode_SMD.3dshapes/D_SMA.wrl')
    expect(std('J2', 'SMA_EDGE')).toBeNull() // an RF connector, not a diode
    expect(std('U3', 'SOIC127P600X175-8N')).toBe('Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.wrl')
    expect(std('U1', 'Package_SO:SOIC-8_5.3x5.3mm_P1.27mm')).toBe('Package_SO.3dshapes/SOIC-8_5.275x5.275mm_P1.27mm.wrl')
    expect(std('U5', 'ESP32-S3-WROOM-1')).toBe('RF_Module.3dshapes/ESP32-WROOM-32.wrl')
    expect(std('U6', 'ESP32-S3-WROOM-1U')).toBe('RF_Module.3dshapes/ESP32-WROOM-32U.wrl')
  })
})

describe('USB receptacles (STEP models from the current KiCad library)', () => {
  const USB = indexOf(
    { Connector_USB: ['USB_Micro-B_Molex_47346-0001', 'USB_Mini-B_Lumberg_2486_01_Horizontal'] },
    {
      Connector_USB: [
        'USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal',
        'USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal',
        'USB_C_Receptacle_Amphenol_12401610E4-2A',
        'USB_A_Molex_67643_Horizontal',
      ],
    },
  )
  const std = (ref, footprint, facts = {}) => standardModel(USB, { ref, footprint, value: '' }, facts)
  it('finds STEP-only models by any spelling, VRML first when both exist', () => {
    const step = 'Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.step'
    expect(findModel(USB, 'Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal')).toBe(step)
    expect(findModel(USB, '${KICAD8_3DMODEL_DIR}/Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.wrl')).toBe(step)
    expect(isStep(step)).toBe(true)
    expect(findModel(USB, 'Connector_USB/USB_Micro-B_Molex_47346-0001.step')).toBe('Connector_USB.3dshapes/USB_Micro-B_Molex_47346-0001.wrl')
  })
  it('USB-C by contact count, USB-A, micro and mini from other tools\' names', () => {
    expect(std('J1', 'USB-C-SMD_TYPE-C-6PIN-2MD-073')).toMatch(/USB4125.*6P.*\.step$/)
    expect(std('J1', 'TYPE-C-16P')).toMatch(/USB4105.*16P.*\.step$/)
    expect(std('J1', 'HRS_CX70M-24P1')).toMatch(/Amphenol_12401610E4-2A\.step$/)
    expect(std('J1', 'USB_C', { pins: 10 })).toMatch(/6P/) // 6 contacts plus 4 shell tabs
    expect(std('J2', 'USB-A-F-90')).toBe('Connector_USB.3dshapes/USB_A_Molex_67643_Horizontal.step')
    expect(std('J5', 'MICRO-USB-SMD_5P')).toBe('Connector_USB.3dshapes/USB_Micro-B_Molex_47346-0001.wrl')
    expect(std('J6', 'MINI-USB')).toBe('Connector_USB.3dshapes/USB_Mini-B_Lumberg_2486_01_Horizontal.wrl')
    expect(std('U1', 'USBLC6-2SC6')).toBeNull() // a protection chip, not a receptacle
  })
  it('a port lined up by its body faces the same way as the real one (mouth at the board edge)', () => {
    // The board's pads in a row; the measured body reaches 2 mm past them toward +Y (the edge).
    const pads = Array.from({ length: 6 }, (_, i) => ({ pin: String(i + 1), x: -2.5 + i, y: 0, w: 0.6, h: 1 }))
    const g = { pads, body: { w: 9, h: 7, cx: 0, cy: 2 }, bodySource: 'assembly', real: true, style: 'usb', tht: false }
    const part = { ref: 'J1', footprint: 'USB-C', value: '', pads, loc: { x: 0, y: 0, rot: 0, side: 'top' } }
    // Another maker's footprint (different pitch), its model reaching toward -Y.
    const fpPads = Array.from({ length: 6 }, (_, i) => ({ pin: String(i + 1), x: -3.75 + i * 1.5, y: 0, w: 0.6, h: 1 }))
    const r = fitModel(box(9, 7, 0, -2), part, g, { native: false, fpPads, modelName: 'Connector_USB.3dshapes/USB_C_X.step' })
    expect(r.ok).toBe(true)
    expect(r.adjust.rot).toBe(180)
    const placed = moveBox(box(9, 7, 0, -2), r.adjust.rot, r.adjust.dx, r.adjust.dy)
    expect((placed.minY + placed.maxY) / 2).toBeCloseTo(2, 3)
  })
  it('a port on a board known only from Gerbers (paste pads, no holes, no measured body) gets its model', () => {
    // Six signal pads from the paste layer, in board order; the body is only guessed from them.
    const paste = Array.from({ length: 6 }, (_, i) => ({ x: -2.5 + i, y: 0, w: 0.6, h: 1.1 }))
    const part = { ref: 'J1', footprint: 'USB-C-SMD_TYPE-C-6PIN-2MD-073', value: '', pads: paste, loc: { x: 0, y: 0, rot: 0, side: 'top' } }
    const g = packageGeometry(part)
    expect(g.style).toBe('usb')
    // The KiCad footprint: the same six pads plus four through-hole shell tabs further forward.
    const fpPads = [
      ...paste.map((p, i) => ({ ...p, pin: String(i + 1), drill: null })),
      ...[-4.3, 4.3].flatMap((x) => [{ pin: 'S1', x, y: 1.5, w: 1, h: 1.6, drill: 0.6 }, { pin: 'S1', x, y: 5.2, w: 1, h: 1.6, drill: 0.6 }]),
    ]
    // The model: 8.9 x 7.3 mm, reaching 6 mm in front of the pad row (its mouth).
    const r = fitModel(box(8.9, 7.3, 0, 2.9), part, g, { native: false, fpPads, modelName: 'Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal.step' })
    expect(r.ok).toBe(true)
    expect(r.adjust.rot).toBe(0)
    expect(Math.hypot(r.adjust.dx, r.adjust.dy)).toBeLessThan(0.05)
  })
  it('another maker\'s port with no measured body faces the nearest board edge', () => {
    const paste = Array.from({ length: 6 }, (_, i) => ({ x: -2.5 + i, y: 0, w: 0.6, h: 1.1 }))
    const part = { ref: 'J1', footprint: 'TYPE-C-6P', value: '', pads: paste, loc: { x: 1, y: 10, rot: 90, side: 'top' } }
    const g = packageGeometry(part)
    // Its footprint's pads are spread wider than the board's: they don't line up.
    const fpPads = paste.map((p, i) => ({ ...p, x: p.x * 2.2, pin: String(i + 1), drill: null }))
    const model = box(8.9, 7.3, 0, -2.9) // the opening toward -Y of its pads
    const edge = edgeDirection(part, { minX: 0, maxX: 30, minY: 0, maxY: 20 }) // the left edge, 1 mm away
    expect(edge).toEqual({ x: 0, y: 1 }) // turned 90°: the board's -X is the part's +Y
    expect(fitModel(model, part, g, { native: false, fpPads, modelName: 'X.step' }).ok).toBe(false)
    const r = fitModel(model, part, g, { native: false, fpPads, modelName: 'X.step', edge })
    expect(r.ok).toBe(true)
    expect(r.adjust.rot).toBe(180)
    expect(edgeDirection({ loc: { x: 20, y: 15, rot: 0, side: 'top' } }, { minX: 0, maxX: 40, minY: 0, maxY: 30 })).toBeNull() // no edge near
    expect(boardBox({ viewBox: [0, -20, 30, 20] })).toEqual({ minX: 0, maxX: 30, minY: 0, maxY: 20 })
  })
  it('KiCad footprints named without their library (a KiCad .pos file), and ports by part number', () => {
    const USB2 = indexOf({ Connector_USB: ['USB_Micro-B_Molex_47346-0001'] }, { Connector_USB: ['USB_C_Receptacle_GCT_USB4085', 'USB_A_Molex_67643_Horizontal'] })
    expect(kicadFootprint(USB2, 'USB_C_Receptacle_GCT_USB4085')).toEqual({ lib: 'Connector_USB', name: 'USB_C_Receptacle_GCT_USB4085' })
    expect(kicadFootprint(USB2, 'USB_C_Receptable_GCT_USB4085')).toEqual({ lib: 'Connector_USB', name: 'USB_C_Receptacle_GCT_USB4085' })
    expect(kicadFootprint(USB2, 'USB_A_Molex_67643_Horizontal')).toEqual({ lib: 'Connector_USB', name: 'USB_A_Molex_67643_Horizontal' })
    expect(kicadFootprint(USB2, 'Connector_USB:Anything')).toEqual({ lib: 'Connector_USB', name: 'Anything' })
    expect(kicadFootprint(USB2, 'CONN_10118192-0002LF_AMP')).toBeNull()
    expect(standardModel(USB2, { ref: 'J3', footprint: 'CONN_10118192-0002LF_AMP', value: '' }, {})).toBe('Connector_USB.3dshapes/USB_Micro-B_Molex_47346-0001.wrl')
    expect(packageGeometry({ ref: 'J3', footprint: 'CONN_10118192-0002LF_AMP', value: '' }).style).toBe('usb')
  })
  it('a port\'s own KiCad model is kept when the board\'s pads are only its paste openings', () => {
    const paste = Array.from({ length: 6 }, (_, i) => ({ x: -2.5 + i, y: 0, w: 0.6, h: 1.1 }))
    const part = { ref: 'J1', footprint: 'Connector_USB:USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal', value: '', pads: paste, loc: { x: 0, y: 0, rot: 0, side: 'top' } }
    const r = fitModel(box(8.9, 7.3, 0, 2.9), part, packageGeometry(part), { native: true, modelName: 'Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal.step' })
    expect(r.ok).toBe(true)
  })
})

describe('EasyEDA / LCSC package names', () => {
  const LIB = indexOf({
    Package_SO: ['SOIC-8_3.9x4.9mm_P1.27mm', 'HTSSOP-20-1EP_4.4x6.5mm_P0.65mm_EP3.4x6.5mm', 'TSSOP-20_4.4x6.5mm_P0.65mm'],
    Package_DFN_QFN: ['QFN-16-1EP_3x3mm_P0.5mm_EP1.8x1.8mm', 'QFN-16-1EP_4x4mm_P0.65mm_EP2.1x2.1mm'],
    Crystal: ['Crystal_SMD_3225-4Pin_3.2x2.5mm', 'Crystal_SMD_3225-2Pin_3.2x2.5mm'],
  }, { Package_SO: ['SOIC-8-1EP_3.9x4.9mm_P1.27mm_EP2.29x3mm'] })
  const std = (ref, footprint) => standardModel(LIB, { ref, footprint, value: '' }, {})
  it('reads length, width and pitch from the name', () => {
    expect(std('U1', 'SOP-8_L4.9-W3.9-P1.27-LS6.0-BL')).toBe('Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.wrl')
    expect(std('U1', 'ESOP-8_L4.9-W3.9-P1.27-LS6.0-BL-EP')).toBe('Package_SO.3dshapes/SOIC-8-1EP_3.9x4.9mm_P1.27mm_EP2.29x3mm.step')
    expect(std('U2', 'QFN-16_L3.0-W3.0-P0.50-BL-EP1.7')).toBe('Package_DFN_QFN.3dshapes/QFN-16-1EP_3x3mm_P0.5mm_EP1.8x1.8mm.wrl')
    expect(std('U3', 'HTSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL-EP')).toMatch(/^Package_SO\.3dshapes\/HTSSOP-20-1EP_/)
    expect(std('U4', 'TSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL')).toBe('Package_SO.3dshapes/TSSOP-20_4.4x6.5mm_P0.65mm.wrl')
    expect(std('Y1', 'CRYSTAL-SMD_4P-L3.2-W2.5-BL')).toBe('Crystal.3dshapes/Crystal_SMD_3225-4Pin_3.2x2.5mm.wrl')
  })
})

describe('RF modules', () => {
  // ESP32-WROOM-32-like pads: two columns of 14 and a bottom row of 10, nothing at the top.
  const pads = [
    ...Array.from({ length: 14 }, (_, i) => ({ pin: String(i + 1), x: -8.75, y: -10.5 + i * 1.27, w: 1.5, h: 0.9 })),
    ...Array.from({ length: 14 }, (_, i) => ({ pin: String(i + 15), x: 8.75, y: -10.5 + i * 1.27, w: 1.5, h: 0.9 })),
    ...Array.from({ length: 10 }, (_, i) => ({ pin: String(i + 29), x: -5.7 + i * 1.27, y: -12.4, w: 0.9, h: 1.5 })),
  ]
  const part = { ref: 'U1', value: 'ESP32-S3-WROOM-1', footprint: 'WIFIM-SMD_ESP32-S3', polarity: { polarized: false }, loc: { x: 0, y: 0, rot: 0, side: 'top' }, pads }
  it('knows the module size and puts the antenna past the side without pads', () => {
    expect(moduleSpec(part)).toEqual({ w: 18, l: 25.5, h: 3.1 })
    const g = packageGeometry(part)
    expect(g.style).toBe('module')
    expect(g.height).toBe(3.1)
    expect(g.body.w).toBe(18)
    expect(g.body.h).toBe(25.5)
    expect(g.body.cy - g.body.h / 2).toBeCloseTo(-13.15, 1) // starts at the bottom row
    expect(g.shield.cy).toBeLessThan(g.body.cy) // the can is over the pins, the antenna above it
  })
  it('a same-outline model is lined up by the body; a longer one is refused', () => {
    const g = packageGeometry(part)
    const fpPads = pads.slice(0, 26).map((p) => ({ ...p, y: p.y + 0.3 })) // another variant's pads
    const ok = fitModel(box(18, 25.5, 0, 2), part, g, { native: false, fpPads, modelName: 'RF_Module.3dshapes/ESP32-WROOM-32.wrl' })
    expect(ok.ok).toBe(true)
    const wrover = fitModel(box(18, 31.4, 0, 5), part, g, { native: false, fpPads: fpPads.map((p) => ({ ...p, x: p.x * 1.3 })), modelName: 'RF_Module.3dshapes/ESP32-WROVER.wrl' })
    expect(wrover.ok).toBe(false)
  })
})

describe('Allegro Gerber headers', () => {
  // Allegro's header puts several image parameters in one block; tracespace used to swallow the
  // aperture defined after it, losing every pad flashed with that aperture.
  const allegro = ['G04 Layer:  PIN/PASTEMASK_BOTTOM*', '%FSLAX55Y55*MOMM*%', '%IR0*IPPOS*OFA0.00000B0.00000*MIA0B0*SFA1.00000B1.00000*%', '%ADD11R,.85X.23*%', '%ADD10R,.85X.46*%', '%LPD*%', 'G75*', 'G54D10*', 'X787500Y208500D03*', 'Y991500D03*', 'G54D11*', 'Y300000D03*', 'Y260000D03*', 'Y340000D03*', 'M02*'].join('\n')
  it('splits the block and drops parameters that change nothing', () => {
    const s = sanitizeGerber(allegro)
    expect(s).not.toMatch(/IR0|IPPOS|MIA0B0|SFA1/)
    expect(s).toMatch(/%FSLAX55Y55\*%%MOMM\*%/)
    expect(s).toMatch(/%ADD11R,\.85X\.23\*%/)
    expect(sanitizeGerber('%AMOC8*5,1,8,0,0,1.08239X$1,22.5*%')).toBe('%AMOC8*5,1,8,0,0,1.08239X$1,22.5*%') // macros untouched
    expect(sanitizeGerber('%MIA1B0*SFA1B1*%')).toBe('%MIA1B0*%') // a real mirror is kept
  })
  it('every pad is plotted once cleaned', async () => {
    const { read, plot } = await import('@tracespace/core')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const count = async (text) => {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ger-')), 'paste.gbr')
      fs.writeFileSync(file, text)
      const r = await read([file])
      r.layers[0].type = 'solderpaste'
      r.layers[0].side = 'bottom'
      return Object.values(plot(r).plotTreesById)[0].children.length
    }
    expect(await count(sanitizeGerber(allegro))).toBe(5)
  })
})
