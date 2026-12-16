import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, LoaderCircle, RotateCw } from 'lucide-react'
import { buildWalk, captureWalk, checkWalk, type WalkInput, type WalkPlan } from '../spatial/walk.ts'
import { pricing } from './AISettings.tsx'
import { useUnloadWarning } from './useUnloadWarning.ts'
import './walk.css'

const steps = {
  instances: 'Object outlines', views: 'Four angles per subject',
  normals: 'Surface directions', world: 'Surrounding panorama',
}
type Props = { source: HTMLCanvasElement; name: string; close: () => void }

export function PhotoWalk({ source, name, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const input = useRef<WalkInput | null>(null)
  const [plan, setPlan] = useState<WalkPlan>()
  const [viewer, setViewer] = useState('')
  const [progress, setProgress] = useState('Checking local results')
  const [error, setError] = useState('')
  const [paid, setPaid] = useState(false)
  const missing = plan?.missing ?? []
  const count = missing.length
  const estimate = missing.reduce((v, step) => v + (step === 'views' || step === 'world' ? 0.11 : 0.05), 0)
  useUnloadWarning(paid && !!progress)

  async function run(approved?: WalkPlan['missing']) {
    if (active.current) return
    const controller = active.current = new AbortController()
    const { signal } = controller
    setProgress(approved ? 'Preparing the mesh' : 'Checking local results')
    setError('')
    setPaid(!!approved?.length)
    setViewer('')
    try {
      const capture = input.current ?? await captureWalk(source)
      signal.throwIfAborted()
      input.current = capture
      if (approved) {
        const path = await buildWalk(capture, approved, signal, setProgress)
        if (!signal.aborted) {
          setPlan({ missing: [], viewer: path, configured: !!plan?.configured })
          setViewer(path)
        }
      } else {
        const quote = await checkWalk(capture, signal)
        if (!signal.aborted) {
          setPlan(quote)
          setViewer(quote.viewer ?? '')
        }
      }
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t build this walkthrough.')
    } finally {
      if (active.current === controller) {
        active.current = null
        setProgress('')
      }
    }
  }

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    void run()
    return () => {
      active.current?.abort()
      active.current = null
      dialog.close()
    }
  }, [])

  return <dialog ref={ref} className={viewer ? 'walk-view' : 'sheet ai-settings walk-sheet'}
    aria-label="3D walk" onCancel={e => { e.preventDefault(); close() }} onKeyDown={e => e.stopPropagation()}>
    {viewer ? <>
      <div className="walk-bar">
        <button onClick={close} title="Return to your document"><ArrowLeft size={16}/>Back to canvas</button>
        <span>{name}</span>
        {!count && <button title="Rebuild using saved images, with no Gemini calls" onClick={() => void run([])}>
          <RotateCw size={15}/>Rebuild locally
        </button>}
        <a href={viewer.replace('index.html', 'scene.glb')} download={name.replace(/\.[^.]+$/, '') + '.glb'}
          aria-label="Download GLB" title="Download GLB"><Download size={15}/>GLB</a>
      </div>
      <iframe title="360° mesh viewer" src={viewer} allow="fullscreen" />
    </> : <>
      <h2>{error ? 'Walkthrough unavailable' : progress ? '3D walk' : count ? 'Build a 3D walk?' : 'Rebuild from saved images?'}</h2>
      {progress ? <>
        <div className="walk-progress" role="status"><LoaderCircle size={17}/>{progress}</div>
        {paid && <p>Stopping skips the remaining requests. Google may still charge for a request already sent.</p>}
      </> : error ? <p role="alert">{error}</p> : count ? <>
        <p>Gemini receives a flattened copy of this image{missing.includes('views') && ' and subject cutouts'}.
          The mesh is built locally. Hidden details are estimates.</p>
        <dl>{Object.entries(steps).map(([id, label]) => <div key={id}>
          <dt>{label}</dt>
          <dd>{!missing.some(step => step === id) ? 'Saved' : id === 'world' || id === 'views' ? '4K' : '2K'}</dd>
        </div>)}</dl>
        {plan?.configured ? <>
          <strong>Up to {count} paid {count === 1 ? 'request' : 'requests'} · High reasoning</strong>
          <p className="cost-note">About ${estimate.toFixed(2)} USD for image outputs, plus input and reasoning.
            {' '}<a href={pricing} target="_blank" rel="noreferrer">Google pricing</a></p>
          <p className="cost-note">The photo, generated images and mesh stay in a separate local cache after you close the editor.</p>
        </> : <p role="alert">Add GEMINI_API_KEY to .env.local and restart the private server to generate new views.</p>}
      </> : <p>All four predictions are saved on this computer. Building the mesh uses no Gemini requests.</p>}
      <div className="key-actions">
        <button className="fit" onClick={close}>{progress && paid ? 'Stop' : error ? 'Back to canvas' : 'Cancel'}</button>
        {error ? <button className="fit primary" onClick={() => void run()}>Check saved steps</button> :
          !progress && plan && (!count || plan.configured) && <button className="fit primary" onClick={() => void run(missing)}>
            {count ? 'Continue with Gemini' : 'Build locally'}
          </button>}
      </div>
    </>}
  </dialog>
}
