import { createStore } from '../store.js'
import { parseCommand, HELP_TEXT } from './grammar.js'
import { speak, sayRef, getLastSpoken, listen, canRecognize, isSpeaking, chime } from './speech.js'
import { gate, pickHeard, WAKE_WINDOW_MS } from './wake.js'
import { sendToPhone } from '../pairing/pairing.js'
import { createRecorder } from './recorder.js'
import { transcribe, sttEngine } from './stt.js'
import { project, dispatch, STATUS, nextAfterCurrent, currentSide } from '../../state/projects.js'
import { setUi, ui } from '../../state/ui.js'
import { describeLocation } from '../geometry/board.js'
import { runTask, taskConfig } from '../ai/provider.js'
import * as Assistant from '../ai/tasks/assistant.js'
import { placeCurrent, checkPart, confirmCheck, runReview } from '../verify/flow.js'
import { startAlign, autoAlign, saveAlign, setAlignCorners } from '../verify/align.js'
import { turnCorners } from '../geometry/board.js'
import { getVideo, torchState, switchTorch, focusState, focusCamera } from '../camera.js'
import { focusOnBoard, focusTarget } from '../verify/focusing.js'
import { sideWord, NAME } from './companion.js'
import { personalityOn, onPlaced, headsUp, onSkipped, onUndone, onCheck, touch, spoke } from './personality.js'
import { categoryOf } from '../plan/plan.js'

// Voice: capture → speech-to-text model (or browser fallback) → simple command grammar →
// language model for anything else. Buttons call the same `execute`.

export const voice = createStore({
  key: null,
  storage: null,
  initial: {
    handsFree: false,
    listening: false, // push-to-talk held
    level: 0,
    busy: null, // 'transcribing' | 'thinking'
    heard: '',
    heardMeta: null, // STT meta when a model transcribed it
    say: '',
    sayMeta: null, // assistant meta when a model answered
    sayFrom: null, // { utterance, data } for mark-as-wrong
    sources: [],
    error: null,
    awakeUntil: 0, // hands-free: a bare "Parvis" opens a short window for one command
    ignored: 0, // hands-free speech that wasn't for Parvis (not shown: it may be someone else's)
  },
})
const setV = (patch) => voice.set((s) => ({ ...s, ...patch }))

export function spokenValue(part) {
  const v = String(part.value ?? '').trim()
  const m = /^(\d+(?:\.\d+)?)\s*([pnuµmkM])?(\d+)?\s*(F|H|Ω|ohm)?$/i.exec(v)
  if (!m) return v || 'no value'
  const UNIT = { p: 'pico', n: 'nano', u: 'micro', µ: 'micro', m: 'milli', k: 'kilo', M: 'mega' }
  const [, num, prefix, tail, unit] = m
  const word = unit ? (/f/i.test(unit) ? 'farad' : /h/i.test(unit) ? 'henry' : 'ohm') : /^R/i.test(part.ref) ? 'ohm' : ''
  return `${tail ? `${num} point ${tail}` : num} ${prefix ? UNIT[prefix] : ''}${word}`.replace(/\s+/g, ' ').trim()
}

const describe = (p, ref) => `${sayRef(ref)}, ${spokenValue(p.board.parts[ref])}`
const videoAspect = () => {
  const v = getVideo()
  return v?.videoWidth ? v.videoWidth / v.videoHeight : 16 / 9
}

function reply(say, extra = {}) {
  setV({ say, sayMeta: null, sayFrom: null, sources: [], busy: null, proactive: false, ...extra })
  if (say) {
    spoke(null) // so Parvis doesn't chime in again right after answering
    speak(say)
  }
}

