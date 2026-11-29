import { useMemo } from 'react'
import { useStore } from '../lib/store.js'
import { packageGeometry, sizeInfo, sizeTwins, chipSizesOnBoard, CHIP_SIZES } from '../lib/bom/packages.js'
import { refPrefix } from '../lib/bom/refs.js'
import { nextAfterCurrent, progress } from '../state/projects.js'
import { ui } from '../state/ui.js'
import { SIDE_NAME } from '../lib/plan/plan.js'
import { headingFor } from '../lib/view.js'
import { runCommand } from '../lib/voice/controller.js'
import { runReview } from '../lib/verify/flow.js'
import { Closeup, orientationText } from './Closeup.jsx'
import { Icon } from './ui.jsx'

// Panel 1: the current part. Its size (so a 0402 isn't mistaken for an 0603), a close-up of
// where it goes, turned exactly like the 3D board, which way its mark faces, what's next, and
// three labelled controls.

/** The chip sizes used on this board for this kind of part, drawn to scale. */
function SizeLadder({ codes, current }) {
  const maxL = Math.max(...codes.map((c) => CHIP_SIZES[c][0]))
  const k = 40 / maxL
  return (
    <div className="ladder" aria-label={`Sizes on this board: ${codes.join(', ')}`}>
      {codes.map((code) => {
        const [L, W] = CHIP_SIZES[code]
        return (
          <div key={code} className={`rung ${code === current ? 'on' : ''}`}>
            <svg width={44} height={30} viewBox="-22 -15 44 30" aria-hidden>
              <rect x={(-L * k) / 2} y={(-W * k) / 2} width={L * k} height={W * k} rx={Math.min(L, W) * k * 0.15} />
            </svg>
            <span>{code}</span>
          </div>
        )
      })}
    </div>
  )
}

export function PartPanel({ project }) {
  const viewHeading = useStore(ui, (s) => s.viewHeading)
  const { board, current, settings } = project
  const part = current ? board.parts[current] : null
  const next = nextAfterCurrent(project)
  const canUndo = project.history.length > 0
  const twins = useMemo(() => sizeTwins(board), [board])
  const ladder = useMemo(() => (part ? chipSizesOnBoard(board, refPrefix(part.ref)) : []), [board, part])

  if (!part) {
    const pr = progress(project)
    return (
      <section className="panel p1 glass" aria-label="Current part">
        <div>
          <div className="ref">Done</div>
          <div className="val">
            {pr.placed} of {pr.total} placed
          </div>
        </div>
        <div className="glyph-stage" style={{ color: 'var(--green)' }}>
          <Icon name="check" className="ico" />
        </div>
        <button className="btn primary xl" onClick={runReview}>
          Review All Parts
        </button>
        <button className="btn" onClick={() => runCommand({ type: 'back' })} disabled={!canUndo}>
          <Icon name="undo" /> Undo Last
        </button>
      </section>
    )
  }

  const g = packageGeometry(part)
  const size = part.size ?? sizeInfo(part, g)
  const side = part.loc?.side === 'bottom' ? 'bottom' : 'top'
  const heading = viewHeading ?? headingFor(settings.viewRotation ?? 0)
  const label = part.loc ? orientationText(part, g, heading) : null
  const twoSided = project.plan.categories.some((c) => c.side === 'bottom') && project.plan.categories.some((c) => c.side !== 'bottom')
  const prev = project.history.length ? board.parts[/^(\S+) placed$/.exec(project.history[project.history.length - 1].label)?.[1]] : null
  const flipped = twoSided && prev?.loc && (prev.loc.side === 'bottom') !== (side === 'bottom')
  const twin = twins[part.ref]

  return (
    <section className="panel p1 glass" aria-label="Current part">
      <div>
        <div className="ref">{part.ref}</div>
        <div className="val">{part.value || '—'}</div>
        <div className="size-line">
          <span className="size-code" title={size.label}>
            {size.inferred ? '≈ ' : ''}
            {size.code}
          </span>
          <span>{size.dims}</span>
          {twoSided && <span>{SIDE_NAME[side]}</span>}
        </div>
      </div>
      {flipped && (
        <div className="flip-note">
          <Icon name="flip" /> Turn the board over to the {SIDE_NAME[side].toLowerCase()}
        </div>
      )}
      {twin && (
        <div className="twin-note">
          Also {part.value} in {twin.map((t) => `${t.code} (${t.refs.slice(0, 3).join(', ')}${t.refs.length > 3 ? '…' : ''})`).join(', ')}. Take the {size.code}.
        </div>
      )}
      <div className="glyph-stage">{part.loc ? <Closeup project={project} part={part} heading={heading} /> : <span className="muted">No position for this part</span>}</div>
      {label ? (
        <div className="orient">
          <span className="arrow">{label.arrow}</span> {label.name} {label.word}
          <small>Line it up with the amber mark</small>
        </div>
      ) : (
        <div className="orient none">Either way round</div>
      )}
      {size.family === 'chip' && ladder.length > 1 && <SizeLadder codes={ladder} current={size.code} />}
      {next && (
        <div className="up-next">
          <span className="label">Up Next</span>
          <span className="what">
            {next} <span>{board.parts[next].value}</span> <span>{board.parts[next].size?.code}</span>
          </span>
        </div>
      )}
      <div className="controls">
        <button className="btn" onClick={() => runCommand({ type: 'back' })} disabled={!canUndo} title="Back (Z)">
          <Icon name="undo" /> Back
        </button>
        <button className="btn" onClick={() => runCommand({ type: 'skip' })} title="Skip (S)">
          <Icon name="skip" /> Skip
        </button>
        <button className="btn primary" onClick={() => runCommand({ type: 'placed' })} title="Placed (Space)">
          <Icon name="placed" /> Placed
        </button>
      </div>
    </section>
  )
}
