import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../lib/store.js'
import { ui, setUi } from '../state/ui.js'
import { dispatch } from '../state/projects.js'
import { usage, costSummary, formatUsd } from '../state/logs.js'
import { voice, pttDown, pttUp, setHandsFree, runCommand, handleUtterance } from '../lib/voice/controller.js'
import { suggestions, phrasebook, GREETING, NAME } from '../lib/voice/companion.js'
import { packageGeometry } from '../lib/bom/packages.js'
import { categoryOf } from '../lib/plan/plan.js'
import { entryById } from '../lib/ai/tasks/assistant.js'
import library from '../data/techniques.json'
import { BomList } from './BomList.jsx'
import { Icon, AiBadge, MarkWrong } from './ui.jsx'

// ---------------- BOM rail ----------------

/** Collapsed: a thin bar of ref des in build order. Tap to open the full draggable list. */
export function BomRail({ project }) {
  const open = useStore(ui, (s) => s.railOpen)
  const twoSided = new Set(project.plan.categories.map((c) => c.side ?? 'top')).size > 1
  const curRef = useRef(null)
  useEffect(() => {
    curRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [project.current])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') setUi({ railOpen: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <>
      <nav className="rail glass" onClick={() => setUi({ railOpen: true })} aria-label="Build order (tap to edit)">
        {project.plan.categories.map((c, ci) => (
          <div key={c.id} style={{ display: 'contents' }}>
            {twoSided && (ci === 0 || project.plan.categories[ci - 1].side !== c.side) && <span className="side-tag">{c.side === 'bottom' ? 'BACK' : 'FRONT'}</span>}
            {ci > 0 && project.plan.categories[ci - 1].side === c.side && <span className="gap" />}
            {c.refs.map((r) => (
              <span key={r} ref={r === project.current ? curRef : undefined} className={`r ${r === project.current ? 'cur' : (project.status[r] ?? '')}`}>
                {r}
              </span>
            ))}
          </div>
        ))}
      </nav>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 19 }} onClick={() => setUi({ railOpen: false })} />
          <aside className="drawer glass" aria-label="Build order">
            <div className="card-row">
              <h2 className="t-title2">Build Order</h2>
              <span className="spacer" />
              <button className="btn sm plain" onClick={() => setUi({ railOpen: false })}>
                Done
              </button>
            </div>
            <p className="section-foot" style={{ padding: '0 4px', marginTop: -6 }}>
              Tap a part to jump to it. Drag to reorder.
            </p>
            <BomList
              plan={project.plan}
              board={project.board}
              status={project.status}
              current={project.current}
              verifications={project.verifications}
              onChange={(plan) => dispatch({ type: 'set-plan', plan })}
              onPick={(ref) => dispatch({ type: 'jump', ref })}
              onSwapSides={() => dispatch({ type: 'swap-sides' })}
            />
          </aside>
        </>
      )}
    </>
  )
}

// ---------------- voice bar ----------------

const tips = library.tips ?? {}

