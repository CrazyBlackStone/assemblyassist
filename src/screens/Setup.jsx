import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useStore } from '../lib/store.js'
import { project, dispatch, saveProject } from '../state/projects.js'
import { pairing, pairUrl, startHost } from '../lib/pairing/pairing.js'
import { collectFiles, sortFiles } from '../lib/gerber/render.js'
import { LAYER_LABEL } from '../lib/gerber/identify.js'
import { rebuild, assignFiles } from '../lib/projects/load.js'
import { isStaleBuild, STALE_MESSAGE } from '../lib/freshImport.js'
import { defaultPlan } from '../lib/plan/plan.js'
import * as OrderPlan from '../lib/ai/tasks/orderPlan.js'
import { useAiTask } from '../lib/ai/useAiTask.js'
import { runTask } from '../lib/ai/provider.js'
import * as ModelCheck from '../lib/ai/tasks/modelCheck.js'
import { prepareModels, modelsCurrent, boardBox } from '../lib/models/prepare.js'
import { loadModelIndex } from '../lib/models/kicad.js'
import { BomList } from '../components/BomList.jsx'
import { CostChip } from '../components/BuildChrome.jsx'
import { Icon, AiBadge, MarkWrong, Switch, Seg } from '../components/ui.jsx'

const BoardView3D = lazy(() => import('../components/BoardView3D.jsx'))

// No accept filters: Allegro (.art), Altium (.GTL, .TXT drill), Eagle (.cmp) and others all
// use different extensions; files are identified by content instead.
const FILE_ROWS = [
  { key: 'gerber', label: 'Gerbers', hint: 'Fab .zip or layer files', icon: 'layers', multiple: true },
  { key: 'cpl', label: 'Placement', hint: 'Pick-and-place (CPL)', icon: 'pin' },
  { key: 'bom', label: 'Bill of Materials', hint: 'Optional', icon: 'table' },
]

/** A Settings-style row that is also a file picker and a drop target. */
function FileRow({ row, file, error, busy, onFiles }) {
  const [over, setOver] = useState(false)
  return (
    <label
      className={`row has-icon button ${over ? 'drop-over' : ''}`}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        onFiles([...e.dataTransfer.files])
      }}
    >
      <input type="file" multiple={row.multiple} onChange={(e) => onFiles([...e.target.files])} aria-label={row.label} />
      <span className="row-icon">
        <Icon name={row.icon} />
      </span>
      <span className="row-main">
        <span className="row-title">{row.label}</span>
        <span className="row-sub">{error ? <span className="err-text t-footnote">{error}</span> : (file ?? row.hint)}</span>
      </span>
      <span className="row-trail">
        {busy ? <span className="spinner" /> : file && !error ? <Icon name="check" className="ico ok-mark" /> : <span>Choose</span>}
        <Icon name="chevron" className="ico chev" />
      </span>
    </label>
  )
}