/** Run one command; returns the sentence shown and spoken (in Parvis's voice: warm and short). */
export function execute(cmd) {
  const p = project.get()
  if (!p?.board) return 'Open a project first, and I’ll take it from there.'
  const u = ui.get()
  // While the outline is up, "save" and "next" mean "keep this outline".
  if (u.aligning && ['placed', 'confirm', 'save-align'].includes(cmd.type)) return saveAlign({ quiet: true })
  switch (cmd.type) {
    case 'placed': {
      const away = touch()
      const ref = placeCurrent()
      if (!ref) return 'Everything’s placed already. Say review and I’ll check them all.'
      const q = project.get()
      const n = q.current
      const fun = personalityOn(q)
      if (!n) return fun ? 'That’s every part. You did it! Say review and I’ll look them all over.' : 'That’s every part. Say review to check them.'
      const nextSide = q.board.parts[n].loc?.side === 'bottom' ? 'bottom' : 'top'
      const flip = (q.board.parts[ref].loc?.side === 'bottom') !== (nextSide === 'bottom')
      const lead = fun ? onPlaced(q, ref, { away }) : ''
      const turn = flip ? (fun ? `That’s the ${sideWord(nextSide === 'bottom' ? 'top' : 'bottom')} done! Turn the board over.` : `Turn the board over to the ${sideWord(nextSide)}.`) : ''
      const tip = fun ? headsUp(q, n) : ''
      return [flip ? turn : lead, `Next up: ${describe(q, n)}.`, tip].filter(Boolean).join(' ')
    }
    case 'skip': {
      touch()
      const ref = cmd.ref ?? p.current
      if (!ref) return 'Nothing to skip right now.'
      dispatch({ type: 'mark', ref, status: STATUS.skipped })
      const n = project.get().current
      const lead = personalityOn(p) ? onSkipped() : 'Skipped.'
      return n ? `${lead} Next up: ${describe(project.get(), n)}.` : 'Skipped. That was the last one.'
    }
    case 'back': {
      touch()
      const last = p.history[p.history.length - 1]
      if (!last) return 'Nothing to undo yet.'
      dispatch({ type: 'undo' })
      const now = project.get().current
      const lead = personalityOn(p) ? onUndone(now) : 'Undone.'
      return `${lead} Back to ${describe(project.get(), now)}.`
    }
    case 'jump':
      dispatch({ type: 'jump', ref: cmd.ref })
      return `Sure. ${describe(project.get(), cmd.ref)}.`
    case 'move-next': {
      const refs = cmd.refs.filter((r) => !p.status[r] && r !== p.current)
      if (!refs.length) return cmd.label ? `No ${cmd.label.toLowerCase()} left on this side.` : 'That one’s already placed.'
      dispatch({ type: 'move-next', refs })
      return cmd.label ? `Okay, ${cmd.label.toLowerCase()} next: ${refs.length} part${refs.length > 1 ? 's' : ''}.` : `Okay, ${refs.map(sayRef).join(', ')} next.`
    }
    case 'category-next': {
      const cat = p.plan.categories.find((c) => c.id === cmd.categoryId)
      if (!cat) return 'Which group did you mean?'
      if (cat === categoryOf(p.plan, p.current)) return `We’re already on ${cat.name.toLowerCase()}.`
      dispatch({ type: 'move-category-next', categoryId: cat.id })
      return `Okay, ${cat.name.toLowerCase()} next.`
    }
    case 'where': {
      setUi({ highlightRef: cmd.ref, viewSide: p.board.parts[cmd.ref]?.loc?.side === 'bottom' ? 'bottom' : 'top' })
      setTimeout(() => ui.get().highlightRef === cmd.ref && setUi({ highlightRef: null }), 6000)
      return `${describeLocation(p.board, cmd.ref).replace(cmd.ref, sayRef(cmd.ref))} I’ve lit it up on the board.`
    }
    case 'where-value':
      return cmd.groups.map((g) => `${g.value}: ${g.refs.map(sayRef).join(', ')}.`).join(' ')
    case 'value': {
      const ref = cmd.ref ?? p.current
      return ref ? `${describe(p, ref)}, ${p.board.parts[ref].size.code}.` : 'There’s no current part.'
    }
    case 'check': {
      const ref = cmd.ref ?? lastPlaced(p) ?? p.current
      if (!ref) return 'Nothing to check yet.'
      checkPart(ref)
      return `Let me take a look at ${sayRef(ref)}.`
    }
    case 'confirm': {
      const ref = u.check?.ref
      if (!confirmCheck('ok')) return 'Nothing to confirm right now.'
      return (personalityOn(p) && ref && onCheck(ref, 'ok')) || 'Great, marked as good.'
    }
    case 'problem': {
      const ref = u.check?.ref
      if (!confirmCheck('problem')) return 'Nothing to flag right now.'
      return personalityOn(p) && ref ? `Okay, flagged. ${onCheck(ref, 'problem')}` : 'Okay, I’ve flagged it so we can fix it.'
    }
    case 'personality':
      dispatch({ type: 'setting', key: 'personality', value: cmd.on })
      return cmd.on ? 'Yay! I’ll keep you company and cheer you on.' : 'Okay, I’ll keep it short.'
    case 'review':
      runReview()
      return 'Okay, I’ll look over every placed part.'
    case 'close-review':
      setUi({ review: null })
      return 'Closed.'
    case 'torch': {
      const source = project.get()?.settings?.cameraSource
      if (!torchState(source)?.supported) return source === 'phone' ? 'The phone’s browser won’t let me switch its flashlight, sorry. A desk lamp helps too.' : 'This camera has no flashlight I can switch.'
      switchTorch(source, cmd.on)
      return cmd.on ? 'Flashlight on.' : 'Flashlight off.'
    }
    case 'focus': {
      const source = project.get()?.settings?.cameraSource
      const f = focusState(source)
      const own = f && !f.can.point && !f.can.auto
      if (own) return source === 'phone' ? 'The phone focuses by itself, so I can’t move its focus. If it stays blurry, raise the phone a little, or try another lens on the phone.' : 'This camera focuses by itself. If it stays blurry, move it a little further from the board.'
      if (cmd.auto) {
        focusCamera(source, { mode: 'auto' })
        return 'Auto focus on.'
      }
      focusOnBoard()
      const { what } = focusTarget(p)
      if (f && !f.can.point) return 'Focusing.'
      return what === 'board' ? 'Focusing on the board.' : what ? `Focusing on ${sayRef(what)}.` : 'Focusing.'
    }
    case 'align':
      startAlign()
      return 'Let’s line up the board. Drag the corners onto it, or say find the board.'
    case 'find-board':
      if (!u.aligning) {
        startAlign()
        return 'Looking for the board.'
      }
      autoAlign()
      return 'Looking for the board.'
    case 'turn-outline':
      if (!u.aligning) return 'Say line up the board first.'
      setAlignCorners(turnCorners(u.aligning.corners, videoAspect()))
      return 'Turned it.'
    case 'save-align':
      return 'Nothing to save right now.'
    case 'view': {
      setUi({ viewCmd: { type: cmd.view, ref: cmd.ref ?? null, nonce: Date.now() } })
      return { 'zoom-in': 'Zooming in.', 'zoom-out': 'Zooming out.', fit: 'Here’s the whole board.', focus: `Zooming in on ${sayRef(cmd.ref ?? '')}.` }[cmd.view]
    }
    case 'view-side': {
      const now = ui.get().viewSide ?? currentSide(p)
      const side = cmd.side === 'toggle' ? (now === 'top' ? 'bottom' : 'top') : cmd.side
      setUi({ viewSide: side })
      return side === 'bottom' ? 'Here’s the back.' : 'Here’s the front.'
    }
    case 'side-first': {
      if (!p.plan.categories.some((c) => c.side === cmd.side)) return `There’s nothing on the ${sideWord(cmd.side)}.`
      if (p.plan.sides?.[0] === cmd.side) return 'That side’s already first.'
      dispatch({ type: 'swap-sides' })
      return `Okay, the ${sideWord(cmd.side)} first. ${describe(project.get(), project.get().current)}.`
    }
    case 'greet':
      return p.current ? `Hi! We’re on ${describe(p, p.current)}. Say ${NAME}, next when it’s placed.` : `Hi! Everything’s placed. Say ${NAME}, review and I’ll check it all.`
    case 'thanks':
      return 'Anytime!'
    case 'repeat':
      return getLastSpoken() || 'I haven’t said anything yet.'
    case 'help':
      setUi({ phrasebook: true })
      return HELP_TEXT
    default:
      return 'Sorry, I didn’t catch that. Try next, where is C8, or ask me how to do something.'
  }
}