/** Bottom bar: what was heard, what the app says, and a one-line tip for the current part. */
export function VoiceBar({ project }) {
  const v = useStore(voice)
  const u = useStore(ui)
  const chips = suggestions(project, u)
  const say = (text) => (/what can i say/i.test(text) ? setUi({ phrasebook: true }) : handleUtterance(text))
  const part = project.current ? project.board.parts[project.current] : null
  const family = part ? packageGeometry(part).family : null
  const cat = part ? categoryOf(project.plan, part.ref) : null
  const guidance = part ? (tips[family] ?? tips.generic) : ''
  const phoneMic = project.settings.micSource === 'phone'

  useEffect(() => {
    const down = (e) => {
      if (e.repeat || e.key.toLowerCase() !== 't' || ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return
      pttDown()
    }
    const up = (e) => e.key.toLowerCase() === 't' && pttUp()
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  return (
    <footer className="voicebar glass">
      <button
        className={`mic ${v.listening || (v.handsFree && v.awakeUntil) ? 'live' : ''} ${v.handsFree ? 'armed' : ''}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId)
          pttDown()
        }}
        onPointerUp={pttUp}
        onPointerCancel={pttUp}
        aria-label="Hold to talk (T)"
        title="Hold to talk (T)"
      >
        <Icon name={phoneMic ? 'phone' : 'mic'} />
        <span className="lvl" style={{ opacity: v.handsFree ? Math.min(1, v.level * 2) : 0, transform: `scale(${1 + v.level * 0.25})` }} />
      </button>
      <div className="vtext" aria-live="polite">
        <div className="vheard">
          {v.busy === 'transcribing' ? (
            <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />
          ) : v.heard ? (
            <>
              {v.heardMeta && <AiBadge simulated={false} />}
              <q>{v.heard}</q>
              {v.heardMeta && (
                <MarkWrong task="stt" meta={v.heardMeta} inputSummary={`${v.heardMeta.audioSeconds ?? '?'} s of audio`} modelSaid={v.heard} uiAction="Ran the command it heard." options={['Misheard']} onMarked={() => runCommand({ type: 'back' })} />
              )}
            </>
          ) : (
            <span className="faint">
              {v.awakeUntil ? 'Listening…' : v.handsFree ? `Start with “${NAME}”: “${NAME}, next”` : v.say || !cat ? `Hold the mic or press T: “${NAME}, next”` : cat.name}
            </span>
          )}
        </div>
        <div className="vsay">
          {v.busy === 'thinking' ? (
            <>
              <span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> <span className="muted">Thinking…</span>
            </>
          ) : v.say ? (
            <>
              {v.sayMeta && <AiBadge simulated={v.sayMeta.simulated} />}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.say}</span>
              {v.sources.map((id) => (
                <span key={id} className="src" title={entryById(id)?.steps.join(' ')}>
                  {entryById(id)?.title}
                </span>
              ))}
              {v.sayMeta && (
                <MarkWrong task="assistant" meta={v.sayMeta} inputSummary={`"${v.sayFrom?.utterance}"`} modelSaid={JSON.stringify(v.sayFrom?.data)} uiAction={`Did "${v.sayFrom?.data.action}" and said: ${v.say}`} options={['Wrong action', 'Wrong answer']} />
              )}
            </>
          ) : (
            <span>{Object.keys(project.status).length ? guidance : GREETING}</span>
          )}
        </div>
        {chips.length > 0 && (
          <div className="vsuggest">
            <span className="faint">Say “{NAME},” then</span>
            {chips.map((c) => (
              <button key={c} className="saychip" onClick={() => say(c)} title="Tap to say it">
                “{c}”
              </button>
            ))}
          </div>
        )}
        {v.error && <div className="err-text">{v.error}</div>}
      </div>
      <div className="vside">
        <button
          className={`btn sm ${v.handsFree ? 'on' : ''}`}
          onClick={() => setHandsFree(!v.handsFree)}
          aria-pressed={v.handsFree}
          title={`Listen without holding the button. Start with “${NAME}”, like “${NAME}, next”: anything else is ignored.`}
        >
          {v.handsFree ? (v.awakeUntil ? 'Listening…' : `Say “${NAME}”`) : 'Hands-Free'}
        </button>
        <button className="btn sm plain" onClick={() => setUi({ phrasebook: true })} title="Everything you can say">
          <Icon name="list" /> What can I say?
        </button>
      </div>
      {/* In the page body: inside the glass bar a fixed-position sheet would be trapped in the bar. */}
      {u.phrasebook && createPortal(<Phrasebook project={project} onSay={(text) => (setUi({ phrasebook: false }), handleUtterance(text))} />, document.body)}
    </footer>
  )
}

/** Everything you can say to Parvis, with examples from this board. Tap one to say it. */
function Phrasebook({ project, onSay }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && setUi({ phrasebook: false })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="scrim" onClick={() => setUi({ phrasebook: false })}>
      <div className="sheet phrasebook" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="What you can say">
        <div className="card-row">
          <div>
            <h2 className="t-title2" style={{ margin: 0 }}>Things you can say</h2>
            <div className="muted t-subhead">Start everything you say with “{NAME}”: “{NAME}, next”. Without the name it’s ignored, so other people talking nearby never count. Or say “{NAME}”, wait for the chime, then the command. Hold the mic (or press T) to talk, or turn on Hands-Free. Tap any of these to try it.</div>
          </div>
          <span className="spacer" />
          <button className="btn sm" onClick={() => setUi({ phrasebook: false })}>
            Done
          </button>
        </div>
        <div className="phrase-groups">
          {phrasebook(project).map((g) => (
            <section key={g.title} className="phrase-group">
              <h3 className="t-footnote muted">{g.title}</h3>
              {g.items.map(([phrase, what]) => (
                <button key={phrase} className="phrase" onClick={() => onSay(phrase)}>
                  <span className="saychip">“{phrase}”</span>
                  {what && <span className="muted t-footnote">{what}</span>}
                </button>
              ))}
            </section>
          ))}
        </div>
        <p className="muted t-footnote" style={{ margin: 0 }}>
          Not sure how to say it? Just ask in your own words, like “can we do the LEDs after this?” or “what’s the trick for tiny parts?” I’ll work it out.
        </p>
      </div>
    </div>
  )
}

// ---------------- top bar pieces ----------------

export function CostChip() {
  const calls = useStore(usage, (s) => s.calls)
  const sum = costSummary(calls)
  return (
    <button className="chip cost" onClick={() => setUi({ logOpen: true })} title="Cost and failure log">
      {formatUsd(sum.known)}
      {sum.unknownCalls > 0 && <span className="unk">+{sum.unknownCalls}?</span>}
      <Icon name="log" className="ico" />
    </button>
  )
}
