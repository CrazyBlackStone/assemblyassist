import { useEffect, useRef, useState } from 'react'
import { useStore } from '../lib/store.js'
import { pairing, startGuest, stopGuest, sendToLaptop, replaceGuestVideo } from '../lib/pairing/pairing.js'
import { createCropper, cleanCrop, sameCrop } from '../lib/crop.js'
import { CropEditor } from '../components/CropEditor.jsx'
import { createRecorder } from '../lib/voice/recorder.js'
import { listen, canRecognize, speak, isSpeaking, unlockSpeech, chime } from '../lib/voice/speech.js'
import { pickHeard } from '../lib/voice/wake.js'
import { usage } from '../state/logs.js'
import { sttEngine } from '../lib/voice/stt.js'
import { torchSupported, setTorch } from '../lib/torch.js'
import { Icon } from '../components/ui.jsx'

// The page the QR code opens: this phone becomes the camera (and optionally the
// microphone) over the board.

export function Phone({ code: initialCode }) {
  const pair = useStore(pairing)
  const [code, setCode] = useState((initialCode ?? '').toUpperCase())
  const [stream, setStream] = useState(null)
  const [error, setError] = useState(null)
  const [status, setStatus] = useState('')
  const [micOn, setMicOn] = useState(false) // laptop asked for the phone's mic
  const [voiceOn, setVoiceOn] = useState(false) // laptop asked for the phone's speaker
  const [handsFree, setHandsFree] = useState(false)
  const [talking, setTalking] = useState(false)
  const [level, setLevel] = useState(0)
  const [torch, setTorchState] = useState({ supported: false, on: false })
  const [awake, setAwake] = useState(false) // hands-free: "Parvis" was heard, a command is expected
  const [shown, setShown] = useState(null) // what the laptop gets: the camera, or the crop of it
  const [crop, setCropState] = useState(null)
  const [editing, setEditing] = useState(false)
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const cropper = useRef(null)
  const sayTimer = useRef(null)
  const rec = useRef(null)
  const browserRec = useRef(null)
  const wake = useRef(null)
  const awakeTimer = useRef(null)
  const modelStt = Boolean(sttEngine())

  // Say a reply from the laptop, and tell the laptop while talking (every few seconds), so its
  // hands-free listening ignores Parvis's voice. The AI voice can take a moment to start.
  const say = (text, rate) => {
    speak(text, { rate })
    clearInterval(sayTimer.current)
    const t0 = Date.now()
    let started = false
    let beat = 0
    sayTimer.current = setInterval(() => {
      const now = isSpeaking()
      started ||= now
      if ((started && !now) || Date.now() - t0 > (started ? 120000 : 10000)) {
        clearInterval(sayTimer.current)
        sendToLaptop({ type: 'speaking', on: false })
      } else if (Date.now() - beat > 4000) {
        beat = Date.now()
        sendToLaptop({ type: 'speaking', on: true })
      }
    }, 200)
  }

  // The flashlight, from this screen or from the laptop (a button there, or "flashlight on").
  const switchTorch = async (on) => {
    const track = streamRef.current?.getVideoTracks()[0]
    const ok = await setTorch(track, on)
    setTorchState({ supported: torchSupported(track) || ok, on: ok && Boolean(on) })
  }

  // The crop: chosen on the laptop (sent with its settings) or here.
  const applyCrop = (next) => {
    const c = cleanCrop(next)
    if (cropper.current && !sameCrop(cropper.current.crop(), c)) cropper.current.setCrop(c)
    setCropState(c)
  }

  const start = async () => {
    setError(null)
    unlockSpeech() // inside the tap, so the phone may talk later
    try {
      // Same track for preview, stream and stills, so stills match what the laptop sees.
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false })
      streamRef.current = s
      // The picture sent to the laptop and used for stills: the camera's, cropped when asked.
      cropper.current = createCropper(s, {
        onStream: (out) => {
          setShown(out)
          replaceGuestVideo(out.getVideoTracks()[0]).catch(() => {})
        },
      })
      setShown(s)
      setStream(s)
      setTorchState({ supported: torchSupported(s.getVideoTracks()[0]), on: false })
      try {
        wake.current = await navigator.wakeLock?.request('screen')
      } catch {
        /* optional */
      }
      startGuest({
        code,
        stream: () => cropper.current?.stream ?? s,
        takeStill: async () => {
          // At the camera's full resolution, cut to the crop.
          const canvas = cropper.current.still()
          return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode photo'))), 'image/jpeg', 0.92))
        },
        onMessage: (msg) => {
          if (msg.type === 'status') setStatus(msg.text)
          if (msg.type === 'config') {
            setMicOn(msg.mic === 'phone')
            setVoiceOn(msg.voice === 'phone')
            if ('crop' in msg) applyCrop(msg.crop)
          }
          if (msg.type === 'crop') applyCrop(msg.crop)
          if (msg.type === 'say') say(msg.text, msg.rate ?? 1)
          if (msg.type === 'torch') switchTorch(msg.on)
          if (msg.type === 'chime') chime()
          if (msg.type === 'voice-level') rec.current?.calibrate(msg.level)
          if (msg.type === 'awake') {
            clearTimeout(awakeTimer.current)
            setAwake(msg.until > 0)
            if (msg.until > 0) awakeTimer.current = setTimeout(() => setAwake(false), msg.until)
          }
        },
      })
    } catch (e) {
      setError(e.name === 'NotAllowedError' ? 'Allow the camera in the browser settings, then try again.' : e.message)
    }
  }

  useEffect(() => {
    if (videoRef.current && shown && videoRef.current.srcObject !== shown) {
      videoRef.current.srcObject = shown
      videoRef.current.play().catch(() => {})
    }
  }, [shown, editing])

  useEffect(() => {
    if (!stream) return
    // Some phones list the flashlight only once the camera is running.
    const id = setTimeout(() => {
      const supported = torchSupported(stream.getVideoTracks()[0])
      if (supported) setTorchState((t) => (t.supported ? t : { ...t, supported }))
    }, 1000)
    return () => clearTimeout(id)
  }, [stream])

  // Tell the laptop, so its camera panel shows the same switch.
  useEffect(() => {
    if (pair.status === 'paired') sendToLaptop({ type: 'torch-state', ...torch })
  }, [pair.status, torch])

  // The AI voice's calls, sent to the laptop for its cost sheet.
  useEffect(() => {
    let seen = usage.get().calls.length
    return usage.subscribe(() => {
      const calls = usage.get().calls
      for (const call of calls.slice(seen)) if (call.task === 'tts') sendToLaptop({ type: 'usage', call })
      seen = calls.length
    })
  }, [])

  useEffect(
    () => () => {
      clearInterval(sayTimer.current)
      stopGuest()
      cropper.current?.stop()
      rec.current?.stop()
      browserRec.current?.stop()
      wake.current?.release?.()
    },
    [],
  )

  // Microphone: with a speech-to-text model, send audio clips to the laptop; otherwise
  // recognise on the phone and send the text.
  const ensureRecorder = async (mode) => {
    if (!rec.current) {
      rec.current = createRecorder({
        onClip: async (blob, seconds, info) => sendToLaptop({ type: 'audio', data: await blob.arrayBuffer(), seconds, handsFree: info?.mode === 'handsfree', level: info?.level ?? null }),
        onLevel: (l) => setLevel(l),
        onError: setError,
      })
    }
    await rec.current.start(mode)
    rec.current.setMode(mode)
  }
  const down = async () => {
    setTalking(true)
    if (modelStt) {
      await ensureRecorder('ptt')
      rec.current.begin()
    } else if (canRecognize()) {
      browserRec.current = listen({ onResult: ({ transcript, isFinal }) => isFinal && sendToLaptop({ type: 'transcript', text: transcript, handsFree: false }) })
    }
  }
  const up = () => {
    setTalking(false)
    if (modelStt) rec.current?.end()
  }
  useEffect(() => {
    if (!stream || !micOn) return
    if (modelStt) {
      if (handsFree) ensureRecorder('handsfree')
      else rec.current?.setMode('ptt')
    } else if (canRecognize()) {
      browserRec.current?.stop()
      browserRec.current = handsFree
        ? listen({
            continuous: true,
            onResult: (r) => {
              if (!r.isFinal || isSpeaking()) return
              const heard = pickHeard(r)
              if (heard) sendToLaptop({ type: 'transcript', text: heard, handsFree: true })
            },
          })
        : null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handsFree, micOn, stream])

  if (!stream) {
    return (
      <main className="phone">
        <div style={{ marginTop: 32 }}>
          <div className="t-footnote muted" style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
            PARVIS
          </div>
          <h1 className="t-large">Phone Camera</h1>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          Enter the code shown on the laptop, then prop the phone 15–25 cm above the board, camera down.
        </p>
        <input className="code-input" value={code} maxLength={6} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} aria-label="Pairing code" />
        <button className="btn primary xl" disabled={code.length !== 6} onClick={start}>
          Connect
        </button>
        <p className="section-foot" style={{ textAlign: 'center' }}>
          Don’t point the camera at confidential designs. Nothing is recorded.
        </p>
        {error && <p className="err-text">{error}</p>}
      </main>
    )
  }

  const ok = pair.status === 'paired'
  return (
    <main className="phone">
      <div className={`status ${ok ? 'ok' : ''}`}>{ok ? 'Connected' : `Connecting to ${code}…`}</div>
      {pair.error && <p className="err-text">{pair.error}</p>}
      {editing ? (
        <CropEditor
          stream={stream}
          crop={crop}
          note="Drag the frame around the board. Only this part is sent to the laptop and checked."
          onCancel={() => setEditing(false)}
          onSave={(c) => {
            setEditing(false)
            applyCrop(c)
            sendToLaptop({ type: 'crop-pick', crop: c })
          }}
        />
      ) : (
        <>
          <video ref={videoRef} muted playsInline autoPlay />
          <button className={`btn ${crop ? 'on' : ''}`} onClick={() => setEditing(true)} aria-label="Crop the camera picture">
            <Icon name="crop" />
            {crop ? 'Cropped: Change' : 'Crop the Picture'}
          </button>
        </>
      )}
      {torch.supported ? (
        <button className={`btn ${torch.on ? 'on' : ''}`} onClick={() => switchTorch(!torch.on)} aria-pressed={torch.on}>
          <Icon name="flashlight" />
          {torch.on ? 'Flashlight On' : 'Flashlight'}
        </button>
      ) : (
        <p className="section-foot" style={{ textAlign: 'center', margin: 0 }}>
          This browser can’t switch the phone’s flashlight. If the picture is dark, add a desk lamp.
        </p>
      )}
      {voiceOn && (
        <div className="phone-voice">
          <Icon name="speaker" />
          <span>Parvis talks from this phone. Turn the volume up{/iPhone|iPad/.test(navigator.userAgent) ? ' and silent mode off' : ''}.</span>
          <button
            className="btn sm"
            onClick={() => {
              unlockSpeech()
              say('Hi! You’ll hear me from this phone.', 1)
            }}
          >
            Test
          </button>
        </div>
      )}
      {status && <div className="t-title1" style={{ textAlign: 'center' }}>{status}</div>}
      {micOn && (
        <>
          <button className={`mic ${talking || (handsFree && awake) ? 'live' : ''} ${handsFree ? 'armed' : ''}`} onPointerDown={down} onPointerUp={up} onPointerCancel={up} aria-label="Hold to talk">
            <Icon name="mic" />
            <span className="lvl" style={{ opacity: handsFree ? Math.min(1, level * 2) : 0 }} />
          </button>
          <button className={`btn ${handsFree ? 'on' : ''}`} onClick={() => setHandsFree(!handsFree)}>
            {handsFree ? (awake ? 'Listening…' : 'Say “Parvis”') : 'Hands-Free'}
          </button>
          {handsFree && <p className="faint t-footnote" style={{ textAlign: 'center', margin: 0 }}>Start with “Parvis”: “Parvis, next”. Other talk is ignored.</p>}
        </>
      )}
      {error && <p className="err-text">{error}</p>}
    </main>
  )
}
