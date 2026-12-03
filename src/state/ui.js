import { createStore } from '../lib/store.js'

// Ephemeral UI state shared between panels (never persisted).
export const ui = createStore({
  key: null,
  storage: null,
  initial: {
    railOpen: false,
    highlightRef: null, // "where is C8?"
    phrasebook: false, // the "What can I say?" sheet
    aligning: null, // outline editor: { side, corners: [TL, TR, BR, BL] normalized, then, auto, sideHint }
    cropping: null, // crop editor: { crop, fit } (the camera sends the whole picture meanwhile)
    check: null, // { ref, status: 'capturing'|'checking'|'done'|'error', result, error }
    review: null, // { status, items: [{ ref, status, result }], activeRef }
    logOpen: false,
    viewCmd: null, // { type: 'zoom-in'|'zoom-out'|'fit'|'focus', ref, nonce }
    viewSide: null, // null = follow the current part's side
    viewHeading: null, // direction of the 3D view's screen-right on the board, degrees (panel 1 turns with it)
    toast: null,
  },
})

export const setUi = (patch) => ui.set((s) => ({ ...s, ...patch }))

let toastTimer = null
export function toast(text, ms = 3000) {
  setUi({ toast: text })
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => setUi({ toast: null }), ms)
}
