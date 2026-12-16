import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  Box,
  Camera,
  Check,
  ChevronDown,
  Download,
  Eye,
  Footprints,
  Focus,
  Frame,
  Hand,
  LockKeyhole,
  Maximize2,
  Orbit,
  Redo2,
  Scan,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import type { Change } from '../ai/edit.ts'
import { localServer } from '../ai/client.ts'
import { download } from '../document/export.ts'
import type { ImageDocument } from '../document/model.ts'
import { DiscardDialog } from './DiscardDialog.tsx'
import { SpatialInspection } from './SpatialInspection.tsx'
import { useUnloadWarning } from './useUnloadWarning.ts'
import {
  changes,
  constrain,
  sameFraming,
  type Placements,
  type Framing,
  type Position,
  type Reconstruction,
} from '../spatial/model.ts'
import { chooseReview, prepared, reviewOutcome } from '../spatial/cache.ts'
import { buildWalk, captureWalk, checkWalk, type WalkPlan } from '../spatial/walk.ts'
import type { VolumeScene } from '../spatial/volumeScene.ts'
import { settle } from '../spatial/support.ts'
import { lens } from '../spatial/lens.ts'
import { analyze, analyzed, renderSpatial } from '../spatial/render.ts'
import { SpatialPlanMismatch } from '../spatial/instructions.ts'
import type { mountScene, createStudio } from '../spatial/viewport.ts'
import './spatial.css'

type Props = {
  native: boolean
  doc: ImageDocument
  source: HTMLCanvasElement
  close: () => void
  confirmRender: (direct: boolean) => Promise<boolean>
  apply: (
    work: (signal: AbortSignal, status: (s: string) => void) => Promise<Change>,
    description: string,
  ) => Promise<boolean>
}
type Snapshot = { positions: Placements; framing: Framing | null }
type History = { past: Snapshot[]; present: Snapshot; future: Snapshot[] }
const message = (e: unknown) => (e instanceof Error ? e.message : 'Couldn’t open the 3D scene.')

type Entry = { kind: 'open' | 'standard' | 'choose' } | { kind: 'build'; missing: WalkPlan['missing'] }

export function SpatialEditor(props: Props) {
  const [request, setRequest] = useState<{ entry: Entry; serial: number }>({ entry: { kind: 'open' }, serial: 0 })
  return <Workspace key={request.serial} {...props} entry={request.entry}
    reopen={entry => setRequest({ entry, serial: request.serial + 1 })} />
}