function lastPlaced(p) {
  for (let i = p.history.length - 1; i >= 0; i--) {
    const m = /^(\S+) placed$/.exec(p.history[i].label)
    if (m) return m[1]
  }
  return null
}

/** Buttons go through here so a tap and a spoken command behave the same. */
export function runCommand(cmd) {
  const say = execute(cmd)
  reply(say, { heard: '', heardMeta: null })
  return say
}

// A step said again within a few seconds ("next", "next") is taken once: an echo, a clip
// heard twice, or both microphones hearing it, not two parts placed that fast.
const REPEAT_MS = 4000
const STEPS = ['placed', 'skip', 'back']
let lastStep = { type: null, at: 0 }
export function repeatedStep(type, now = Date.now()) {
  if (!STEPS.includes(type)) return false
  const again = lastStep.type === type && now - lastStep.at < REPEAT_MS
  lastStep = { type, at: again ? lastStep.at : now }
  return again
}

// When the window opened by "Parvis" closes, the phone's listening light goes off too.
let awakeTimer = null
function setAwake(on) {
  clearTimeout(awakeTimer)
  const until = on ? Date.now() + WAKE_WINDOW_MS : 0
  setV({ awakeUntil: until })
  sendToPhone({ type: 'awake', until: on ? WAKE_WINDOW_MS : 0 })
  if (on) awakeTimer = setTimeout(() => voice.get().awakeUntil === until && setV({ awakeUntil: 0 }), WAKE_WINDOW_MS + 50)
}

