import { shortFootprint } from '../../bom/footprint.js'
import { MARKINGS } from '../../bom/polarity.js'
import { packageGeometry, packageExtent, markDirection, sizeInfo, sizeTwins } from '../../bom/packages.js'
import { pickEnum } from '../json.js'

// Image task: judge ONE cropped photo of ONE placed part. Facts about the part come from
// the user's BOM/CPL; the model only reports what it sees. When the camera is calibrated
// the crop is rotated so the part sits in its reference orientation, so the app knows where
// the polarity mark must be. The model is NOT told that side: it reports where it sees the
// part's mark and the board's printed mark, and the app compares them (told the answer,
// models tend to "see" the mark where they were told it is). "Wrong way round" needs a mark
// that was actually seen on the other side; anything less is "can't tell", with a hint
// (more light, less glare, closer). The app never shows an all-clear: the best result is
// "AI sees no problem", which the user confirms.

export const TASK = 'verify'
/** The stronger model that takes a second look at polarized parts (see src/config/ai.js). */
export const SECOND = 'verifySecond'

const ORIENT = ['correct', 'wrong', 'unclear']
const SOLDER = ['good', 'problem', 'unclear']
const CONF = ['low', 'medium', 'high']
const PLACEMENT_ISSUES = ['flipped', 'missing', 'misaligned', 'wrong_size', 'wrong_part', 'tombstoned', 'other']
const SOLDER_ISSUES = ['bridged', 'insufficient_solder', 'excess_solder', 'cold_joint', 'lifted_lead']
export const ISSUES = [...PLACEMENT_ISSUES, ...SOLDER_ISSUES]
const LIGHTING = ['ok', 'dark', 'glare', 'blurry', 'small']
const SIDES = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right']
const ANGLE = { right: 0, 'top-right': 45, top: 90, 'top-left': 135, left: 180, 'bottom-left': 225, bottom: 270, 'bottom-right': 315 }

export const ISSUE_LABELS = {
  flipped: 'Flipped',
  missing: 'Missing',
  misaligned: 'Off its pads',
  wrong_size: 'Wrong size?',
  wrong_part: 'Wrong part?',
  tombstoned: 'Tombstoned',
  bridged: 'Bridged pins',
  insufficient_solder: 'Too little solder',
  excess_solder: 'Too much solder',
  cold_joint: 'Dull joint',
  lifted_lead: 'Lifted leg',
  other: 'Problem',
}

/** Built from board data only. `canonical` = the crop was rotated to the reference orientation. */
export function buildContext(board, ref, { canonical = false, checkSoldering = true, neighbors = [], pxPerMm = null, sourcePxPerMm = null } = {}) {
  const p = board.parts[ref]
  const g = packageGeometry(p)
  const s = sizeInfo(p, g)
  const ex = packageExtent(g)
  const polarized = Boolean(g.mark)
  const r1 = (n) => Math.round(n * 10) / 10
  const fp = String(p.footprint ?? '')
  const markType = g.mark?.type ?? null
  const kind = !polarized
    ? null
    : markType === 'pin1'
      ? 'pin1'
      : markType === 'plus'
        ? 'tantalum'
        : markType === 'minus'
          ? 'electrolytic'
          : g.style === 'led' || /LED/i.test(`${fp} ${p.value ?? ''}`)
            ? 'led'
            : /MELF/i.test(fp)
              ? 'melf'
              : 'diode'
  const twins = sizeTwins(board)[ref]
  return {
    ref,
    value: p.value,
    footprint: shortFootprint(p.footprint),
    size: `${s.label}, body ${s.dims}`,
    // In a calibrated crop the scale is known, so the model can compare the part with its pads.
    scale:
      canonical && pxPerMm
        ? `In this image 1 mm is about ${Math.round(pxPerMm)} px: the body should be about ${Math.round(Math.max(g.body.w, g.body.h) * pxPerMm)} × ${Math.round(Math.min(g.body.w, g.body.h) * pxPerMm)} px and the whole footprint with pads about ${Math.round(ex.w * pxPerMm)} × ${Math.round(ex.h * pxPerMm)} px (${r1(ex.w)} × ${r1(ex.h)} mm).`
        : null,
    twins: twins ? twins.map((t) => `${t.code} (${t.refs.join(', ')})`).join(', ') : null,
    polarized,
    markLabel: polarized ? (g.mark.type === 'pin1' ? 'pin-1 dot or notch' : MARKINGS[p.polarity.marking]?.label ?? 'polarity mark') : null,
    markWhere: polarized && canonical ? markDirection(g, 0) : null,
    markType,
    kind,
    canonical,
    // Camera pixels per mm on the board (before the crop is enlarged): too few and the marks blur away.
    sourcePxPerMm: sourcePxPerMm ? Math.round(sourcePxPerMm * 10) / 10 : null,
    checkSoldering,
    neighbors,
  }
}