function Workspace({ doc, source, close, apply, confirmRender, native, entry, reopen }: Props & {
  entry: Entry; reopen: (request: Entry) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const view = useRef<ReturnType<typeof mountScene> | null>(null)
  const [model, setModel] = useState<Reconstruction>()
  const [quote, setQuote] = useState<WalkPlan>()
  const [volume, setVolume] = useState<string>()
  const [walking, setWalking] = useState(false)
  const [solo, setSolo] = useState(false)
  const [compare, setCompare] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [reviewAI, setReviewAI] = useState(false)
  const lifetime = useRef<AbortController | null>(null)
  const [analysisStatus, setAnalysisStatus] = useState('')
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [selected, select] = useState(-1)
  const [pan, setPan] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [composing, setComposing] = useState(false)
  const [angle, setAngle] = useState('')
  const [confirmExit, setConfirmExit] = useState(false)
  const [history, setHistory] = useState<History>({
    past: [],
    present: { positions: [], framing: null },
    future: [],
  })
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<Snapshot>()
  const { past, present, future } = history
  const direct = recovery === present
  const { positions, framing } = present
  const remaining = positions.filter(Boolean).length
  const subject = positions[selected] ? model?.objects[selected] : undefined
  const review = model && reviewOutcome(model)
  const reviewLabel = review && {
    confirmed: '3D reviewed',
    adjusted: '3D refined',
    inconclusive: 'Initial 3D kept',
    unavailable: 'Review unavailable',
  }[review]
  const changed = !!framing || !!model?.objects.some(({ origin }, i) => {
    const p = positions[i]
    return !p || Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) >= 0.001
  })
  const standardReady = prepared(doc) || analyzed(doc)
  const canRender = !native || localServer()
  useUnloadWarning(changed || composing || (!model && !quote && !error && !standardReady))

  function navigate(tool: 'walk' | 'pan' | 'orbit') {
    setPan(tool === 'pan')
    setWalking(tool === 'walk')
    canvas.current?.focus({ preventScroll: true })
  }
  function inside() {
    setSolo(false)
    select(-1)
    navigate('walk')
    view.current?.inside()
  }
  function snap(value: string) {
    navigate('orbit')
    view.current?.snap(value === 'above' ? value : Number(value))
  }
  function toggleIsolation() {
    if (!subject) return
    if (!solo) snap('0')
    setSolo(!solo)
  }
  function reset() {
    setSolo(false)
    navigate('orbit')
    view.current?.reset()
  }
  async function saveGLB() {
    const signal = lifetime.current?.signal
    if (!volume || !model || !signal || exporting) return
    setExporting(true)
    try {
      const { editedGLB } = await import('../spatial/walkExport.ts')
      const blob = await editedGLB(volume, model, positions, signal)
      if (!signal.aborted) download(blob, doc.name.replace(/\.[^.]+$/, '') + '.glb')
    } catch (e) {
      if (!signal.aborted) setError(message(e))
    } finally { setExporting(false) }
  }

  function update(edit: (current: Snapshot) => Snapshot) {
    setError('')
    setHistory((state) => {
      const next = edit(state.present)
      if (next === state.present) return state
      return { past: [...state.past.slice(-99), state.present], present: next, future: [] }
    })
  }
  function place(index: number, position: Position | null, free = false, scene = model) {
    update((current) => {
      const p = current.positions[index]
      if (!p || (position && Math.hypot(position.x - p.x, position.y - p.y, position.z - p.z) < 0.001))
        return current
      const next = position && scene && !free ? settle(scene, current.positions, index, position) : position
      return { ...current, positions: current.positions.map((p, i) => (i === index ? next : p)) }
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
    const job = lifetime.current = new AbortController()
    canvas.current?.addEventListener(
      'webglcontextlost',
      (e) => {
        e.preventDefault()
        setError('3D graphics interrupted. Reopen Spatial edit to restore the scene.')
      },
      { signal: job.signal },
    )
    let renderer: ReturnType<typeof createStudio> | undefined
    let imported: VolumeScene | undefined
    let finishLoading: (() => void) | undefined
    async function open() {
      const { createStudio, mountScene, loadingScene } = await import('../spatial/viewport.ts')
      job.signal.throwIfAborted()
      // Verify a usable 3D context before paying for scene analysis.
      renderer = createStudio(canvas.current!)
      if (native && entry.kind !== 'standard') {
        setAnalysisStatus('Checking saved 360° meshes…')
        const input = await captureWalk(source)
        const plan = await checkWalk(input, job.signal)
        job.signal.throwIfAborted()
        if (entry.kind === 'choose' || (entry.kind === 'open' && !plan.manifest && plan.missing.length)) {
          setQuote(plan)
          return
        }
        let url = entry.kind === 'build' ? undefined : plan.manifest
        if (!url) {
          finishLoading = loadingScene(renderer)
          setLoadingPreview(true)
          // A local rebuild always sends an empty paid-stage list. The server
          // also rejects a stale request if any of the cached files changed.
          const stages = entry.kind === 'build' ? entry.missing : []
          url = await buildWalk(input, stages, job.signal, setAnalysisStatus)
        }
        setAnalysisStatus('Opening the editable meshes…')
        const { loadVolumeScene } = await import('../spatial/volumeScene.ts')
        imported = await loadVolumeScene(url, job.signal)
        setVolume(url)
      } else if (!prepared(doc) && !analyzed(doc)) {
        if (native && !localServer()) throw new Error('Set GEMINI_API_KEY on the private server to build a new scene.')
        finishLoading = loadingScene(renderer)
        setLoadingPreview(true)
      }
      const data = imported?.data ?? await analyze(doc, source, job.signal, setAnalysisStatus)
      job.signal.throwIfAborted()
      finishLoading?.()
      finishLoading = undefined
      view.current = mountScene(renderer, data, preview.current!, select, (i,p,free) => place(i,p,free,data), setAngle, source, true, imported)
      setHistory({ past: [], present: { positions: data.objects.map((s) => s.origin), framing: null }, future: [] })
      setModel(data)
    }
    void open().catch((e) => {
      finishLoading?.()
      finishLoading = undefined
      imported?.dispose()
      if (!job.signal.aborted) setError(message(e))
    })
    return () => {
      job.abort()
      finishLoading?.()
      finishLoading = undefined
      view.current?.destroy()
      view.current = null
      renderer?.dispose()
    }
  }, [doc, source, native, entry])
  useLayoutEffect(() => {
    if (model) canvas.current?.focus({ preventScroll: true })
  }, [model])
  useLayoutEffect(() => view.current?.setPositions(positions), [positions])
  useLayoutEffect(() => view.current?.highlight(selected), [selected])
  useLayoutEffect(() => view.current?.setPan(pan), [pan])
  useLayoutEffect(() => view.current?.setWalking(walking), [walking])
  useLayoutEffect(() => {
    if (!subject && solo) setSolo(false)
    view.current?.isolate(solo && !!subject)
  }, [solo, subject])
  useLayoutEffect(() => {
    view.current?.freeze(rendering || inspect || composing || confirmExit || compare)
  }, [rendering, inspect, composing, confirmExit, compare])
  useLayoutEffect(() => {
    view.current?.compose(composing)
    view.current?.setFraming(framing)
    if (composing) preview.current?.focus({ preventScroll: true })
  }, [framing, composing])
  useEffect(() => {
    const release = () => setCompare(false)
    window.addEventListener('blur', release)
    return () => window.removeEventListener('blur', release)
  }, [])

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
    if (rendering || inspect || confirmExit || e.nativeEvent.isComposing || e.target instanceof HTMLSelectElement)
      return
    if (composing) {
      if (!e.key.startsWith('Arrow') || e.altKey || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      const degrees = e.shiftKey ? 5 : 1
      view.current?.nudge(
        e.key === 'ArrowRight' ? degrees : e.key === 'ArrowLeft' ? -degrees : 0,
        e.key === 'ArrowUp' ? degrees : e.key === 'ArrowDown' ? -degrees : 0,
      )
      return
    }
    if (volume && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'Space' && e.target === canvas.current) {
        e.preventDefault()
        setCompare(true)
        return
      }
      if (compare) return
      if (!e.repeat) {
        if (e.code === 'KeyX' && remaining) return inside()
        if (e.code === 'KeyV') return navigate('walk')
        if (e.code === 'KeyO') return navigate('orbit')
        if (e.code === 'KeyR') return reset()
        if (e.code === 'KeyI') return toggleIsolation()
      }
    }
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
    // Keep arrow directions relative to the workspace even from behind.
    // Placement constraints still use the locked photo camera.
    const locked = framing ?? model.original
    const frame = volume && view.current ? view.current.workspaceFrame() : locked
    const step = (Math.max(0.3, lens(frame, model.aspect).depthAt(p)) / frame.focal) * (e.shiftKey ? 0.05 : 0.01)
    const azimuth = Math.atan2(frame.eye.x-frame.target.x, frame.eye.z-frame.target.z)
    const right = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
    const back = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
    const x = p.x + right*Math.cos(azimuth) + back*Math.sin(azimuth)
    const z = p.z - right*Math.sin(azimuth) + back*Math.cos(azimuth)
    place(selected, constrain(model, subject, { x, y: p.y, z }, p, locked), e.altKey)
  }
  async function render() {
    if (!model || !view.current || !changed || composing || inspect || rendering) return
    if (native) chooseReview(doc, 'render', reviewAI)
    if (!await confirmRender(direct)) return
    setError('')
    const edits = changes(model, positions)
    const summary = [
      ...(framing ? ['Reframe photo'] : []),
      ...edits.map((e) => (e.action === 'move' ? 'Move ' : 'Remove ') + e.object.name),
    ].join(' · ')
    try {
      const guides = view.current.guides(!direct && (!!framing || edits.some((edit) => edit.action === 'move')))
      setRendering(true)
      dialog.current?.close()
      const applied = await apply(
        (signal, status) => renderSpatial(doc, source, model, positions, guides, signal, framing, status,
          direct ? 'scene' : 'ai'),
        summary,
      )
      if (applied) return
    } catch (e) {
      if (e instanceof SpatialPlanMismatch) setRecovery(present)
      setError(message(e))
    }
    setRendering(false)
    dialog.current?.showModal()
    canvas.current?.focus({ preventScroll: true })
  }
  return (
    <dialog
      ref={dialog}
      className={'studio' + (volume ? ' studio-volume' : '')}
      aria-label="Spatial edit"
      onKeyDown={key}
      onKeyUp={e => { if (e.code === 'Space') setCompare(false) }}
      onCancel={(e) => {
        e.preventDefault()
        if (compare) setCompare(false)
        else if (composing) endFrame(false)
        else if (inspect) setInspect(false)
        else requestClose()
      }}
    >
      <canvas
        className="studio-view"
        ref={canvas}
        tabIndex={0}
        role="application"
        aria-label="3D scene"
        style={{ visibility: model || (loadingPreview && !error) ? 'visible' : 'hidden' }}
      />
      {compare && <SourcePhoto source={source} />}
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
            <Box size={18} /> Spatial edit{' '}
            <span
              title={
                volume ? 'Editable meshes · Hidden surfaces are estimated' :
                prepared(doc) ? 'Prepared sample · Explore without Gemini' : model &&
                (model.depthSource === 'map'
                  ? 'Scene layout refined with a depth map'
                  : 'Using scene layout only. No usable depth map was returned.')
              }
            >
              {volume ? '360° mesh' : native && !model ? '' : prepared(doc) ? 'Prepared sample' : reviewLabel ?? 'Estimated 3D'}
            </span>
          </div>
          <button
            className="studio-done"
            disabled={!changed || inspect || !canRender || rendering}
            onClick={render}
            title={!canRender ? 'Set GEMINI_API_KEY on the private server to render' : changed ?
              'Render with Gemini · Billed by Google' : 'Move or remove an object, or reframe the photo'}
          >
            <Check size={16} /> {direct ? 'Render from 3D' : 'Done & render'}
            {native && changed && <small>Gemini</small>}
          </button>
        </div>
      )}
      {quote && <SceneChoice source={source} plan={quote} standardReady={standardReady}
        build={() => reopen(quote.manifest ? { kind: 'open' } : { kind: 'build', missing: quote.missing })}
        standard={review => {
          chooseReview(doc, 'layout', review)
          reopen({ kind: 'standard' })
        }} />}
      {!model && !quote && (
        <div className="studio-state" role={error ? 'alert' : 'status'}>
          {error ? (
            <>
              {error}
              <button onClick={() => reopen({ kind: 'open' })}>
                {native ? 'Check saved results' : prepared(doc) ? 'Retry' : 'Retry with Gemini'}
              </button>
              {native && standardReady && <button onClick={() => reopen({ kind: 'standard' })}>Open standard scene</button>}
            </>
          ) : (
            <>
              {native && entry.kind !== 'standard' ? analysisStatus || 'Opening Spatial edit…' :
                prepared(doc) ? 'Opening the prepared scene…' : <>Building your 3D scene
              <small>{analysisStatus || 'Estimating shapes and depth from your picture…'}</small></>}
              <button onClick={close}>Cancel</button>
            </>
          )}
        </div>
      )}
      {model && view.current && (
        <SpatialInspection view={view.current} volume={!!volume} hidden={inspect || composing || rendering || compare}>
          {volume && <>
            <label className="studio-pick" title="Move around the scene or the selected object">
              <Orbit size={15} />Viewpoint<ChevronDown size={14} />
              <select aria-label="Viewpoint" value="" onChange={e => snap(e.target.value)}>
                <option disabled value="">Viewpoint</option>
                {[0, 45, 90, 180, 270].map(angle => <option value={angle} key={angle}>{angle}°</option>)}
                <option value="above">Above</option>
              </select>
            </label>
            <button onClick={inside} disabled={!remaining} title="Start walking among the objects · X">
              <Footprints size={15} />Step inside
            </button>
            {subject && <button aria-pressed={solo} onClick={toggleIsolation}
              title="Isolate the selected object · I"><Focus size={15} />{solo ? 'Show scene' : 'Isolate'}</button>}
            <button onClick={saveGLB} disabled={exporting}
              title="Download the mesh with placements. Removed objects are hidden and their data stays embedded.">
              <Download size={15} />{exporting ? 'Exporting…' : 'Export GLB'}
            </button>
          </>}
          {native && <label className="studio-pick studio-scene-choice">
            <Box size={15} />Scene<ChevronDown size={14} />
            <select value="" aria-label="Scene options" onChange={e => {
              const value = e.target.value
              if (value === 'rebuild') reopen({ kind: 'build', missing: [] })
              else if (value === 'standard' && standardReady) reopen({ kind: 'standard' })
              else reopen({ kind: value === 'standard' ? 'choose' : 'open' })
            }}>
              <option value="" disabled>Scene options</option>
              {volume ? <>
                <option value="rebuild" disabled={changed}>Rebuild locally</option>
                <option value="standard" disabled={changed}>{standardReady ? 'Standard scene' : 'Standard scene options…'}</option>
              </> : <option value="open" disabled={changed}>360° mesh</option>}
              {changed && <option disabled>Undo edits to switch scenes</option>}
            </select>
          </label>}
          {native && changed && canRender && <label className="studio-review" title="Runs one extra paid visual check">
            <input type="checkbox" checked={reviewAI} onChange={e => setReviewAI(e.currentTarget.checked)} />
            Review render
          </label>}
        </SpatialInspection>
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
              className={inspect ? undefined : 'studio-expand'}
              onClick={() => {
                if (!inspect) view.current?.enlarge()
                setInspect(!inspect)
              }}
              disabled={rendering}
              aria-expanded={inspect}
              aria-label={inspect ? 'Close photo view' : 'Photo view'}
            >
              {inspect ? (
                <>
                  <LockKeyhole size={12} /> {framing ? 'New frame' : 'Photo view'} <X size={15} />
                </>
              ) : (
                <Maximize2 size={26} />
              )}
            </button>
          )}
        </div>
        {!composing && !inspect && (
          <button
            className="studio-reframe"
            disabled={rendering}
            onClick={() => {
              select(-1)
              navigate('orbit')
              setComposing(true)
            }}
          >
            <Frame size={13} /> Reframe
          </button>
        )}
        {volume && !composing && !inspect && <button className="studio-reframe" aria-label="Hold to compare source"
          title="Hold to compare with the original · Space" onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            setCompare(true)
          }} onLostPointerCapture={() => setCompare(false)}
          onKeyDown={e => { if (e.code === 'Space' || e.code === 'Enter') setCompare(true) }}
          onKeyUp={() => setCompare(false)} onBlur={() => setCompare(false)}>
          <Eye size={14} />Source
        </button>}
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
          {!inspect && (
            <>
              <div className="studio-tools" role="group" aria-label="Spatial controls">
                <button
                  aria-pressed={!pan && !walking}
                  onClick={() => navigate('orbit')}
                  aria-label="Orbit"
                  title="Drag empty space to orbit"
                >
                  <Orbit size={19} />
                </button>
                <button aria-pressed={pan} onClick={() => navigate('pan')} aria-label="Pan" title="Pan · Shift + drag">
                  <Hand size={18} />
                </button>
                {volume && !composing && <button aria-pressed={walking} onClick={() => navigate('walk')}
                  aria-label="Walk" title="Walk · WASD to move, Q and E for height · V">
                  <Footprints size={18} />
                </button>}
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
                    <button onClick={reset} aria-label="Reset view" title="Reset view">
                      <Scan size={18} />
                    </button>
                    <i />
                    <label className="studio-pick">
                      <span>{subject?.name ?? remaining + (remaining === 1 ? ' object' : ' objects')}</span>
                      <ChevronDown size={14} />
                      <select
                        aria-label="Select object"
                        value={selected}
                        onChange={(e) => {
                          select(Number(e.target.value))
                          navigate('orbit')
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
                    <div className="studio-history" role="group" aria-label="Spatial history">
                      <i />
                      <button disabled={!past.length} onClick={() => undo()}
                        aria-label="Undo spatial edit" title="Undo spatial edit">
                        <Undo2 size={17} />
                      </button>
                      <button disabled={!future.length} onClick={() => undo(true)}
                        aria-label="Redo spatial edit" title="Redo spatial edit">
                        <Redo2 size={17} />
                      </button>
                    </div>
                  </>
                )}
              </div>
              {walking && <div className="studio-tools studio-walk-touch" role="group" aria-label="Walk controls">
                {Object.entries({ A: '←', W: '↑', S: '↓', D: '→', Q: '−', E: '+' }).map(([code, label]) =>
                  <button key={code} aria-label={'Walk ' + code} onPointerDown={e => {
                    e.preventDefault()
                    e.currentTarget.setPointerCapture(e.pointerId)
                    view.current?.press('Key' + code, true)
                  }} onLostPointerCapture={() => view.current?.press('Key' + code, false)}>{label}</button>)}
              </div>}
              <div className="studio-instructions">
                <span className="studio-keys">{composing
                  ? pan
                    ? 'Drag to pan · Scroll to zoom · Arrows rotate 1°'
                    : 'Drag to orbit · Scroll to zoom · Arrows rotate 1°'
                  : walking ? 'Drag to look · WASD to walk · Q / E for height'
                  : pan
                    ? 'Drag to pan · Scroll to zoom'
                    : subject
                      ? 'Drag to move · ↑ ↓ change depth · Backspace to remove'
                      : 'Drag an object to move · Drag empty space to orbit'}</span>
                <span className="studio-touch">
                  {walking ? 'Drag to look' : pan ? 'Drag to pan' : composing ? 'Drag to orbit' : subject ? 'Drag the object to move it' : 'Drag empty space to orbit'} · Pinch to zoom
                </span>
                {composing ? (
                  <span>
                    <Camera size={13} /> {angle}
                  </span>
                ) : (
                  <span>
                    <Camera size={13} /> {framing ? 'New framing locked' : 'Photo framing locked'}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {confirmExit && <DiscardDialog action="spatial" cancel={() => setConfirmExit(false)} discard={close} />}
    </dialog>
  )
}

function SourcePhoto({ source }: { source: HTMLCanvasElement }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const photo = ref.current!
    const scale = Math.min(1, 2560 / Math.max(source.width, source.height))
    photo.width = Math.round(source.width * scale)
    photo.height = Math.round(source.height * scale)
    photo.getContext('2d')!.drawImage(source, 0, 0, photo.width, photo.height)
  }, [source])
  return <canvas className="studio-source" ref={ref} aria-label="Original photo" />
}

