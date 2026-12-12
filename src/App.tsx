import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { Layers, LoaderCircle, Scan, X } from 'lucide-react'
import { dispose, importFile } from './document/import.ts'
import type { ImageDocument } from './document/model.ts'
import { createRenderer, prepare } from './canvas/renderer.ts'
import { bindCanvas, type Picker, type ViewInfo } from './canvas/interactions.ts'
import { DropSymbol } from './ui/DropSymbol.tsx'
import { Prompt } from './ui/Prompt.tsx'
import { Help } from './ui/Help.tsx'
import { LayerPicker } from './ui/LayerPicker.tsx'
import { LayerOrder } from './ui/LayerOrder.tsx'

import logo from './assets/mark.svg'
import thumb from './assets/last-light.webp'
import sampleZip from './assets/last-light.zip?url'

const accept = '.png,.jpg,.jpeg,.webp,.zip'
type Session = { document: ImageDocument; assets: ReturnType<typeof prepare> }

function Hint({ info, editor }: { info: ViewInfo; editor: ReturnType<typeof bindCanvas> | null }) {
  if (info.dimensions) return <><strong>{info.selection}</strong><b>·</b><span>{info.dimensions}</span></>
  if (info.count === 1) return <span>Single layer <b>·</b> {info.selection ? 'Drag handles to resize' : 'Drag to pan'} <b>·</b> Pinch to zoom</span>
  return <>
    {info.selection && <>
      <strong>{info.selection}</strong>
      {info.moving ? <b>{info.slot + 1} / {info.count}</b> :
        <LayerOrder slot={info.slot} count={info.count} arrange={slot => editor?.arrange(slot)}/>}
      <b>·</b>
    </>}
    {info.moving ? 'Release to place' :
      <button className="spread" aria-label={info.expanded ? 'Collapse layers' : 'Expand layers'}
        title="Click to toggle or drag left or right to adjust separation"
        onPointerDown={e => editor?.beginSpread(e.nativeEvent)}
        onClick={e => { if (e.detail === 0) editor?.toggle() }}>
        <Layers size={15}/>{info.expanded ? 'Collapse layers' : `Expand ${info.count} layers`}
      </button>}
    {!info.moving && <span className="tip">{info.hasGrip ? 'Drag the grip to reorder'
      : info.expanded ? 'Alt + scroll to explore'
      : info.selection ? 'Drag to move · Space + drag to pan' : 'Shift + drag horizontally'}</span>}
  </>
}

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const controller = useRef<ReturnType<typeof bindCanvas> | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [info, setInfo] = useState<ViewInfo | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const depth = useRef(0)
  const open = () => { if (!busy) inputRef.current?.click() }

  useLayoutEffect(() => {
    if (!session) return
    const host = hostRef.current!
    const renderer = createRenderer(host, session.document, session.assets)
    const editor = bindCanvas(host, renderer, session.document, next => {
      session.document = next
    }, setInfo, setPicker)
    controller.current = editor
    return () => {
      editor.destroy()
      controller.current = null
      dispose(session.document)
    }
  }, [session])

  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(''), 5500)
    return () => clearTimeout(timer)
  }, [error])

  async function load(file?: File) {
    if (busy) return
    setBusy(true)
    setError('')
    let doc: ImageDocument | undefined
    try {
      if (!file) {
        const response = await fetch(sampleZip)
        if (!response.ok) throw new Error('The sample couldn’t be opened.')
        file = new File([await response.blob()], 'last-light.zip', { type: 'application/zip' })
      }
      doc = await importFile(file)
      const assets = prepare(doc)
      setInfo(null)
      setPicker(null)
      setSession({ document: doc, assets })
    } catch (e) {
      if (doc) dispose(doc)
      setError(e instanceof Error && !(e instanceof DOMException) && !('code' in e)
        ? e.message : 'Couldn’t open this file. Check the image or ZIP and try again.')
    } finally { setBusy(false) }
  }

  function enter(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    depth.current++
    setDragging(true)
  }
  function drop(e: DragEvent) {
    e.preventDefault()
    depth.current = 0
    setDragging(false)
    if (e.dataTransfer.files.length !== 1) {
      setError('Drop one image or a single layered ZIP.')
      return
    }
    void load(e.dataTransfer.files[0])
  }

  return (
    <main className={`app${dragging ? ' dragging' : ''}${session ? ' editing' : ''}${info?.overlay ? ' zoomed' : ''}`}
      onDragEnter={enter} onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }}
      onDragLeave={() => { if ((depth.current = Math.max(0, depth.current - 1)) === 0) setDragging(false) }}
      onDrop={drop}>
      <input hidden ref={inputRef} type="file" accept={accept} onChange={e => {
        const file = e.target.files?.[0]
        if (file) void load(file)
        e.target.value = ''
      }} />
      <header>
        <div className="brand">
          <img width="26" height="26" alt="" src={logo}/>
          {session ? <span className="file-name">{session.document.name}</span> : <span>Image Canvas</span>}
        </div>
        <div className="actions">
          {session ? <>
            <button type="button" className="fit" title="Fit view (0)" aria-label="Fit view" onClick={() => controller.current?.fit()}>
              <Scan size={16}/>{info?.zoom ?? 100}%
            </button>
            <Help />
            <button className="icon" title="Close image" aria-label="Close image" onClick={() => { setSession(null); setInfo(null) }}>
              <X size={20}/>
            </button>
          </> : <>
            <button className="sample" onClick={() => load()} disabled={busy}>
              <img src={thumb} alt="" />Try sample
            </button>
            <Help />
          </>}
        </div>
      </header>

      {session ? <div ref={hostRef} className="workspace" tabIndex={0} role="application" aria-label="Spatial image canvas" /> :
        <button type="button" className="empty" onClick={open} aria-label="Browse for an image or layered ZIP">
          <span className="atmosphere" aria-hidden="true" />
          <span className="invitation">
            <DropSymbol />
            <span className="headline">{dragging ? 'Release to open' : 'Drop your image or generate'}</span>
            <span className="formats">PNG, JPG, WebP or layered ZIP</span>
          </span>
        </button>}
      {dragging && session && <div className="drop-overlay">Release to open</div>}
      {busy && <div className="loading" role="status"><LoaderCircle size={20}/> Opening image…</div>}
      <div className="dock">
        {error ? <div className="error" role="alert">{error}<button className="icon" aria-label="Dismiss error" onClick={() => setError('')}><X size={15}/></button></div>
        : info && <div className="hint" aria-live="polite"><Hint info={info} editor={controller.current}/></div>}
        <Prompt open={open}/>
      </div>
      {picker && <LayerPicker picker={picker} choose={id => controller.current?.select(id)} />}
    </main>
  )
}
