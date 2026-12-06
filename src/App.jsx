import { useEffect, useState } from 'react'
import { useHashRoute } from './lib/router.js'
import { useStore } from './lib/store.js'
import { project, openProject, loadWorkspace, saveProject } from './state/projects.js'
import { ui, toast as showToast } from './state/ui.js'
import { onPhoneMessage, configurePhone, startHost, sayOnPhone, phoneIsSpeaking, chimeOnPhone } from './lib/pairing/pairing.js'
import { setRemoteVoice } from './lib/voice/speech.js'
import { recordCall } from './state/logs.js'
import { handleClip, handleUtterance } from './lib/voice/controller.js'
import { ensureDemo, regenerateIfStale } from './lib/projects/load.js'
import { refreshCatalog } from './lib/ai/catalog.js'
import { startAccountSync, freshest } from './lib/account/account.js'
import { changeCrop, lensChanged } from './lib/verify/cropping.js'
import { Workspace } from './screens/Workspace.jsx'
import { Setup } from './screens/Setup.jsx'
import { Build } from './screens/Build.jsx'
import { Phone } from './screens/Phone.jsx'
import { LogSheet } from './components/LogSheet.jsx'

export default function App() {
  const [route, navigate] = useHashRoute()
  const p = useStore(project)
  const toast = useStore(ui, (u) => u.toast)
  const [ready, setReady] = useState(false)
  const isPhone = route.path === '/phone'
  const m = /^\/p\/([^/]+)\/(setup|build)$/.exec(route.path)
  const projectId = m?.[1]
  const page = m?.[2] ?? 'workspace'

  useEffect(() => {
    if (isPhone) return
    loadWorkspace()
      .then(ensureDemo)
      .finally(() => {
        setReady(true)
        startAccountSync()
      })
    refreshCatalog()
  }, [isPhone])

  // Each page opens at the top, not at the previous page's scroll position.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [route.path])

  useEffect(() => {
    if (projectId)
      // Signed in: a newer copy in the account (changed on another device) comes down first.
      freshest(projectId)
        .then(() => openProject(projectId))
        .then(async (x) => {
          if (!x) return navigate('/')
          // Saved by an older version: regenerate from the saved files so it gets the fixes.
          const fresh = await regenerateIfStale(x).catch(() => null)
          if (fresh && project.get()?.id === fresh.id) {
            project.set(fresh)
            await saveProject(fresh)
            showToast('Board regenerated with the latest fixes')
          }
        })
    else project.set(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // Laptop side of the phone link: keep pairing alive, route the phone's microphone and speaker.
  const voiceOut = p?.settings.voiceOut ?? 'laptop'
  const usesPhone = p?.settings.cameraSource === 'phone' || p?.settings.micSource === 'phone' || voiceOut === 'phone'
  // The phone crops its own picture (src/lib/crop.js); it gets the board's crop with its settings.
  const phoneCrop = p?.settings.cameraSource === 'phone' ? JSON.stringify(p.settings.cameraCrop ?? null) : 'null'
  useEffect(() => {
    if (isPhone || !usesPhone) return
    startHost()
    configurePhone({ mic: p.settings.micSource, voice: voiceOut, crop: JSON.parse(phoneCrop) })
    return onPhoneMessage((msg) => {
      // Hands-free speech from the phone must name Parvis, like the laptop's own.
      const opts = { spoken: true, handsFree: Boolean(msg.handsFree), level: typeof msg.level === 'number' ? msg.level : null, from: 'phone' }
      if (msg.type === 'audio') handleClip(new Blob([msg.data], { type: 'audio/wav' }), msg.seconds ?? 2, opts)
      if (msg.type === 'transcript') handleUtterance(msg.text, null, opts)
      // The crop was chosen on the phone (it already sends the cropped picture).
      if (msg.type === 'crop-pick') changeCrop(msg.crop, { applied: true })
      if (msg.type === 'lens-changed') lensChanged()
      // The phone's AI voice calls, so the cost sheet stays complete.
      if (msg.type === 'usage' && msg.call?.task === 'tts') {
        const { id: _id, ...call } = msg.call
        recordCall({ ...call, device: 'phone' })
      }
    })
  }, [isPhone, usesPhone, p?.settings.micSource, voiceOut, phoneCrop])

  // Replies from the phone's speaker when chosen (said here while no phone is connected).
  useEffect(() => {
    if (isPhone || voiceOut !== 'phone') return
    setRemoteVoice({ say: sayOnPhone, speaking: () => phoneIsSpeaking(), chime: chimeOnPhone })
    return () => setRemoteVoice(null)
  }, [isPhone, voiceOut])

  if (isPhone) return <Phone code={route.params.code} />
  if (!ready) return null

  return (
    <>
      {page === 'workspace' && <Workspace navigate={navigate} />}
      {page === 'setup' && p?.id === projectId && <Setup navigate={navigate} />}
      {page === 'build' && p?.id === projectId && <Build navigate={navigate} />}
      <LogSheet />
      {toast && <div className="toast glass">{toast}</div>}
    </>
  )
}