export const inputSummary = (ctx, crop) =>
  `${crop.width}×${crop.height}px crop of ${ctx.ref} (${ctx.value}, ${ctx.footprint})${ctx.canonical ? ', rotated to reference' : ''}${ctx.checkSoldering ? '' : ', soldering not checked'}.`

// What the polarity marks look like, per kind of part. Board marks: what the silkscreen shows.
const PART_CUES = {
  diode:
    'On the part, the cathode is the end with a stripe: a band of light grey, white or coloured paint across the body next to one terminal. Printed text on the body is not a stripe.',
  melf: 'The part is a small glass or coloured cylinder; the cathode is the end with a coloured ring (often black) next to its metal cap.',
  led: 'On the part, the cathode is marked by a small green or dark line, dot, T or notch near one end of the top, or a cut corner. Many small LEDs show their mark only underneath: if you cannot see one on top, answer none. The yellow or clear lens, the chip inside it and its thin wire are not marks.',
  tantalum: 'On the part, the + end has a stripe (a band of different colour across the body) or a bevelled top edge.',
  electrolytic: 'On the part (seen from above), the − side has a dark stripe or shaded segment on the top of the can.',
  pin1: 'On the part, pin 1 is marked by a small dot or dimple near one corner, a notch or half-circle at one end, or a bevelled edge along the pin-1 side. Printed text is not a mark.',
}
const BOARD_CUES = {
  diode: 'On the board, the cathode side is shown by a thick bar or double line at one end of the printed outline, the bar of a printed diode symbol (a triangle pointing at a bar), or a K.',
  melf: 'On the board, the cathode side is shown by a thick bar or double line at one end of the printed outline, the bar of a printed diode symbol (a triangle pointing at a bar), or a K.',
  led: 'On the board, the cathode side is shown by a thick bar or double line at one end of the printed outline, the bar of a printed diode symbol (a triangle pointing at a bar), or a K.',
  tantalum: 'On the board, the + side is shown by a printed + sign or a thick bar at one end of the outline.',
  electrolytic: 'On the board, the − side is the shaded half of the printed circle; a printed + is on the other side. Report the − side.',
  pin1: 'On the board, pin 1 is shown by a printed dot, a small triangle, a "1", or a cut corner of the printed outline.',
}
const MARK_NAME = { diode: 'cathode', melf: 'cathode', led: 'cathode', tantalum: '+ end', electrolytic: '− side', pin1: 'pin 1' }