// The private server already holds the key. Choose the paid operation in
// the workspace itself. A cached mesh never enters this screen.
function SceneChoice({ source, plan, standardReady, build, standard }: {
  source: HTMLCanvasElement; plan: WalkPlan; standardReady: boolean
  build: () => void; standard: (review: boolean) => void
}) {
  const [review, setReview] = useState(false)
  const count = plan.manifest ? 0 : plan.missing.length
  const estimate = plan.missing.reduce((sum, stage) =>
    sum + (stage === 'views' || stage === 'world' ? 0.11 : 0.05), 0)
  return <div className="studio-choice">
    <SourcePhoto source={source} />
    <div className="studio-choice-actions">
      <div>
        <button className="studio-done" disabled={!!count && !plan.configured} onClick={build}>
          <Box size={17} />{plan.manifest ? 'Open 360° mesh' : 'Build 360° mesh'}
        </button>
        <button className="studio-back" disabled={!standardReady && !localServer()} onClick={() => standard(review)}>
          Standard scene{!standardReady && ' · Gemini'}
        </button>
      </div>
      {count > 0 && plan.configured && <span>
        360° mesh · Up to {count} paid Gemini {count === 1 ? 'request' : 'requests'} · ~${estimate.toFixed(2)} for images plus input and high reasoning
      </span>}
      {!standardReady && plan.configured && <span>Standard scene · Gemini analysis plus a depth map (~$0.034 for the map)</span>}
      {!standardReady && plan.configured && <label>
        <input type="checkbox" checked={review} onChange={e => setReview(e.currentTarget.checked)} />
        Review standard layout · One extra paid check
      </label>}
      {!plan.configured && <span>Set GEMINI_API_KEY in .env.local and restart the private server for new scenes.</span>}
      {plan.configured && <small>New builds send the photo and any subject cutouts to Gemini. Meshes are saved locally.</small>}
    </div>
  </div>
}
