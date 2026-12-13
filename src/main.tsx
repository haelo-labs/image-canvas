import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import '@fontsource-variable/inter'
import './ui/style.css'

import { startMetrics } from './metrics.ts'

const supported = typeof createImageBitmap === 'function' && typeof HTMLDialogElement !== 'undefined' &&
  typeof ResizeObserver !== 'undefined' && typeof crypto?.randomUUID === 'function' &&
  typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' &&
  !!document.createElement('canvas').getContext('2d')
const small = matchMedia('(pointer:coarse) and (max-width: 319px)').matches
startMetrics()
createRoot(document.getElementById('root')!).render(
  supported && !small ? <App /> :
    <main className="compatibility">
      <h1>Image Canvas</h1>
      <p>{small ? 'This screen is too narrow for the editor. Rotate your device and reload, or use a desktop browser.' :
        'Use a current browser with Canvas and secure browsing enabled. Spatial editing also requires WebGL 2.'}</p>
      <p><a href="https://github.com/haelo-labs/image-canvas" rel="noreferrer">View on GitHub</a></p>
    </main>,
)