/** A hands-free command was for Parvis: the recorder that heard it learns how loud its user is. */
function accepted({ level, from }) {
  if (level == null) return
  if (from === 'phone') sendToPhone({ type: 'voice-level', level })
  else recorder?.calibrate(level)
}

/**
 * One recognised utterance from any source. Anything spoken (hands-free or holding the mic,
 * here or on the phone) must start with "Parvis" ("Parvis, next"), so other people talking
 * nearby are never taken as commands; tapped suggestions need no name.
 * opts: { spoken, handsFree, level, from }.
 */
export async function handleUtterance(text, heardMeta = null, opts = {}) {
  if (opts.spoken || opts.handsFree) {
    const p = project.get()
    const known = (t) => Boolean(p?.board) && parseCommand(t, p.board, p.plan, p.current).type !== 'unknown'
    const g = gate(text, { awakeUntil: voice.get().awakeUntil, known })
    if (g.act === 'ignore') {
      // Holding the mic is on purpose: say why nothing happened. Hands-free stays quiet.
      if (!opts.handsFree) return setV({ busy: null, heard: String(text ?? '').trim(), heardMeta, say: `Start with my name, like “${NAME}, next”. Without it I ignore what I hear, so other people’s voices don’t count.`, sayMeta: null, sources: [] })
      return setV({ busy: null, ignored: voice.get().ignored + 1 })
    }
    accepted(opts)
    if (g.act === 'wake') {
      setV({ busy: null, heard: 'Parvis', heardMeta, error: null })
      setAwake(true)
      chime()
      return
    }
    setAwake(false)
    text = g.text
  }
  const p = project.get()
  const utterance = String(text ?? '').trim()
  if (!utterance) return setV({ busy: null, heard: '', heardMeta: null, say: 'Sorry, I didn’t catch that.' })
  setV({ heard: utterance, heardMeta, error: null })
  touch()
  if (!p?.board) return reply('Open a project first.')
  const cmd = parseCommand(utterance, p.board, p.plan, p.current)
  if ((opts.spoken || opts.handsFree) && repeatedStep(cmd.type)) {
    return setV({ busy: null, ignored: voice.get().ignored + 1, say: `Heard “${utterance}” again straight away, so I took it once. Say it again in a moment if you meant it.`, sayMeta: null, sources: [] })
  }
  if (cmd.type !== 'unknown') return reply(execute(cmd))

  // Not a simple command: ask the language model to map it to an action or answer it.
  setV({ busy: 'thinking' })
  const r = await runTask({
    task: Assistant.TASK,
    messages: Assistant.buildMessages(utterance, p),
    simulate: () => Assistant.simulate(utterance, p),
    validate: (v) => Assistant.validate(v, project.get()),
    inputSummary: `"${utterance}" (current ${p.current ?? 'none'})`,
    fallbackAction: 'Said "say that again"; buttons still work.',
  })
  if (!r.ok) return reply(r.kind === 'timeout' ? 'Sorry, that took me too long. Try a short command, like next.' : 'Sorry, could you say that again?')
  const d = r.data
  const map = {
    next: { type: 'placed' },
    skip: { type: 'skip' },
    back: { type: 'back' },
    goto: { type: 'jump', ref: d.ref },
    move_next: { type: 'move-next', refs: d.refs },
    category_next: { type: 'category-next', categoryId: d.categoryId },
    where: { type: 'where', ref: d.ref },
  }
  const twice = map[d.action] && (opts.spoken || opts.handsFree) && repeatedStep(map[d.action].type)
  const said = map[d.action] && !twice ? execute(map[d.action]) : null
  const say = d.say || said || 'Okay.'
  setV({ say, sayMeta: r.meta, sayFrom: { utterance, data: d }, sources: d.sources, busy: null, proactive: false })
  spoke(null)
  speak(say)
}

