import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'
import './lib/theme.js'
import { reloadForUpdate, warmUp } from './lib/freshImport.js'

// A stale page (older than the latest deploy) reloads once to get the current code.
window.addEventListener('vite:preloadError', (e) => {
  if (reloadForUpdate()) e.preventDefault()
})
warmUp([() => import('@tracespace/core'), () => import('jszip'), () => import('./components/BoardView3D.jsx')])

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
