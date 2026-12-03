import { project } from '../../state/projects.js'
import { ui } from '../../state/ui.js'
import { voice } from './controller.js'
import { speak, isSpeaking } from './speech.js'
import { tracking } from '../verify/align.js'
import { decideRemark, noteCurrent, resetMood, spoke, mood, personalityOn } from './personality.js'

// Parvis speaking up on its own while you build: a tip when a part is taking a while, a nudge
// after a long pause, a break reminder, a note when the board moved. Only with the personality
// on, never over someone talking (you, or Parvis), and never while a check or the outline
// editor is on screen.

let timer = null
let unsubscribe = null

function quiet() {
  const v = voice.get()
  const u = ui.get()
  return v.busy || v.listening || isSpeaking() || u.check || u.review || u.aligning || u.phrasebook
}

/** Say something unprompted: shown in the voice bar and spoken. */
export function remark(text) {
  voice.set((s) => ({ ...s, say: text, sayMeta: null, sayFrom: null, sources: [], heard: '', heardMeta: null, proactive: true }))
  speak(text)
}

function tick() {
  const p = project.get()
  if (!p?.board || !personalityOn(p) || quiet()) return
  const t = tracking.get()
  const r = decideRemark(p, Date.now(), { trackingLost: t.status === 'lost' ? t.at : null })
  if (!r) return
  spoke(r.id)
  remark(r.text)
}

/** Start keeping the build company (the Build screen calls this, and stopCompanion on leaving). */
export function startCompanion() {
  stopCompanion()
  const p = project.get()
  if (mood.projectId !== p?.id) resetMood(p)
  // Watch which part is current, so time on a part can be judged.
  unsubscribe = project.subscribe(() => {
    const q = project.get()
    if (q) noteCurrent(q.current)
  })
  noteCurrent(p?.current)
  timer = setInterval(tick, 4000)
}

export function stopCompanion() {
  clearInterval(timer)
  timer = null
  unsubscribe?.()
  unsubscribe = null
}