export function Setup({ navigate }) {
  const p = useStore(project)
  const [errors, setErrors] = useState({})
  const [notes, setNotes] = useState([])
  const [busy, setBusy] = useState(null)
  const [previewSide, setPreviewSide] = useState('top')
  const [picked, setPicked] = useState(null) // { ref, at }: a part picked in the order list

  if (!p) return null
  const s = p.settings

  const onFiles = async (key, list) => {
    if (!list.length) return
    setBusy(key)
    try {
      let files = { ...p.files }
      // A fab zip (or several files) is sorted by content; it may also carry the CPL, BOM and netlist.
      if (key === 'gerber' || list.length > 1 || /\.zip$/i.test(list[0].name)) {
        files = assignFiles(files, sortFiles(await collectFiles(list)), key)
      } else {
        files[key] = { name: list[0].name, text: await list[0].text() }
      }
      const same = (a, b) => (a?.name ?? null) === (b?.name ?? null) && (a?.text?.length ?? 0) === (b?.text?.length ?? 0)
      const bomChanged = !same(files.bom, p.files.bom) || !same(files.cpl, p.files.cpl) || !same(files.netlist, p.files.netlist)
      const hasProgress = Object.keys(p.status).length > 0
      if (bomChanged && hasProgress && !window.confirm('Replacing this file resets the build progress. Continue?')) return
      const { project: next, errors: errs, notes: ns } = await rebuild({ ...p, files }, { bomChanged })
      project.set(next)
      await saveProject(next)
      setErrors(errs)
      setNotes(ns)
    } catch (e) {
      setErrors({ [key]: isStaleBuild(e) ? STALE_MESSAGE : `Could not read the files: ${e.message}` })
    } finally {
      setBusy(null)
    }
  }

  // Pick a part in the list: the preview turns to its side and zooms to it.
  const pick = (ref) => {
    setPreviewSide(p.board?.parts[ref]?.loc?.side === 'bottom' ? 'bottom' : 'top')
    setPicked({ ref, at: Date.now() })
  }
  // Parts whose package the app can't size from its name, and that have no real pads.
  const unknown = Object.values(p.board?.parts ?? {}).filter((x) => !x.pads?.length && !x.fp?.pads?.length && !x.body && (x.size?.code === 'Custom' || x.size?.family === 'generic'))
  const fileLabel = { gerber: p.files.gerbers.length ? `${p.files.gerbers.length} layers` : null, bom: p.files.bom?.name, cpl: p.files.cpl?.name }
  const hasBack = Boolean(p.render?.svgBottom) || Object.values(p.board?.parts ?? {}).some((x) => x.loc?.side === 'bottom')
  const ready = Boolean(p.board && p.plan)

  return (
    <div>
      <header className="navbar">
        <div className="lead">
          <button className="btn back-btn" onClick={() => navigate('/')}>
            <Icon name="back" /> <span className="back-label">Projects</span>
          </button>
        </div>
        <div className="center">{p.name}</div>
        <div className="trail">
          <CostChip />
          <button className="btn primary sm" disabled={!ready} onClick={() => navigate(`/p/${p.id}/build`)}>
            Start Building
          </button>
        </div>
      </header>

      <main className="setup">
        <div className="col">
          <section className="group">
            <h2 className="section-title">Board</h2>
            <div className="list">
              <label className="row">
                <span className="row-title">Name</span>
                <input className="row-input" value={p.name} onChange={(e) => dispatch({ type: 'rename', name: e.target.value })} aria-label="Project name" />
              </label>
              {FILE_ROWS.map((r) => (
                <FileRow key={r.key} row={r} file={fileLabel[r.key]} error={errors[r.key]} busy={busy === r.key} onFiles={(l) => onFiles(r.key, l)} />
              ))}
              <FileRow
                row={{
                  key: 'netlist',
                  label: 'Netlist (IPC-D-356)',
                  icon: 'net',
                  hint: unknown.length ? `Recommended: gives the real pads of ${unknown.slice(0, 4).map((x) => x.ref).join(', ')}${unknown.length > 4 ? ` and ${unknown.length - 4} more` : ''}` : 'Optional: exact pads and pin 1 for every part',
                }}
                file={p.files.netlist ? `${p.files.netlist.name} · real pads and pin numbers` : null}
                error={errors.netlist}
                busy={busy === 'netlist'}
                onFiles={(l) => onFiles('netlist', l)}
              />
            </div>
            <p className="section-foot">
              Drop the fab zip from any EDA tool (KiCad, Altium, Allegro, Eagle). Layers are recognised from their contents, and a CPL, BOM or netlist inside the zip is picked up too. Pads come from the paste layer; the netlist adds pin numbers, so pin 1 and cathodes are exact.
              {!p.files.netlist && ' Export it from KiCad (File → Fabrication Outputs → IPC-D-356), Altium (Fabrication Outputs → Test Point Report, IPC-D-356A) or Allegro (File → Export → IPC 356).'}
            </p>
          </section>

          {(p.render || p.board) && (
            <section className="group">
              <div className="section-title">
                Preview
                <span className="spacer" />
                {hasBack && p.render && (
                  <button className="btn sm tinted" onClick={() => setPreviewSide(previewSide === 'top' ? 'bottom' : 'top')}>
                    <Icon name="flip" /> {previewSide === 'top' ? 'Show Back' : 'Show Front'}
                  </button>
                )}
              </div>
              {p.render && (
                <div className="preview">
                  <Suspense fallback={<div className="empty-cam"><div className="spinner" /></div>}>
                    <BoardView3D project={{ ...p, current: null }} side={previewSide} highlightRef={picked?.ref ?? null} focusRef={picked} compact onFlip={null} modelsPending={!modelsCurrent(p.models, p.board)} />
                  </Suspense>
                </div>
              )}
              {p.board && (
                <div className="layers">
                  <span className="chip">{Object.keys(p.board.parts).length} parts</span>
                  {p.render && (
                    <span className="chip">
                      {p.render.size.w.toFixed(0)} × {p.render.size.h.toFixed(0)} mm
                    </span>
                  )}
                  {p.render?.layers?.length > 0 && <span className="chip">{p.render.layers.length} layers</span>}
                  {p.board.excluded.length > 0 && <span className="chip">{p.board.excluded.length} DNP</span>}
                  {!p.render?.svg && <span className="chip">No Gerbers: outline from parts</span>}
                </div>
              )}
              {p.files.gerbers.length > 0 && <LayerList files={p.files} />}
              {notes.length > 0 && (
                <details className="section-foot">
                  <summary className="note" style={{ cursor: 'pointer' }}>
                    {notes.length} note{notes.length > 1 ? 's' : ''} about these files
                  </summary>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          {p.board?.hasLocations && <ModelsSection p={p} />}

          <section className="group">
            <h2 className="section-title">Assembly</h2>
            <div className="list">
              <div className="row has-icon">
                <span className="row-icon">
                  <Icon name="flame" />
                </span>
                <span className="row-main">
                  <span className="row-title">Check Soldering</span>
                  <span className="row-sub">Turn off when using solder paste</span>
                </span>
                <Switch checked={s.verifySoldering} onChange={(v) => dispatch({ type: 'setting', key: 'verifySoldering', value: v })} label="Check soldering" />
              </div>
              <div className="row has-icon">
                <span className="row-icon">
                  <Icon name="spark" />
                </span>
                <span className="row-main">
                  <span className="row-title">Companion Personality</span>
                  <span className="row-sub">Parvis cheers you on, gives heads-ups before tricky parts, and offers tips on its own</span>
                </span>
                <Switch checked={Boolean(s.personality)} onChange={(v) => dispatch({ type: 'setting', key: 'personality', value: v })} label="Companion personality" />
              </div>
              <div className="row has-icon">
                <span className="row-icon">
                  <Icon name="camera" />
                </span>
                <span className="row-main">
                  <span className="row-title">Camera</span>
                </span>
                <Seg value={s.cameraSource} options={[['phone', 'Phone'], ['local', 'This Device']]} onChange={(v) => dispatch({ type: 'setting', key: 'cameraSource', value: v })} />
              </div>
              <div className="row has-icon">
                <span className="row-icon">
                  <Icon name="mic" />
                </span>
                <span className="row-main">
                  <span className="row-title">Microphone</span>
                </span>
                <Seg value={s.micSource} options={[['laptop', 'Laptop'], ['phone', 'Phone']]} onChange={(v) => dispatch({ type: 'setting', key: 'micSource', value: v })} />
              </div>
              <div className="row has-icon">
                <span className="row-icon">
                  <Icon name="speaker" />
                </span>
                <span className="row-main">
                  <span className="row-title">Voice</span>
                  <span className="row-sub">Where Parvis talks</span>
                </span>
                <Seg value={s.voiceOut ?? 'laptop'} options={[['laptop', 'Laptop'], ['phone', 'Phone']]} onChange={(v) => dispatch({ type: 'setting', key: 'voiceOut', value: v })} />
              </div>
              <button className="row has-icon button" style={{ width: '100%', border: 0, background: 'transparent', textAlign: 'left' }} onClick={() => dispatch({ type: 'setting', key: 'viewRotation', value: ((s.viewRotation ?? 0) + 90) % 360 })}>
                <span className="row-icon">
                  <Icon name="rotate" />
                </span>
                <span className="row-main">
                  <span className="row-title">Board Orientation</span>
                  <span className="row-sub">Match how the board sits in front of you</span>
                </span>
                <span className="row-trail tnum">
                  {s.viewRotation ?? 0}°
                  <Icon name="chevron" className="ico chev" />
                </span>
              </button>
            </div>
          </section>

          {(s.cameraSource === 'phone' || s.micSource === 'phone' || s.voiceOut === 'phone') && <PhonePair />}
        </div>

        <div className="col">
          <OrderSection p={p} picked={picked?.ref ?? null} onPick={pick} />
        </div>
      </main>
    </div>
  )
}

const ORDER = ['copper', 'soldermask', 'silkscreen', 'solderpaste', 'outline', 'drill']

/** Which layer each uploaded file was recognised as, in a few chips. */
function LayerList({ files }) {
  const sideName = (s) => (s === 'top' ? 'Top' : s === 'bottom' ? 'Bottom' : '')
  const layers = [...files.gerbers].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))
  return (
    <details className="section-foot">
      <summary style={{ cursor: 'pointer' }}>
        {layers.length} layers recognised{files.netlist ? ', plus a netlist' : ''}
        {files.unused?.length ? ` · ${files.unused.length} files not used` : ''}
      </summary>
      <div className="layers" style={{ marginTop: 8, padding: 0 }}>
        {layers.map((l) => (
          <span key={l.name} className="chip" title={l.name}>
            <b>
              {sideName(l.side)} {LAYER_LABEL[l.type] ?? l.type}
            </b>{' '}
            <span className="faint">{l.name}</span>
          </span>
        ))}
        {(files.assembly ?? []).map((l) => (
          <span key={l.name} className="chip" title="Outlines each part's body, so parts are drawn at their real size">
            <b>
              {sideName(l.side)} Assembly
            </b>{' '}
            <span className="faint">{l.name}</span>
          </span>
        ))}
        {files.netlist && (
          <span className="chip" title="Pad positions for every part">
            <b>Netlist</b> <span className="faint">{files.netlist.name}</span>
          </span>
        )}
        {(files.unused ?? []).map((l) => (
          <span key={l.name} className="chip faint" title={LAYER_LABEL[l.type]}>
            {l.name}
          </span>
        ))}
      </div>
    </details>
  )
}

function PhonePair() {
  const pair = useStore(pairing)
  const [qr, setQr] = useState(null)
  useEffect(() => {
    startHost()
  }, [])
  const url = pair.code ? pairUrl(pair.code) : null
  useEffect(() => {
    if (url) QRCode.toDataURL(url, { margin: 1, width: 300 }).then(setQr)
  }, [url])
  const ok = pair.status === 'paired'
  return (
    <section className="group">
      <h2 className="section-title">Phone</h2>
      <div className="list">
        <div className="pair">
          {qr && <img className="qr" src={qr} alt="Scan with the phone" />}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <span className="t-subhead muted">Scan with the phone’s camera, or enter the code on the phone.</span>
            <div className="code">{pair.code ?? '······'}</div>
            <span className="t-subhead" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: ok ? 'var(--green)' : 'var(--label-2)', fontWeight: 600 }}>
              <span className={`status-dot ${ok ? 'on' : ''}`} /> {ok ? 'Streaming' : pair.status === 'linked' ? 'Linked' : 'Waiting for phone'}
            </span>
            {pair.error && <span className="err-text">{pair.error}</span>}
          </div>
        </div>
      </div>
      <p className="section-foot">
        Won’t connect?{' '}
        <a href="https://github.com/CrazyBlackStone/assemblyassist/blob/main/docs/phone-hotspot.md" target="_blank" rel="noreferrer">
          Use the phone’s hotspot
        </a>
        . Don’t point the camera at confidential designs.
      </p>
    </section>
  )
}

