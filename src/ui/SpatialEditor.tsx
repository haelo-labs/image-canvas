import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Box,
  Camera,
  Check,
  ChevronDown,
  Frame,
  Hand,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Orbit,
  Redo2,
  Scan,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { discard, type Change } from '../ai/edit.ts'
import type { ImageDocument } from '../document/model.ts'
import { DiscardDialog } from './DiscardDialog.tsx'
import {
  changes,
  constrain,
  sameFraming,
  type Placements,
  type Framing,
  type Position,
  type Reconstruction,
} from '../spatial/model.ts'
import { analyze, renderSpatial } from '../spatial/render.ts'
import type { mountScene, createStudio } from '../spatial/viewport.ts'
import './spatial.css'

type Props = {
  doc: ImageDocument
  source: HTMLCanvasElement
  close: () => void
  apply: (result: Change) => void
}
type Snapshot = { positions: Placements; framing: Framing | null }
type History = { past: Snapshot[]; present: Snapshot; future: Snapshot[] }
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
  const [composing, setComposing] = useState(false)
  const [confirmExit, setConfirmExit] = useState(false)
  const [history, setHistory] = useState<History>({
    past: [],
    present: { positions: [], framing: null },
    future: [],
  })
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const { past, present, future } = history
  const { positions, framing } = present
  const subject = positions[selected] ? model?.objects[selected] : undefined
  const changed = !!framing || !!(model && changes(model, positions).length)

  function update(edit: (current: Snapshot) => Snapshot) {
    setError('')
    setHistory((state) => {
      const next = edit(state.present)
      if (next === state.present) return state
      return { past: [...state.past.slice(-99), state.present], present: next, future: [] }
    })
  }
  function place(index: number, position: Position | null) {
    update((current) => {
      const p = current.positions[index]
      if (!p || (position && Math.hypot(position.x - p.x, position.y - p.y, position.z - p.z) < 0.001))
        return current
      return { ...current, positions: current.positions.map((p, i) => (i === index ? position : p)) }
    })
  }
  function removeSubject() {
    if (!subject) return
    place(selected, null)
    select(-1)
    canvas.current?.focus({ preventScroll: true })
  }
  function endFrame(save: boolean) {
    if (save && view.current) {
      const next = view.current.framing()
      if (!sameFraming(next, framing)) update((current) => ({ ...current, framing: next }))
    }
    setPan(false)
    setComposing(false)
    canvas.current?.focus({ preventScroll: true })
  }
  function requestClose() {
    if (changed) setConfirmExit(true)
    else close()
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
      setHistory({ past: [], present: { positions: data.objects.map((s) => s.origin), framing: null }, future: [] })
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
  useLayoutEffect(() => {
    view.current?.freeze(rendering || inspect || composing || confirmExit)
  }, [rendering, inspect, composing, confirmExit])
  useLayoutEffect(() => {
    view.current?.compose(composing)
    view.current?.setFraming(framing)
    if (composing) preview.current?.focus({ preventScroll: true })
  }, [framing, composing])

  function undo(redo = false) {
    if (rendering || inspect || composing || confirmExit) return
    const next = (redo ? future : past).at(-1)
    if (!next) return
    setError('')
    if (!next.positions[selected]) select(-1)
    setHistory(
      redo
        ? { past: [...past, present], present: next, future: future.slice(0, -1) }
        : { past: past.slice(0, -1), present: next, future: [...future, present] },
    )
  }
  function key(e: KeyboardEvent) {
    if (
      rendering ||
      inspect ||
      composing ||
      confirmExit ||
      e.nativeEvent.isComposing ||
      e.target instanceof HTMLSelectElement
    )
      return
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      if (!e.repeat && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) removeSubject()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      return undo(e.shiftKey)
    }
    if (!subject || !model || !e.key.startsWith('Arrow')) return
    e.preventDefault()
    const p = positions[selected]!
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
    if (!model || !view.current || !changed || composing || inspect || pending.current) return
    const job = new AbortController()
    pending.current = job
    setError('')
    setInspect(false)
    setRendering(true)
    try {
      const guide = view.current.guide()
      const result = await renderSpatial(doc, source, model, positions, guide, job.signal, framing)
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
        if (composing) endFrame(false)
        else if (inspect) setInspect(false)
        else if (rendering) stop()
        else requestClose()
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
      {composing ? (
        <div className="studio-top studio-framing">
          <button className="studio-back" onClick={() => endFrame(false)}>
            Cancel
          </button>
          <div className="studio-title">
            <Frame size={18} /> Reframe
          </div>
          <button className="studio-done" onClick={() => endFrame(true)}>
            <Check size={16} /> Set frame
          </button>
        </div>
      ) : (
        <div className="studio-top">
          <button
            className="studio-back"
            disabled={rendering}
            onClick={requestClose}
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
              disabled={!changed || inspect}
              onClick={render}
              title={
                changed ? 'Render the photo with one paid AI edit' : 'Move or remove an object, or reframe the photo'
              }
            >
              <Check size={16} /> Done &amp; render
            </button>
          )}
        </div>
      )}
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
              <small>Estimating shapes and depth from your picture…</small>
              <button onClick={close}>Cancel</button>
            </>
          )}
        </div>
      )}
      <div className="studio-inset" hidden={!model}>
        <div className={composing ? 'studio-photo framing' : inspect ? 'studio-photo inspecting' : 'studio-photo'}>
          <canvas
            ref={preview}
            tabIndex={composing ? 0 : -1}
            aria-label="Photo camera"
            style={
              composing && model
                ? { width: `min(92vw, calc((100dvh - 200px) * ${model.aspect}))`, aspectRatio: model.aspect }
                : undefined
            }
          />
          {!composing && (
            <button
              onClick={() => {
                if (!inspect) view.current?.enlarge()
                setInspect(!inspect)
              }}
              disabled={rendering}
              aria-expanded={inspect}
              aria-label="Photo view"
              title="Preview the locked photo camera"
            >
              <LockKeyhole size={12} /> {framing ? 'New frame' : 'Photo view'}{' '}
              {inspect ? <X size={15} /> : <Maximize2 size={12} />}
            </button>
          )}
        </div>
        {!composing && !inspect && (
          <button
            className="studio-reframe"
            disabled={rendering}
            onClick={() => {
              select(-1)
              setPan(false)
              setComposing(true)
            }}
          >
            <Frame size={13} /> Reframe
          </button>
        )}
      </div>
      {model && (
        <div className="studio-bottom">
          {error && !composing && !inspect && (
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
                  {composing ? (
                    <>
                      <i />
                      <button className="studio-tool-label" onClick={() => view.current?.useWorkspaceView()}>
                        Use 3D view
                      </button>
                      <button className="studio-tool-label" onClick={() => view.current?.setFraming(null)}>
                        Original
                      </button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => view.current?.reset()} aria-label="Reset view" title="Reset view">
                        <Scan size={18} />
                      </button>
                      <i />
                      <label className="studio-pick">
                        <span>{subject?.name ?? positions.filter(Boolean).length + ' objects'}</span>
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
                          {model.objects.map(
                            (s, i) =>
                              positions[i] && (
                                <option value={i} key={i}>
                                  {s.name}
                                </option>
                              ),
                          )}
                        </select>
                      </label>
                      {subject && (
                        <button title="Remove object · Backspace" aria-label="Remove object" onClick={removeSubject}>
                          <Trash2 size={16} />
                        </button>
                      )}
                      <i />
                      <button
                        disabled={!past.length}
                        onClick={() => undo()}
                        aria-label="Undo spatial edit"
                        title="Undo spatial edit"
                      >
                        <Undo2 size={17} />
                      </button>
                      <button
                        disabled={!future.length}
                        onClick={() => undo(true)}
                        aria-label="Redo spatial edit"
                        title="Redo spatial edit"
                      >
                        <Redo2 size={17} />
                      </button>
                    </>
                  )}
                </div>
                <div className="studio-instructions">
                  {composing
                    ? pan
                      ? 'Drag to pan · Scroll or pinch to zoom'
                      : 'Drag to orbit · Shift + drag to pan · Scroll or pinch to zoom'
                    : pan
                      ? 'Drag to pan · Scroll to zoom'
                      : subject
                        ? 'Drag to move · ↑ ↓ change depth · Backspace to remove'
                        : 'Drag an object to move · Drag empty space to orbit'}
                  {!composing && (
                    <span>
                      {changed ? (
                        <>
                          <ArrowUpRight size={13} />{' '}
                          {framing ? 'Full photo render · one paid edit' : 'Render sends one paid AI edit'}
                        </>
                      ) : (
                        <>
                          <Camera size={13} /> Photo framing locked
                        </>
                      )}
                    </span>
                  )}
                </div>
              </>
            )
          )}
        </div>
      )}
      {confirmExit && <DiscardDialog action="spatial" cancel={() => setConfirmExit(false)} discard={close} />}
    </dialog>
  )
}
