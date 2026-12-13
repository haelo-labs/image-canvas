import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { connection } from '../ai/connection.ts'
import { localServer } from '../ai/client.ts'
import { Failure } from '../../server/google.ts'
import { count, measuring, stopMetrics } from '../metrics.ts'

export const pricing = 'https://aistudio.google.com/docs/pricing#gemini-nano-banana-3'
export const independence = 'Image Canvas is not affiliated with Google.'

export function Privacy() {
  const [enabled, setEnabled] = useState(measuring)
  return <details className="privacy">
    <summary>Privacy and billing</summary>
    <p>This browser saves an encrypted copy of your project for refresh recovery in this tab. Start fresh clears it. Export a ZIP before closing the tab.</p>
    <p>{localServer() ? 'This private development server handles Google requests using its local key.' :
      'The editor keeps your key in page memory until disconnect or reload. It goes directly to Google over HTTPS. Only use a trusted browser without extensions that can read this page.'}</p>
    <p>AI sends relevant images, masks, references, prompts, recent edits and layer details to Google. Google bills your project. Stopping a request may still incur charges.</p>
    <p>Estimated output costs are $0.034 for a 1K image or $0.13 for four 1K layers, plus input, planning and reasoning. <a href={pricing} target="_blank" rel="noreferrer">Google pricing</a></p>
    <p>Google describes 55 days of abuse monitoring retention for prompts, context and results in its <a href="https://aistudio.google.com/docs/usage-policies" target="_blank" rel="noreferrer">usage policies</a>. Avoid sensitive material.</p>
    <p>On ChatGPT Sites the host measures traffic and may keep operational logs. The editor sends no keys, images or prompts to Sites.
      {enabled ? ' We count sources, feature use, outcomes and timing ranges without tracking cookies.' : ' Optional product metrics are off for this page.'}</p>
    {enabled && <button className="fit" onClick={() => { stopMetrics(); setEnabled(false) }}>Stop metrics for this page</button>}
  </details>
}

type Props = { ready: boolean; action?: string; change: (ready: boolean) => void; close: () => void; done: () => void }
export function AISettings({ ready, action, change, close, done }: Props) {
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
    <button className="icon dismiss" aria-label="Close Gemini settings" onClick={close}><X size={18}/></button>
    <h2 id="ai-title">{ready ? 'Gemini connected' : action ? 'Connect Gemini to ' + action : 'Connect Gemini'}</h2>
    {ready ? <>
      <p role="status">{local ? 'Using the private loopback server. Restart with npm run dev to disable it.' :
        action ? `Choose Done to review the estimated cost to ${action}. Refreshing clears your key.` :
        'Google checks billing and quota when you use Gemini. Refreshing clears your API key.'}</p>
      <div className="key-actions">
        {!local && <button className="fit" onClick={() => { connection.disconnect(); change(false) }}>Disconnect</button>}
        <button className="fit primary" onClick={done}>Done</button>
      </div>
    </> : location.protocol === 'file:' || !window.isSecureContext ? (
      <p>Use HTTPS or localhost to connect. Offline editing still works.</p>
    ) : <>
      <p>{action && 'You’ll review the cost first. '}Your key, prompts and images go directly to Google, which bills your project. Disconnect or refresh to clear your key.</p>
      <div className="key-label">
        <label htmlFor="gemini-key">Gemini API key</label>
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Get a key</a>
      </div>
      <input id="gemini-key" ref={field} type="password" maxLength={256} disabled={pending} autoComplete="off"
        autoCorrect="off" autoCapitalize="off" spellCheck={false} placeholder="Paste your key"
        onKeyDown={e => { if (e.key === 'Enter' && !e.repeat) void connect() }} />
      {error && <p role="alert">{error}</p>}
      <p className="eligibility">By connecting, you confirm you’re 18+, in a <a href="https://aistudio.google.com/docs/available-regions" target="_blank" rel="noreferrer">supported region</a> and eligible for professional use under <a href="https://aistudio.google.com/docs/terms" target="_blank" rel="noreferrer">Google’s terms</a>.</p>
      <div className="key-actions">
        <button className="fit" onClick={close}>{pending ? 'Cancel' : 'Stay offline'}</button>
        <button className="fit primary" disabled={pending} onClick={connect}>{pending ? 'Checking…' : 'Connect'}</button>
      </div>
    </>}
    {!local && <details>
      <summary>API key setup</summary>
      <p>In <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">AI Studio</a>, choose a paid project with Gemini 4 Neon and Nano Banana 3. Restrict the key to the Gemini API.</p>
      <p>Connecting checks access to both models without generating an image.</p>
    </details>}
    <Privacy />
    <footer>{independence}</footer>
  </dialog>
}

// The same verb phrase names the pending action in both dialogs.
export type Charge = { action: string; detail: string; step?: 'layout' | 'render'; accept: (review?: boolean) => void; decline: () => void }
export function ConfirmAI({ action, detail, step, accept, decline }: Charge) {
  const [review, setReview] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="sheet ai-settings" ref={ref} aria-labelledby="charge-title" onCancel={decline}
    onKeyDown={e => e.stopPropagation()}>
    <h2 id="charge-title">{action[0].toUpperCase() + action.slice(1)}?</h2>
    <p>{detail}</p>
    {step && <label className="visual-review">
      <input type="checkbox" checked={review} onChange={event => setReview(event.currentTarget.checked)} />
      <span>{step === 'layout' ? 'Double-check the 3D scene' : 'Check framing and fine details'}
        <small>{step === 'layout' ? 'Compare the model with the photo and refine the fit.' : 'Compare the result with your photo and saved view. Flag differences without regenerating.'} Uses one extra paid Gemini analysis.</small>
      </span>
    </label>}
    <p className="cost-note">Image estimates are in USD. Google also bills for inputs, planning and reasoning. <a href={pricing} target="_blank" rel="noreferrer">Pricing</a></p>
    <div className="key-actions">
      <button className="fit" onClick={decline}>Cancel</button>
      <button className="fit primary" onClick={() => accept(review)}>Continue with Gemini</button>
    </div>
  </dialog>
}