/**
 * 3D models, checked once per board: KiCad footprint files, an AI check that each model is the
 * right package, then a measured fit against the pads (no AI). Runs by itself after a board loads.
 */
function ModelsSection({ p }) {
  const [run, setRun] = useState({ status: 'idle', step: null, error: null })
  const runs = useRef(0)
  const board = p.board
  const current = modelsCurrent(p.models, board)

  // Each run is numbered; only the latest one may change the status or save its result, so a
  // board that changes mid-check (a file added) starts a fresh check instead of waiting forever.
  const check = async () => {
    const b = board
    const id = ++runs.current
    const mine = () => runs.current === id
    setRun({ status: 'loading', step: 'Starting', error: null })
    try {
      const index = await loadModelIndex()
      const aiCheck = async (items) => {
        const r = await runTask({
          task: ModelCheck.TASK,
          messages: ModelCheck.buildMessages(items),
          simulate: () => ModelCheck.simulate(items),
          validate: (text) => ModelCheck.validate(items, index, text),
          format: 'text',
          inputSummary: ModelCheck.inputSummary(items),
          fallbackAction: 'Kept the downloaded models; each was still measured against its pads.',
        })
        return r.ok ? { data: r.data, issues: r.issues, meta: r.meta } : null
      }
      const res = await prepareModels(b, { aiCheck, outline: boardBox(project.get()?.render), onStep: (step) => mine() && setRun((r) => ({ ...r, step })) })
      if (!mine()) return
      if (project.get()?.board === b) dispatch({ type: 'set-models', board: res.board, models: res.models })
      setRun({ status: 'idle', step: null, error: null })
    } catch (e) {
      if (mine()) setRun({ status: 'error', step: null, error: e.message })
    }
  }

  useEffect(() => {
    if (!current) check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, current])

  const m = current ? p.models : null
  const changed = (m?.groups ?? []).filter((g) => g.source === 'ai' || g.source === 'size fix' || g.used < g.refs.length)
  const reasonOf = (g) => {
    const r = m.byRef[g.refs.find((ref) => m.byRef[ref]?.status === 'generated') ?? g.refs[0]]
    return r?.reason ?? ''
  }
  const short = (path) => path?.split('/').pop().replace(/\.wrl$/, '')
  return (
    <section className="group">
      <div className="section-title">
        3D Models
        <span className="spacer" />
        {m && (
          <button className="btn sm plain" onClick={check} disabled={run.status === 'loading'}>
            Check Again
          </button>
        )}
      </div>
      <div className="list">
        {run.status === 'loading' ? (
          <div className="row">
            <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
            <span className="row-main">
              <span className="row-title">Checking each part’s 3D model</span>
              <span className="row-sub">{run.step}…</span>
            </span>
          </div>
        ) : run.status === 'error' ? (
          <div className="row">
            <span className="row-main">
              <span className="row-title err-text">Model check failed</span>
              <span className="row-sub">{run.error} Parts are drawn from their pads.</span>
            </span>
            <button className="btn sm" onClick={check}>
              Retry
            </button>
          </div>
        ) : m ? (
          <div className="row">
            <span className="row-main">
              <span className="row-title">
                {m.counts.kicad} KiCad model{m.counts.kicad === 1 ? '' : 's'} · {m.counts.generated} drawn from pads
              </span>
              <span className="row-sub">
                Each model was measured against its part’s pads{m.ai ? ', and its name checked by AI' : ''}.
                {m.counts.generated > 0 &&
                  ` Drawn from pads: ${[
                    m.counts.noModel && `${m.counts.noModel} with no KiCad model`,
                    m.counts.sizeCheck && `${m.counts.sizeCheck} that didn’t fit their model`,
                    m.counts.download && `${m.counts.download} whose model didn’t download (Check Again)`,
                  ]
                    .filter(Boolean)
                    .join(', ')}.`}
              </span>
            </span>
            {m.ai && (
              <span className="card-row" style={{ gap: 6 }}>
                <AiBadge simulated={m.ai.meta?.simulated} />
                <MarkWrong
                  task={ModelCheck.TASK}
                  meta={m.ai.meta}
                  inputSummary={`${m.groups.length} footprints`}
                  modelSaid={m.groups
                    .filter((g) => g.ai)
                    .map((g) => `${g.footprint}: ${g.ai.verdict}${g.ai.model ? ` ${short(g.ai.model)}` : ''}`)
                    .join(' | ')}
                  uiAction="Used the checked models."
                  options={['Wrong model', 'Should be drawn from pads', 'Had a right model']}
                />
              </span>
            )}
          </div>
        ) : null}
        {m &&
          changed.map((g) => (
            <div key={g.id} className="row">
              <span className="row-main">
                <span className="row-title t-subhead">
                  <b>{g.refs.slice(0, 6).join(' ')}{g.refs.length > 6 ? ` +${g.refs.length - 6}` : ''}</b> <span className="faint">{g.footprint}</span>
                </span>
                <span className="row-sub">
                  {g.used ? `${g.source === 'ai' ? 'AI picked' : g.source === 'size fix' ? 'Size fixed:' : 'Model'} ${short(g.path)}` : 'Drawn from its pads'}
                  {' · '}
                  {reasonOf(g) || g.ai?.reason}
                </span>
              </span>
              {g.source === 'ai' && <AiBadge simulated={m.ai?.meta?.simulated} />}
            </div>
          ))}
      </div>
      {m?.ai?.issues?.length > 0 && <p className="section-foot note">App fixed: {m.ai.issues.join(' ')}</p>}
      <p className="section-foot">3D models from the KiCad library (CC-BY-SA 4.0). A part without a fitting model is drawn from its pads{board.parts && Object.values(board.parts).some((x) => x.body?.source === 'assembly drawing') ? ' and its outline in the assembly drawing' : ''}.</p>
    </section>
  )
}