export function buildMessages(ctx, imageDataUrl) {
  const issues = ctx.checkSoldering ? ISSUES : PLACEMENT_ISSUES
  const side = `"${SIDES.join('|')}|none"`
  const system = [
    'You inspect one hand-placed component on a circuit board from a close-up photo.',
    'Report only what you can actually see; do not guess. A mark you cannot see clearly is "none".',
    'Never claim the part is definitely fine; a human makes the final call.',
    ctx.checkSoldering
      ? 'Check placement, polarity marks and the solder joints.'
      : 'The board uses solder paste that is not reflowed yet: check placement and polarity marks only, not solder joints.',
    `Issue types: ${issues.join(', ')}. Use wrong_size when the part is clearly bigger or smaller than its pads or than the expected size.`,
    'Give sides as they appear in this image: left, right, top, bottom, or a corner such as top-left.',
    'lighting: "ok" if the marks are easy to see; "dark" if too dim; "glare" if a bright reflection hides part of it; "blurry" if out of focus or shaken; "small" if the part is too small or too low-resolution to make out its marks.',
    'Reply with JSON only:',
    '{"observed":"one short sentence about what is visible",',
    ctx.polarized ? `"part_mark":${side},"board_mark":${side},` : '',
    '"orientation":"correct|wrong|unclear",',
    ctx.checkSoldering ? '"soldering":"good|problem|unclear",' : '',
    `"lighting":"${LIGHTING.join('|')}",`,
    '"confidence":"low|medium|high",',
    '"issues":[{"type":"bridged","where":"which pins or end"}]}',
  ].join(' ')
  const name = MARK_NAME[ctx.kind] ?? 'polarity mark'
  const lines = [
    `Expected part: ${ctx.ref}, ${ctx.value || 'value unknown'}, package ${ctx.footprint || 'unknown'} (${ctx.size}).`,
    ctx.scale ?? '',
    ctx.twins ? `This board also has ${ctx.value} in another size: ${ctx.twins}. A part that looks too big or too small for the pads may be from the wrong reel.` : '',
    ctx.polarized
      ? [
          `It is polarized (${ctx.markLabel}).`,
          PART_CUES[ctx.kind] ?? '',
          BOARD_CUES[ctx.kind] ?? '',
          `part_mark: the side of the part where its own ${name} mark is.`,
          `board_mark: the side of the part that the board's printed ${name} mark points to. It is printed on the board (usually white ink) outside the part's body, never the stripe on the part itself. A printed symbol may sit beside the part: report the end its bar or dot marks, not where the symbol sits. none if no printed mark is visible or the part hides it.`,
          'orientation: "correct" if the two marks are on the same side, "wrong" only if you clearly see them on opposite sides, otherwise "unclear".',
          'The shiny solder at the ends and the pads are not marks.',
        ]
          .filter(Boolean)
          .join(' ')
      : 'It is not polarized: answer orientation "correct" if it is seated on its pads.',
    ctx.neighbors.length ? `Other parts may show at the edges (${ctx.neighbors.join(', ')}); judge only the centred part.` : '',
  ].filter(Boolean)
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        { type: 'text', text: lines.join('\n') },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ]
}

/** A side from the model ("Top Left", "top_left", "upper-left", "the left end") or null. */
export function sideOf(v) {
  const t = String(v ?? '')
    .toLowerCase()
    .replace(/upper/g, 'top')
    .replace(/lower/g, 'bottom')
  const v1 = /\btop\b|top[-_ ]/.test(t) ? 'top' : /\bbottom\b|bottom[-_ ]/.test(t) ? 'bottom' : ''
  const h = /left/.test(t) ? 'left' : /right/.test(t) ? 'right' : ''
  const s = [v1, h].filter(Boolean).join('-')
  return SIDES.includes(s) ? s : null
}

/** How a seen side relates to the expected one: same, near (45°), across (90°) or opposite. */
export function relate(expected, seen) {
  if (!(expected in ANGLE) || !(seen in ANGLE)) return null
  const d = Math.abs(((ANGLE[seen] - ANGLE[expected] + 540) % 360) - 180)
  return d === 0 ? 'same' : d <= 45 ? 'near' : d <= 90 ? 'across' : 'opposite'
}

/**
 * The app's own reading of the polarity: compares where the model saw the marks with where
 * the design puts them. Returns { orientation, why } or null when it has nothing to go on.
 */