// ---------------- listening engines ----------------

let recorder = null
let browserRec = null

const vocab = () => {
  const p = project.get()
  return p?.board ? [...Object.keys(p.board.parts), ...p.plan.categories.map((c) => c.name)] : []
}

/** One audio clip. opts: { handsFree, level, from } (hands-free clips are mostly not for Parvis: no spinner, no error). */
export async function handleClip(blob, seconds, opts = {}) {
  const quiet = opts.handsFree && Date.now() > voice.get().awakeUntil
  if (!quiet) setV({ busy: 'transcribing' })
  try {
    const { text, meta } = await transcribe(blob, seconds, vocab(), { handsFree: Boolean(opts.handsFree) })
    if (!text) return setV({ busy: null })
    await handleUtterance(text, meta, { ...opts, spoken: true })
  } catch {
    setV(quiet ? { busy: null } : { busy: null, say: 'I didn’t hear that. Try again, or use the buttons.' })
  }
}

export const usesModelStt = () => Boolean(sttEngine())

async function ensureRecorder(mode) {
  if (!recorder)
    recorder = createRecorder({
      onClip: (blob, seconds, info) => handleClip(blob, seconds, { handsFree: info?.mode === 'handsfree', level: info?.level ?? null, from: 'local' }),
      onLevel: (level) => setV({ level }),
      onError: (error) => setV({ error }),
    })
  await recorder.start(mode)
  recorder.setMode(mode)
}

/** Push-to-talk on this device. */
export async function pttDown() {
  setV({ listening: true, error: null })
  if (usesModelStt()) {
    await ensureRecorder('ptt')
    recorder.begin()
  } else if (canRecognize()) {
    browserRec?.stop()
    browserRec = listen({
      onResult: ({ transcript, isFinal }) => (isFinal ? handleUtterance(transcript, null, { spoken: true, from: 'local' }) : setV({ heard: transcript })),
      onError: (error) => setV({ error }),
      onState: (st) => st === 'idle' && setV({ listening: false }),
    })
  } else {
    setV({ listening: false, error: 'No speech recognition here. Use the buttons.' })
  }
}

export function pttUp() {
  setV({ listening: false })
  if (usesModelStt()) recorder?.end()
  // The browser recognizer ends by itself after a pause.
}

/** Hands-free on this device. */
export async function setHandsFree(on) {
  setV({ handsFree: on, error: null, awakeUntil: 0 })
  if (usesModelStt()) {
    if (on) await ensureRecorder('handsfree')
    else recorder?.setMode('ptt')
  } else if (canRecognize()) {
    browserRec?.stop()
    browserRec = on
      ? listen({
          continuous: true,
          onResult: (r) => {
            if (!r.isFinal || isSpeaking()) return
            const heard = pickHeard(r)
            if (heard) handleUtterance(heard, null, { handsFree: true, from: 'local' })
          },
          onError: (error) => setV({ error }),
        })
      : null
  }
}

export function stopVoice() {
  recorder?.stop()
  recorder = null
  browserRec?.stop()
  browserRec = null
  clearTimeout(awakeTimer)
  setV({ handsFree: false, listening: false, awakeUntil: 0 })
}

export const assistantTimeout = () => taskConfig(Assistant.TASK).timeoutMs
export { nextAfterCurrent }