function OrderSection({ p, picked, onPick }) {
  const ai = useAiTask(OrderPlan.TASK)
  if (!p.plan) {
    return (
      <section className="group">
        <h2 className="section-title">Build Order</h2>
        <div className="list">
          <div className="row">
            <span className="row-main">
              <span className="row-title muted">No parts yet</span>
              <span className="row-sub">Add a placement file or BOM to see the parts.</span>
            </span>
          </div>
        </div>
      </section>
    )
  }
  const suggest = () =>
    ai.run({
      key: p.board.id,
      messages: OrderPlan.buildMessages(p.board),
      simulate: () => OrderPlan.simulate(p.board),
      validate: (v) => OrderPlan.validate(p.board, v),
      format: 'text',
      inputSummary: OrderPlan.inputSummary(p.board),
      fallbackAction: 'Kept the current order.',
    })
  return (
    <section className="group">
      <div className="section-title">
        Build Order
        <span className="spacer" />
        {p.plan.source !== 'default' && (
          <button className="btn sm plain" onClick={() => dispatch({ type: 'set-plan', plan: defaultPlan(p.board) })}>
            Reset
          </button>
        )}
        <button className="btn sm tinted" onClick={suggest} disabled={ai.status === 'loading'}>
          {ai.status === 'loading' ? <span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> : <Icon name="spark" />} Suggest Order
        </button>
      </div>
      <p className="section-foot" style={{ marginTop: -2 }}>
        Hardest and largest parts first, small parts smallest first, tall and through-hole parts last. Tap a part to see it on the board; drag parts or whole groups to change the order.
      </p>
      {ai.status === 'error' && <div className="err-text" style={{ padding: '0 16px' }}>Suggestion failed: {ai.error}</div>}
      {ai.status === 'done' && (
        <div className="cat" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 0 0 1.5px var(--tint), var(--shadow)' }}>
          <div className="card-row">
            <AiBadge simulated={ai.meta.simulated} />
            <span className="t-headline">Suggested Order</span>
            <span className="spacer" />
            <MarkWrong
              task="orderPlan"
              meta={ai.meta}
              inputSummary={OrderPlan.inputSummary(p.board)}
              modelSaid={ai.data.categories.map((c) => `${c.name}: ${c.refs.join(',')}`).join(' | ')}
              uiAction={ai.issues.length ? `Corrected: ${ai.issues.join(' ')}` : 'Offered the order to accept.'}
              options={['Bad grouping', 'Bad order']}
            />
          </div>
          {ai.data.categories.map((c, i) => (
            <div key={c.id} className="t-subhead">
              <b>
                {i + 1}. {c.name}
              </b>{' '}
              <span className="muted">{c.reason}</span>
              <div className="faint t-footnote">{c.refs.join(' ')}</div>
            </div>
          ))}
          {ai.issues.length > 0 && <div className="note">App fixed: {ai.issues.join(' ')}</div>}
          <div className="card-row">
            <span className="spacer" />
            <button className="btn sm" onClick={ai.reset}>
              Keep Mine
            </button>
            <button className="btn primary sm" onClick={() => (dispatch({ type: 'set-plan', plan: { ...ai.data, source: ai.meta.simulated ? 'simulated' : 'ai', model: ai.meta.model } }), ai.reset())}>
              Use This Order
            </button>
          </div>
        </div>
      )}
      <BomList plan={p.plan} board={p.board} status={p.status} current={picked} onPick={onPick} onSwapSides={() => dispatch({ type: 'swap-sides' })} onChange={(plan) => dispatch({ type: 'set-plan', plan })} />
    </section>
  )
}