export function judgeMarks(ctx, partMark, boardMark) {
  if (!ctx.polarized) return null
  const ends = ctx.markType !== 'pin1' // two-terminal: only the end matters, a corner is close enough
  const match = (a, b) => {
    const r = relate(a, b)
    return r === 'same' || (ends && r === 'near') ? 'same' : r
  }
  if (ctx.markWhere && ctx.markWhere in ANGLE) {
    if (!partMark) return { orientation: 'unclear', why: 'mark-not-seen' }
    // The board's printed mark is what the builder follows. When it disagrees with the design
    // file (a library whose pin 1 is the anode, a rotation exported the other way), the first
    // model doesn't pick a side. The second look, which reads printed marks reliably, goes by
    // the board and says that the design file differs.
    if (boardMark && match(ctx.markWhere, boardMark) !== 'same') {
      if (!ctx.trustBoard) return { orientation: 'unclear', why: 'board-disagrees' }
      const r = match(boardMark, partMark)
      return r === 'same' ? { orientation: 'correct', why: 'design-differs' } : r === 'opposite' ? { orientation: 'wrong', why: 'design-differs' } : { orientation: 'unclear', why: 'board-disagrees' }
    }
    const r = match(ctx.markWhere, partMark)
    if (r === 'same') return { orientation: 'correct', why: boardMark ? 'matches-board' : 'matches-design' }
    if (r === 'opposite') return { orientation: 'wrong', why: 'opposite' }
    return ends ? { orientation: 'unclear', why: 'mark-sideways' } : null // a chip turned a quarter: the model's own answer decides
  }
  // No calibration: only the board's printed mark to go by.
  if (!partMark || !boardMark) return { orientation: 'unclear', why: partMark ? 'board-mark-not-seen' : 'mark-not-seen' }
  const r = match(boardMark, partMark)
  return r === 'same' ? { orientation: 'correct', why: 'matches-board' } : r === 'opposite' ? { orientation: 'wrong', why: 'opposite' } : null
}

/** What would help the next photo, for a result that could not be read. */
export function hintFor(ctx, lighting, why) {
  if (lighting === 'dark') return 'light'
  if (lighting === 'glare') return 'glare'
  if (lighting === 'blurry') return 'steady'
  if (lighting === 'small' || (ctx.sourcePxPerMm && ctx.sourcePxPerMm < 12)) return 'closer'
  if (why === 'board-disagrees') return 'board'
  if (ctx.kind === 'led' && why === 'mark-not-seen') return 'led'
  return 'light'
}

/**
 * Normalise model output, then apply the app's own safety rules:
 * non-polarized parts can't be "wrong way round"; soldering is ignored when not checked;
 * polarity is judged by the app from the marks the model saw, and "wrong way round" needs a
 * mark seen on the opposite side; listed issues force "problem"; low confidence never yields
 * "no problem".
 */
