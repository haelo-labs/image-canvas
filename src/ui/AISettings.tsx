import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { connection } from '../ai/connection.ts'
import { localServer } from '../ai/client.ts'
import { Failure } from '../../server/google.ts'
import { count, measuring, stopMetrics } from '../metrics.ts'

export const pricing = 'https://aistudio.google.com/docs/pricing#gemini-nano-banana-3'
export function Privacy() {
  const [enabled, setEnabled] = useState(measuring)
  return <details className="privacy">
    <summary>Privacy and billing</summary>
    <p>Documents and history live in this tab. Export a ZIP before leaving. Local edits and the prepared sample use no AI.</p>
    <p>{localServer() ? 'This private development server handles Google requests using its local key.' :
      'The editor keeps your key in page memory until disconnect or reload. It goes directly to Google over HTTPS. Only use a trusted browser without extensions that can read this page.'}</p>
    <p>AI sends relevant images, masks, references, prompts, recent edits and layer details to Google. Google bills your project. Stopping a request may still incur charges.</p>
    <p>Google describes 55 days of abuse monitoring retention for prompts, context and results in its <a href="https://aistudio.google.com/docs/usage-policies" target="_blank" rel="noreferrer">usage policies</a>. Avoid sensitive material.</p>
    <p>On ChatGPT Sites the host measures traffic and may keep operational logs. The editor sends no keys, images or prompts to Sites.
      {enabled ? ' We count sources, feature use, outcomes and timing ranges without tracking cookies.' : ' Optional product metrics are off for this page.'}</p>
    {enabled && <button className="fit" onClick={() => { stopMetrics(); setEnabled(false) }}>Stop metrics for this page</button>}
  </details>
}

type Props = { ready: boolean; change: (ready: boolean) => void; close: () => void }
export function AISettings({ ready, change, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const checking = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const local = localServer()
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    field.current?.focus()
    return () => {
      if (checking.current) connection.disconnect()
      node.close()
    }
  }, [])

  async function connect() {
    if (!field.current || checking.current) return
    const input = field.current
    checking.current = true
    setPending(true)
    setError('')
    count('connect')
    try {
      const validation = connection.connect(input.value)
      input.value = ''
      await validation
      if (dialog.current) change(true)
    } catch (error) {
      if (dialog.current) setError(error instanceof Failure ? error.message : 'Key validation stopped. Try again.')
    } finally {
      checking.current = false
      setPending(false)
    }
  }
  return <dialog className="sheet ai-settings" ref={dialog} aria-labelledby="ai-title"
    onKeyDown={e => e.stopPropagation()} onCancel={close}>
    <button className="icon dismiss" aria-label="Close AI settings" onClick={close}><X size={18}/></button>
    <h2 id="ai-title">{ready ? 'Google AI connected' : 'Connect Google AI'}</h2>
    {ready ? <>
      <p role="status">{local ? 'Using the private loopback server. Restart with npm run dev to disable it.' :
        'Both models are listed for this key. Billing and quota are checked by Google when you run an edit.'}</p>
      <div className="key-actions">
        {!local && <button className="fit" onClick={() => { connection.disconnect(); change(false) }}>Disconnect</button>}
        <button className="fit primary" onClick={close}>Done</button>
      </div>
    </> : location.protocol === 'file:' || !window.isSecureContext ? (
      <p>Use an HTTPS deployment or localhost to connect. Offline editing still works.</p>
    ) : <>
      <p>Use a <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio key</a> restricted to the Gemini API on a paid project with Gemini 4 Neon and Nano Banana 3. Google bills your project directly.</p>
      <p>For professional use, age 18+ in <a href="https://aistudio.google.com/docs/available-regions" target="_blank" rel="noreferrer">supported regions</a>. By connecting you confirm eligibility under <a href="https://aistudio.google.com/docs/terms" target="_blank" rel="noreferrer">Google’s terms</a>.</p>
      <label>Gemini API key
        <input ref={field} type="password" maxLength={256} disabled={pending} autoComplete="off"
          autoCorrect="off" autoCapitalize="off" spellCheck={false} placeholder="Paste your key"
          onKeyDown={e => { if (e.key === 'Enter' && !e.repeat) void connect() }} />
      </label>
      <p>Kept in this tab’s memory. Validation checks model access directly with Google without generating an image.</p>
      {error && <p role="alert">{error}</p>}
      <div className="key-actions">
        <button className="fit" onClick={close}>{pending ? 'Cancel' : 'Stay offline'}</button>
        <button className="fit primary" disabled={pending} onClick={connect}>{pending ? 'Checking…' : 'Connect'}</button>
      </div>
    </>}
    <p>Estimated image output costs start at $0.034 for 1K. Four 1K layers cost about $0.13, plus input, planning and reasoning. <a href={pricing} target="_blank" rel="noreferrer">Google pricing</a></p>
    <Privacy />
  </dialog>
}

export type Charge = { title: string; detail: string; step?: 'layout' | 'render'; accept: (review?: boolean) => void; decline: () => void }
export function ConfirmAI({ title, detail, step, accept, decline }: Charge) {
  const [review, setReview] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="sheet ai-settings" ref={ref} aria-labelledby="charge-title" onCancel={decline}
    onKeyDown={e => e.stopPropagation()}>
    <h2 id="charge-title">{title}</h2>
    <p>{detail}</p>
    {step && <label className="visual-review">
      <input type="checkbox" checked={review} onChange={event => setReview(event.currentTarget.checked)} />
      <span>{step === 'layout' ? 'Double-check the 3D scene' : 'Check framing and fine details'}
        <small>{step === 'layout' ? 'Compare the model with the photo and refine the fit.' : 'Compare the result with your photo and saved view. Flag differences without regenerating.'} Uses one extra paid Google analysis.</small>
      </span>
    </label>}
    <p>Estimates cover image outputs in USD. Google also bills inputs, planning and reasoning. <a href={pricing} target="_blank" rel="noreferrer">Check pricing</a></p>
    <div className="key-actions">
      <button className="fit" onClick={decline}>Cancel</button>
      <button className="fit primary" onClick={() => accept(review)}>Continue with AI</button>
    </div>
  </dialog>
}
