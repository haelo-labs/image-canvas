import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Box,
  Camera,
  Check,
  ChevronDown,
  Hand,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Orbit,
  Redo2,
  Scan,
  Undo2,
  X,
} from 'lucide-react'
import { discard, type Change } from '../ai/edit.ts'
import type { ImageDocument } from '../document/model.ts'
import { changes, constrain, type Position, type Reconstruction } from '../spatial/model.ts'
import { analyze, renderSpatial } from '../spatial/render.ts'
import type { mountScene, createStudio } from '../spatial/viewport.ts'
import './spatial.css'

type Props = {
  doc: ImageDocument
  source: HTMLCanvasElement
  close: () => void
  apply: (result: Change) => void
}
type History = { past: Position[][]; positions: Position[]; future: Position[][] }
const message = (e: unknown) => (e instanceof Error ? e.message : 'Couldn’t open the 3D scene.')

export function SpatialEditor({ doc, source, close, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const view = useRef<ReturnType<typeof mountScene> | null>(null)
  const pending = useRef<AbortController | null>(null)
  const [model, setModel] = useState<Reconstruction>()
  const [attempt, setAttempt] = useState(0)
  const [selected, select] = useState(-1)
  const [pan, setPan] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [history, setHistory] = useState<History>({ past: [], positions: [], future: [] })
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const { past, positions, future } = history
  const subject = model?.objects[selected]
  const moved = model ? changes(model, positions).length : 0

  function place(index: number, position: Position) {
    setHistory(({ past, positions, future }) => {
      const p = positions[index]
      if (Math.hypot(position.x - p.x, position.y - p.y, position.z - p.z) < 0.001)
        return { past, positions, future }
      return {
        past: [...past.slice(-99), positions],
        positions: positions.map((p, i) => (i === index ? position : p)),
        future: [],
      }
    })
  }
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const job = new AbortController()
    canvas.current?.addEventListener(
      'webglcontextlost',
      (e) => {
        e.preventDefault()
        setError('3D graphics interrupted. Reopen Spatial edit to restore the scene.')
      },
      { signal: job.signal },
    )
    let renderer: ReturnType<typeof createStudio> | undefined
    async function open() {
      const { createStudio, mountScene } = await import('../spatial/viewport.ts')
      job.signal.throwIfAborted()
      // Verify a usable 3D context before paying for scene analysis.
      renderer = createStudio(canvas.current!)
      const data = await analyze(doc, source, job.signal)
      job.signal.throwIfAborted()
      view.current = mountScene(renderer, data, preview.current!, select, place)
      setHistory({ past: [], positions: data.objects.map((s) => s.origin), future: [] })
      setModel(data)
      canvas.current?.focus({ preventScroll: true })
    }
    void open().catch((e) => {
      if (!job.signal.aborted) setError(message(e))
    })
    return () => {
      job.abort()
      pending.current?.abort()
      view.current?.destroy()
      view.current = null
      renderer?.dispose()
    }
  }, [doc, source, attempt])
  useLayoutEffect(() => view.current?.setPositions(positions), [positions])
  useLayoutEffect(() => view.current?.highlight(selected), [selected])
  useLayoutEffect(() => view.current?.setPan(pan), [pan])
  useLayoutEffect(() => view.current?.freeze(rendering || inspect), [rendering, inspect])

  function undo(redo = false) {
    if (rendering || inspect) return
    if (redo && future.length)
      setHistory({ past: [...past, positions], positions: future.at(-1)!, future: future.slice(0, -1) })
    else if (!redo && past.length)
      setHistory({ past: past.slice(0, -1), positions: past.at(-1)!, future: [...future, positions] })
  }
  function key(e: KeyboardEvent) {
    if (rendering || inspect || e.target instanceof HTMLSelectElement) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      return undo(e.shiftKey)
    }
    if (!subject || !model || !e.key.startsWith('Arrow')) return
    e.preventDefault()
    const p = positions[selected]
    const step = (-p.z / model.focal) * (e.shiftKey ? 0.05 : 0.01)
    const x = p.x + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0)
    const z = p.z + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0)
    place(selected, constrain(model, subject, { x, y: p.y, z }))
  }
  function stop() {
    pending.current?.abort()
    pending.current = null
    setRendering(false)
  }
  async function render() {
    if (!model || !view.current || !moved || pending.current) return
    const job = new AbortController()
    pending.current = job
    setError('')
    setInspect(false)
    setRendering(true)
    try {
      const guide = view.current.guide()
      const result = await renderSpatial(doc, source, model, positions, guide, job.signal)
      if (job.signal.aborted) discard(result.doc, doc)
      else apply(result)
    } catch (e) {
      if (!job.signal.aborted) setError(message(e))
    } finally {
      if (pending.current === job) {
        pending.current = null
        setRendering(false)
      }
    }
  }
  return (
    <dialog
      ref={dialog}
      className="studio"
      aria-label="Spatial edit"
      onKeyDown={key}
      onCancel={(e) => {
        e.preventDefault()
        if (inspect) setInspect(false)
        else if (rendering) stop()
        else close()
      }}
    >
      <canvas
        className="studio-view"
        ref={canvas}
        tabIndex={0}
        role="application"
        aria-label="3D scene"
        style={{ visibility: model ? 'visible' : 'hidden' }}
      />
      <div className="studio-top">
        <button
          className="studio-back"
          onClick={close}
          title="Return without applying"
          aria-label="Back to image editor"
        >
          <ArrowLeft size={17} /> <span>Image editor</span>
        </button>
        <div className="studio-title">
          <Box size={18} /> Spatial edit <span>Estimated 3D</span>
        </div>
        {rendering ? (
          <button className="studio-done" onClick={stop}>
            Stop
          </button>
        ) : (
          <button
            className="studio-done"
            disabled={!moved || inspect}
            onClick={render}
            title={
              moved ? 'Send one image edit to Google. May incur a charge.' : 'Move an object to render the photo'
            }
          >
            <Check size={16} /> Done &amp; render
          </button>
        )}
      </div>
      {!model && (
        <div className="studio-state" role={error ? 'alert' : 'status'}>
          {error ? (
            <>
              {error}
              <button
                onClick={() => {
                  setError('')
                  setAttempt((a) => a + 1)
                }}
              >
                Retry · may cost
              </button>
            </>
          ) : (
            <>
              <LoaderCircle className="studio-spinner" size={25} />
              Building your 3D scene
              <small>Google is estimating shapes and depth from this picture.</small>
              <button onClick={close}>Cancel</button>
            </>
          )}
        </div>
      )}
      <div className="studio-inset" hidden={!model}>
        <button
          onClick={() => {
            if (!inspect) view.current?.enlarge()
            setInspect(!inspect)
          }}
          disabled={rendering}
          aria-expanded={inspect}
          aria-label="Photo view"
          className={inspect ? 'studio-photo inspecting' : 'studio-photo'}
          title="Preview the locked photo camera"
        >
          <canvas ref={preview} />
          <span>
            <LockKeyhole size={12} /> Photo view {inspect ? <X size={15} /> : <Maximize2 size={12} />}
          </span>
        </button>
      </div>
      {model && (
        <div className="studio-bottom">
          {error && (
            <div className="studio-alert" role="alert">
              {error}
              <button onClick={() => setError('')} aria-label="Dismiss error">
                <X size={16} />
              </button>
            </div>
          )}
          {rendering ? (
            <div className="studio-tools" role="status">
              <LoaderCircle className="studio-spinner" size={19} /> Rendering from the photo camera…
            </div>
          ) : (
            !inspect && (
              <>
                <div className="studio-tools" role="group" aria-label="Spatial controls">
                  <button
                    aria-pressed={!pan}
                    onClick={() => setPan(false)}
                    aria-label="Orbit"
                    title="Drag empty space to orbit"
                  >
                    <Orbit size={19} />
                  </button>
                  <button
                    aria-pressed={pan}
                    onClick={() => setPan(true)}
                    aria-label="Pan"
                    title="Pan · Shift + drag"
                  >
                    <Hand size={18} />
                  </button>
                  <button onClick={() => view.current?.reset()} aria-label="Reset view" title="Reset view">
                    <Scan size={18} />
                  </button>
                  <i />
                  <label className="studio-pick">
                    <span>{subject?.name ?? model.objects.length + ' objects'}</span>
                    <ChevronDown size={14} />
                    <select
                      aria-label="Select object"
                      value={selected}
                      onChange={(e) => {
                        select(Number(e.target.value))
                        setPan(false)
                        canvas.current?.focus({ preventScroll: true })
                      }}
                    >
                      <option value={-1}>All objects</option>
                      {model.objects.map((s, i) => (
                        <option value={i} key={i}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <i />
                  <button disabled={!past.length} onClick={() => undo()} aria-label="Undo move" title="Undo move">
                    <Undo2 size={17} />
                  </button>
                  <button
                    disabled={!future.length}
                    onClick={() => undo(true)}
                    aria-label="Redo move"
                    title="Redo move"
                  >
                    <Redo2 size={17} />
                  </button>
                </div>
                <div className="studio-instructions">
                  {pan
                    ? 'Drag to pan · Scroll to zoom'
                    : subject
                      ? 'Drag to move · ↑ ↓ change depth · ← → move sideways'
                      : 'Drag an object to move · Drag empty space to orbit'}
                  <span>
                    {moved ? (
                      <>
                        <ArrowUpRight size={13} /> Render sends one paid AI edit
                      </>
                    ) : (
                      <>
                        <Camera size={13} /> Photo framing locked
                      </>
                    )}
                  </span>
                </div>
              </>
            )
          )}
        </div>
      )}
    </dialog>
  )
}