export function validate(value, ctx) {
  if (!value || typeof value !== 'object') throw new Error('Response was not an object.')
  const fixes = []
  const confidence = pickEnum(value.confidence, CONF, 'low')
  const lighting = pickEnum(value.lighting, LIGHTING, 'ok')
  let orientation = pickEnum(value.orientation, ORIENT, 'unclear')
  let soldering = ctx.checkSoldering ? pickEnum(value.soldering, SOLDER, 'unclear') : 'not_checked'
  let issues = (Array.isArray(value.issues) ? value.issues : [])
    .filter((i) => i && (i.type || i.where))
    .map((i) => ({ type: pickEnum(i.type, ISSUES, 'other'), where: String(i.where ?? i.detail ?? '').slice(0, 80) }))
  if (!ctx.checkSoldering && issues.some((i) => SOLDER_ISSUES.includes(i.type))) {
    issues = issues.filter((i) => !SOLDER_ISSUES.includes(i.type))
    fixes.push('Dropped solder-joint issues (soldering check is off).')
  }
  const partMark = ctx.polarized ? sideOf(value.part_mark) : null
  const boardMark = ctx.polarized ? sideOf(value.board_mark) : null
  let why = null
  if (!ctx.polarized) {
    if (orientation === 'wrong' || issues.some((i) => i.type === 'flipped')) fixes.push('Ignored "wrong orientation" for a non-polarized part.')
    orientation = 'correct'
    issues = issues.filter((i) => i.type !== 'flipped')
  } else {
    const modelSays = issues.some((i) => i.type === 'flipped') ? 'wrong' : orientation
    const judged = judgeMarks(ctx, partMark, boardMark)
    if (judged) {
      why = judged.why
      orientation = judged.orientation
      // The model's own verdict points the other way: don't give either answer.
      if ((orientation === 'correct' && modelSays === 'wrong') || (orientation === 'wrong' && modelSays === 'correct')) {
        fixes.push(`Marks read as ${orientation} but the model said ${modelSays}: shown as "can't tell".`)
        orientation = 'unclear'
        why = 'conflict'
      } else if (orientation === 'wrong' && modelSays === 'unclear') fixes.push('Marks seen on opposite sides: shown as "wrong way round".')
    } else orientation = modelSays
    if (orientation === 'wrong' && !partMark) {
      orientation = 'unclear'
      why = 'mark-not-seen'
      fixes.push('"Wrong way round" without a visible mark shown as "can\'t tell".')
    }
    issues = issues.filter((i) => i.type !== 'flipped')
    if (orientation === 'wrong') issues.unshift({ type: 'flipped', where: partMark ? `mark on the ${partMark}` : '' })
  }
  if (ctx.checkSoldering && issues.some((i) => SOLDER_ISSUES.includes(i.type))) soldering = 'problem'
  if (soldering === 'problem' && !issues.some((i) => SOLDER_ISSUES.includes(i.type))) issues.push({ type: 'other', where: 'solder joint' })

  let verdict = 'ok'
  if (issues.length || orientation === 'wrong' || soldering === 'problem') verdict = 'problem'
  else if (orientation === 'unclear' || soldering === 'unclear') verdict = 'unclear'
  else if (confidence === 'low') {
    verdict = 'unclear'
    fixes.push('"No problem" with low confidence shown as "unclear".')
  }
  return {
    data: {
      verdict,
      orientation,
      soldering,
      confidence,
      issues,
      observed: String(value.observed ?? '').slice(0, 200),
      lighting,
      partMark,
      boardMark,
      why,
      hint: verdict === 'unclear' || orientation === 'unclear' ? hintFor(ctx, lighting, why) : null,
    },
    issues: fixes,
  }
}

let sim = 0
/** Cycles through every result type so each state can be seen without a key. */
export function simulate(ctx) {
  const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top', 'top-left': 'bottom-right', 'top-right': 'bottom-left', 'bottom-left': 'top-right', 'bottom-right': 'top-left' }
  const at = ctx.markWhere ?? 'left'
  const options = [
    { observed: 'Simulated: no image was analysed.', part_mark: at, board_mark: at, orientation: 'correct', soldering: 'good', lighting: 'ok', confidence: 'medium', issues: [] },
    ctx.polarized
      ? { observed: 'Simulated: no image was analysed.', part_mark: opposite[at] ?? 'right', board_mark: at, orientation: 'wrong', soldering: 'good', lighting: 'ok', confidence: 'medium', issues: [] }
      : { observed: 'Simulated: no image was analysed.', orientation: 'correct', soldering: 'problem', lighting: 'ok', confidence: 'medium', issues: [{ type: 'bridged', where: 'right end' }] },
    { observed: 'Simulated: no image was analysed.', part_mark: 'none', board_mark: 'none', orientation: 'unclear', soldering: 'unclear', lighting: 'dark', confidence: 'low', issues: [] },
  ]
  return JSON.stringify(options[sim++ % options.length])
}
