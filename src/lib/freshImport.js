// After a deploy, GitHub Pages serves new code files and deletes the old ones. A page that was
// open (or cached) from before then asks for old chunks, and the browser reports "Failed to
// fetch dynamically imported module". Two defences: load the on-demand pieces right after start
// (so a later deploy can't pull them out from under an open page), and reload once when a page
// turns out to be stale.

const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i
const KEY = 'aa:reloadedForUpdate'

export const isStaleBuild = (e) => STALE.test(String(e?.message ?? e ?? ''))

export const STALE_MESSAGE = 'The app was updated while this page was open. Reload the page (your projects are kept) and add the files again.'

/** Reload to pick up the new version, at most once a minute. Returns false if it just did. */
export function reloadForUpdate() {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0)
    if (Date.now() - last < 60000) return false
    sessionStorage.setItem(KEY, String(Date.now()))
  } catch {
    /* no storage: reload anyway */
  }
  window.location.reload()
  return true
}

/** Load the lazily-imported parts now, so they are in memory before the next deploy. */
export function warmUp(loaders) {
  const run = () =>
    Promise.all(loaders.map((load) => load())).catch((e) => {
      if (isStaleBuild(e)) reloadForUpdate()
    })
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 3000 })
  else setTimeout(run, 1500)
}
