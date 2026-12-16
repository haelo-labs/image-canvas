import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { Box, Brush, Eye, Footprints, RefreshCw, Layers, LoaderCircle, Scan, X, Undo2, Redo2, Check } from 'lucide-react'
import { dispose, importFile, type ImportedDocument } from './document/import.ts'
import type { ImageDocument } from './document/model.ts'
import { createRenderer, prepare } from './canvas/renderer.ts'
import { bindCanvas, type CanvasHistory, type Picker, type SettlePlacement, type ViewInfo } from './canvas/interactions.ts'
import { createRecovery } from './document/recovery.ts'
import { encodeWorkspace, decodeWorkspace, type Draft } from './document/snapshot.ts'
import { DropSymbol } from './ui/DropSymbol.tsx'
import { configured, localServer, needsStep, upscale } from './ai/client.ts'
import { prepareRelight } from './ai/relight.ts'
import { discard, makeEdit, type Change, type Options } from './ai/edit.ts'
import { remove } from './ai/intent.ts'
import { flatten, surface } from './document/composite.ts'
import { archive, download, exportFile } from './document/export.ts'
import { changeText } from './document/svg.ts'
import { Export } from './ui/Export.tsx'
import { BrushControls, Prompt, type Mark } from './ui/Prompt.tsx'
import { DiscardDialog } from './ui/DiscardDialog.tsx'
import { PhotoWalk } from './ui/PhotoWalk.tsx'
import { useUnloadWarning } from './ui/useUnloadWarning.ts'
import { Help } from './ui/Help.tsx'
import { LayerPicker } from './ui/LayerPicker.tsx'
import { LayerOrder } from './ui/LayerOrder.tsx'
import { RenderStage, promptAspect, type Presentation } from './ui/RenderStage.tsx'
import { analyzed, chooseReview, markSample, prepared, type ReviewStep } from './spatial/cache.ts'
import { AISettings, ConfirmAI, type Charge } from './ui/AISettings.tsx'
import { connection } from './ai/connection.ts'
import { count, measure } from './metrics.ts'

import logo from './assets/mark.svg'
import thumb from './assets/shanghai.webp'
import sampleZip from './assets/shanghai.zip?url'

const connected = () => localServer() || connection.connected()

type EditorComponent = typeof import('./ui/SpatialEditor.tsx').SpatialEditor
const accept = 'image/*,.heic,.heif,.avif,.jxl,.tif,.tiff,.svg,.zip'
type Session = {
  document: ImageDocument
  original?: ImportedDocument['original']
  generation: string
  generated: boolean
  edited?: boolean
  reveal: boolean
  assets?: ReturnType<typeof prepare>
  restored?: CanvasHistory
}

function Hint({ info, editor }: { info: ViewInfo; editor: ReturnType<typeof bindCanvas> | null }) {
  const touch = useRef<{ id: number; x: number; dragging: boolean } | null>(null)
  if (info.dimensions)
    return (
      <>
        <strong>{info.selection}</strong>
        <b>·</b>
        <span>{info.dimensions}</span>
      </>
    )
  if (info.count === 1)
    return (
      <span>
        Single layer<span className="tip">{info.selection ? 'Drag handles to resize' : 'Drag to pan · Pinch to zoom'}</span>
      </span>
    )
  return (
    <>
      {info.selection && (
        <>
          <strong>{info.selection}</strong>
          {info.moving ? (
            <b>
              {info.slot + 1} / {info.count}
            </b>
          ) : (
            <LayerOrder slot={info.slot} count={info.count} arrange={(slot) => editor?.arrange(slot)} />
          )}
          <b>·</b>
        </>
      )}
      {info.moving ? (
        'Release to place'
      ) : (
        <button
          className="spread"
          aria-label={info.expanded ? 'Collapse layers' : 'Expand layers'}
          title="Click to toggle or drag left or right to adjust separation"
          onPointerDown={(e) => {
            if (!e.isPrimary) return
            // Keep touch capture on the button so a tap produces a native click.
            if (e.pointerType === 'touch') {
              e.currentTarget.setPointerCapture(e.pointerId)
              touch.current = { id: e.pointerId, x: e.clientX, dragging: false }
            } else {
              touch.current = null
              editor?.beginSpread(e.nativeEvent)
            }
          }}
          onPointerMove={(e) => {
            const swipe = touch.current
            if (!swipe || swipe.id !== e.pointerId) return
            const delta = swipe.x - e.clientX
            if (!swipe.dragging && Math.abs(delta) < 8) return
            swipe.dragging = true
            swipe.x = e.clientX
            editor?.expand(delta)
          }}
          onPointerCancel={() => { touch.current = null }}
          onClick={(e) => {
            if (e.detail === 0 || (touch.current && !touch.current.dragging)) editor?.toggle()
            touch.current = null
          }}
        >
          <Layers size={15} />
          <span>{info.expanded ? 'Collapse' : 'Expand'}<span className="layer-count">{info.expanded ? ' layers' : ` ${info.count} layers`}</span></span>
        </button>
      )}
      {!info.moving && (
        <span className="tip">
          {info.hasGrip
            ? 'Drag the grip to reorder'
            : info.expanded
              ? 'Alt + scroll to explore'
              : info.selection
                ? 'Drag to move'
                : 'Shift + drag horizontally'}
        </span>
      )}
    </>
  )
}

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const controller = useRef<ReturnType<typeof bindCanvas> | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [recovery] = useState(() => createRecovery())
  const [restoring, setRestoring] = useState(true)
  const [restoreFailed, setRestoreFailed] = useState(false)
  const [restored, setRestored] = useState<{ reconnect: boolean; pending: boolean }>()
  const [saving, setSaving] = useState<'pending' | 'failed'>()
  const [draft, setDraft] = useState<Draft>({ prompt: '', refs: [] })
  const leaving = useRef(false)
  const [info, setInfo] = useState<ViewInfo | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const depth = useRef(0)
  const [ready, setReady] = useState(false)
  const [settings, setSettings] = useState(false)
  const [charge, setCharge] = useState<Charge>()
  const [placement, setPlacement] = useState<{ doc: ImageDocument; changes: Map<string, ImageDocument> }>()
  function openSettings() {
    setRestored(undefined)
    count('settings')
    setSettings(true)
  }
  const approval = useRef<Charge | null>(null)
  // Keep the original operation suspended through key validation. Only Done
  // reveals its price, and only the separate confirmation can authorize it.
  function approve(action: string, detail: string, step?: ReviewStep) {
    if (approval.current) return Promise.resolve(false)
    return new Promise<boolean>(resolve => {
      const finish = (ok: boolean) => {
        if (approval.current !== request) return
        approval.current = null
        setCharge(undefined)
        resolve(ok)
      }
      const request: Charge = { action, detail, step, accept: (review = false) => {
        if (!connected() || approval.current !== request) return finish(false)
        if (step && sessionDoc) chooseReview(sessionDoc, step, review)
        finish(true)
      }, decline: () => finish(false) }
      approval.current = request
      setCharge(request)
      if (!connected()) openSettings()
    })
  }
  const [progress, setProgress] = useState('')
  const [done, setDone] = useState('')
  const [stage, setStage] = useState<Presentation>()
  const [original, setOriginal] = useState(false)
  const [before, setBefore] = useState(false)
  const [pendingReset, setPendingReset] = useState<'fresh' | File | null>(null)
  const [SpatialEditor, setSpatialEditor] = useState<EditorComponent>()
  const [walk, setWalk] = useState(false)
  const spatial = !!SpatialEditor || walk
  const [mark, setMark] = useState<Mark>()
  const [brush, setBrush] = useState({ radius: 18, erase: false })
  const [blank, setBlank] = useState(false)
  const [workspace, setWorkspace] = useState(0)
  const [, refresh] = useState(0)
  const active = useRef<AbortController | null>(null)
  const retry = useRef<(() => void) | null>(null)
  const pendingResult = useRef<{ result: Change; base?: ImageDocument } | null>(null)
  const sessionDoc = blank ? undefined : session?.document
  const running = !!progress
  const showTools = info && sessionDoc && !stage && !(mark && running)
  const historyLocked = running || busy || original || !!info?.moving
  const layer = sessionDoc?.layers.find((l) => l.id === info?.id)
  const open = () => {
    if (!busy) inputRef.current?.click()
  }

  function clearResult() {
    const saved = pendingResult.current
    pendingResult.current = null
    if (saved) discard(saved.result.doc, saved.base)
  }
  function cancel() {
    setRestored(undefined)
    approval.current?.decline()
    setStage(undefined)
    setOriginal(false)
    clearResult()
    active.current?.abort()
    active.current = null
    retry.current = null
    setProgress('')
    setDone('')
    setBefore(false)
    setError('')
  }

  useEffect(() => {
    void configured().then(setReady)
    let disposed = false
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    void recovery.restore(decodeWorkspace, navigation?.type === 'reload').then(saved => {
      if (!saved || disposed) return
      const { result, reconnect, pending } = saved
      const { document, original, generated, edited, history } = result
      setSession({ document, original, generated, edited, restored: history, reveal: false,
        generation: crypto.randomUUID(), assets: prepare(document) })
      setDraft(result.draft)
      setBrush(result.brush)
      setMark(result.mark)
      setBlank(result.blank)
      setRestored({ reconnect, pending })
    }).catch(() => {
      if (disposed) return
      // A temporary storage or memory error must not destroy the last save.
      setRestoreFailed(true)
      setError('Couldn’t restore your project. Refresh to retry or open a saved copy.')
    }).finally(() => { if (!disposed) setRestoring(false) })
    const hide = () => {
      leaving.current = true
      connection.disconnect()
      setReady(false)
      setSettings(false)
      setPlacement(undefined)
      cancel()
    }
    const show = () => { leaving.current = false }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      disposed = true
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      connection.disconnect()
      approval.current?.decline()
      active.current?.abort()
      clearResult()
    }
  }, [recovery])

  useEffect(() => {
    if (info?.expanded) count('expanded')
  }, [info?.expanded])

  const settlePlacement = useEffectEvent<SettlePlacement>((doc, changes) => {
    setPlacement({ doc, changes })
  })
  const offerRelight = useEffectEvent(async ({ doc, changes }: NonNullable<typeof placement>) => {
    try {
      const render = prepareRelight(doc, changes)
      if (!render) return
      const ok = await approve('relight and recompose', 'Gemini uses your image and a placement guide to update lighting, shadows and reflections. One 1K output costs about $0.034. Cancel to keep your layout as is.')
      if (!ok || session?.document !== doc) return
      await run(async (signal, status) => {
        status('Relighting and recomposing the scene…')
        const result = await measure('relight', signal, () => render(signal))
        return { doc: result, label: 'Lighting updated' }
      }, doc, { layers: [...changes.keys()], placement: true })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Couldn’t prepare the lighting request.')
    }
  })
  useEffect(() => {
    if (!placement || running || busy || settings || charge || pendingReset || spatial || original || error) return
    setPlacement(undefined)
    if (placement.doc === sessionDoc) void offerRelight(placement)
  }, [placement, sessionDoc, running, busy, settings, charge, pendingReset, spatial, original, error])

  useLayoutEffect(() => {
    if (!session || restoring) return
    const host = hostRef.current!
    const renderer = createRenderer(host, session.document, session.assets!)
    session.assets = undefined
    const editor = bindCanvas(
      host,
      renderer,
      session.document,
      (next) => {
        setPlacement(undefined)
        session.edited = true
        session.document = next
        cancel()
        setMark(undefined)
        refresh((n) => n + 1)
      },
      setInfo,
      setPicker,
      settlePlacement,
      session.restored,
      () => setMark(current => current && { ...current }),
    )
    session.restored = undefined
    if (session.reveal) editor.toggle()
    controller.current = editor
    return () => {
      editor.destroy()
      controller.current = null
    }
  }, [session, restoring])

  useLayoutEffect(() => {
    controller.current?.setBrush(mark ? { ...brush, canvas: mark.canvas } : null)
  }, [mark, brush, session, restoring])

  useLayoutEffect(() => {
    const tools = toolsRef.current
    const host = hostRef.current
    if (!tools || !host) return
    const app = host.parentElement!
    const images = app.querySelectorAll(original ? '.showing-original .render-frame' : '.workspace .flat, .workspace .plane')
    let observer: IntersectionObserver
    // Clip the observer to the toolbar. The browser tracks canvas transforms
    // while panning and zooming, without measuring layout on every frame.
    const resize = new ResizeObserver(() => {
      observer?.disconnect()
      const bounds = app.getBoundingClientRect()
      const bar = tools.getBoundingClientRect()
      const margin = [bounds.top - bar.top, bar.right - bounds.right, bar.bottom - bounds.bottom, bounds.left - bar.left]
      const behind = new Set<Element>()
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.intersectionRatio > 0) behind.add(entry.target)
          else behind.delete(entry.target)
        }
        tools.toggleAttribute('data-over-image', behind.size > 0)
      }, { root: app, rootMargin: margin.map(n => n + 'px').join(' '), threshold: 1e-8 })
      images.forEach(image => observer.observe(image))
    })
    resize.observe(app)
    resize.observe(tools.parentElement!)
    resize.observe(tools)
    return () => { resize.disconnect(); observer?.disconnect() }
  }, [sessionDoc, showTools, original])

  useLayoutEffect(() => {
    if (restoring || !session || leaving.current) return
    const editor = controller.current!
    let stale = false
    setSaving('pending')
    const work = {
      document: session.document, original: session.original, generated: session.generated,
      edited: session.edited, history: editor.snapshot(), blank, mark, brush, draft,
    }
    void recovery.save(attach => encodeWorkspace(work, attach, connection.redact), connection.connected()).then(
      () => { if (!stale) setSaving(undefined) },
      () => { if (!stale) setSaving('failed') },
    )
    return () => { stale = true }
  }, [restoring, recovery, session, session?.document, blank, mark, brush, draft, ready, info?.id, info?.expanded, info?.zoom])

  useUnloadWarning(!!session && (!!saving || running || !!pendingResult.current || !!info?.moving))

  useEffect(() => {
    if (!restored) return
    const timer = setTimeout(() => setRestored(undefined), 9000)
    return () => clearTimeout(timer)
  }, [restored])

  function markArea(kind?: Mark['kind']) {
    cancel()
    if (!kind || !sessionDoc) return setMark(undefined)
    setBrush({ radius: kind === 'isolate' ? 8 : 18, erase: false })
    setMark({ kind, canvas: surface(sessionDoc.width, sessionDoc.height).canvas })
  }
  function history(redo = false) {
    if (!session) return
    if (blank && redo) {
      cancel()
      setBlank(false)
      controller.current?.fit()
    } else if (session.generated && !info?.canUndo && !redo && !blank) {
      cancel()
      setMark(undefined)
      setBlank(true)
    } else if (!blank) controller.current?.undo(redo)
  }

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (settings || charge) return
      if (stage || original) {
        if (e.key === 'Escape') {
          if (original) setOriginal(false)
          else cancel()
          e.preventDefault()
        }
        return
      }
      if (spatial || pendingReset) return
      if (
        (e.key === 'Backspace' || e.key === 'Delete') &&
        (active.current || busy || pendingResult.current) &&
        hostRef.current?.contains(e.target as Node)
      ) {
        e.preventDefault()
        return
      }
      if (e.key === 'Escape' && mark) {
        markArea()
        return
      }
      if (
        !session ||
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.key.toLowerCase() !== 'z' ||
        (e.target as HTMLElement)?.matches('input,textarea,select') ||
        info?.moving
      )
        return
      if (
        !blank &&
        !(session.generated && !info?.canUndo && !e.shiftKey) &&
        hostRef.current?.contains(e.target as Node)
      )
        return
      e.preventDefault()
      e.stopPropagation()
      history(e.shiftKey)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  useEffect(() => {
    if (!original) return
    const release = () => setOriginal(false)
    window.addEventListener('blur', release)
    return () => window.removeEventListener('blur', release)
  }, [original])
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(''), 7500)
    return () => clearTimeout(timer)
  }, [done])

  function showDocument({ original, ...document }: ImportedDocument, generated = false, reveal = false) {
    const assets = prepare(document)
    if (session || restoreFailed) void recovery.clear().catch(() => {})
    setRestoreFailed(false)
    if (!generated) setDraft({ prompt: '', refs: [] })
    setInfo(null)
    setPicker(null)
    setBlank(false)
    setMark(undefined)
    setPlacement(undefined)
    setSession({ document, original, assets, generated, reveal, generation: crypto.randomUUID() })
    if (original && (original.width !== document.width || original.height !== document.height))
      setDone(`Opened a ${document.width} × ${document.height} working copy. Original available in Export.`)
  }

  // The job owns all new bitmaps until the editor accepts the exact base
  // snapshot. An undo, replacement or second edit revokes this lease.
  async function run(
    work: (signal: AbortSignal, status: (s: string) => void) => Promise<Change | void>,
    base = sessionDoc,
    presentation?: Presentation,
    clearDraft?: () => void,
  ) {
    if (busy || active.current) return false
    cancel()
    const token = new AbortController()
    active.current = token
    setStage(presentation)
    setPicker(null)
    const current = () => active.current === token && !token.signal.aborted
    const status = (s: string) => {
      if (current()) setProgress(s)
    }
    status('Preparing image…')
    let result: Change | void = undefined
    try {
      result = await work(token.signal, status)
      if (!current()) return false
      if (result) {
        const editor = controller.current
        const idle = base && editor?.whenIdle(token.signal)
        if (idle) {
          status('Result ready. Release to apply…')
          await idle
          if (!current()) return false
        }
        active.current = null
        if (!base) showDocument(result.doc, true, result.reveal)
        else if (
          !editor ||
          editor !== controller.current ||
          !(presentation?.placement ? editor.finishPlacement(base, result.doc)
            : editor.replace(base, result.doc, result.target, result.reveal, result.moved))
        )
          throw new Error('The result couldn’t be applied to this version.')
        setDone(result.label)
        // Entering brush mode can itself deselect the moved layer.
        setMark(presentation?.placement ? mark : undefined)
        result = undefined
      } else setDone('Export ready')
      clearDraft?.()
      return true
    } catch (e) {
      if (token.signal.aborted) return false
      const message = e instanceof Error && !(e instanceof DOMException) ? e.message : 'Couldn’t process this image.'
      if (result) {
        // The model has finished. Hold this exact document until the user applies,
        // saves, dismisses or supersedes it. Never replay a paid request here.
        pendingResult.current = { result, base }
        result = undefined
        setError(message + ' Result kept locally.')
        // Clear the submitted prompt so Enter can't accidentally regenerate it.
        clearDraft?.()
        return true
      }
      if (presentation?.spatial) throw e
      setError(message)
      if (connected() && !presentation?.placement)
        retry.current = () => {
          void run(work, base, presentation, clearDraft)
        }
      return false
    } finally {
      if (result) discard(result.doc, base)
      if (active.current === token || !active.current) {
        active.current = null
        setStage(undefined)
        setProgress('')
      }
    }
  }
  function applySaved() {
    const saved = pendingResult.current
    if (!saved || busy || active.current) return
    pendingResult.current = null
    void run(async () => saved.result, saved.base)
  }
  async function saveResult() {
    const saved = pendingResult.current
    if (!saved) return
    try {
      const file = await archive(saved.result.doc)
      if (pendingResult.current === saved) {
        download(file, saved.result.doc.name + '-result.zip')
        count('export')
      }
    } catch (e) {
      if (pendingResult.current === saved)
        setError(e instanceof Error ? e.message : 'Couldn’t save the result.')
    }
  }
  function submit(options: Options, from: DOMRect | undefined, clearDraft: () => void) {
    const presentation = {
      prompt: options.prompt, from,
      aspect: sessionDoc ? undefined : promptAspect(options.prompt),
      layers: layer && sessionDoc && sessionDoc.layers.length > 1 ? [layer.id] : undefined,
    }
    void run((signal, status) => makeEdit({
      doc: sessionDoc, layer, options, configured: connected(), signal, status,
      confirmPrompt: async (action, detail) => {
        if (!await approve(action, detail) && !signal.aborted) cancel()
        signal.throwIfAborted()
      },
      confirmLayers: async (size, plates) => {
        const price = (plates * (size === '1K' ? 0.0336 : 0.0504)).toFixed(2)
        const action = options.mark?.kind === 'isolate' ? 'isolate the object' : 'create separate layers'
        const ok = await approve(action, `For example, ${plates} outputs at ${size} cost about $${price}. The actual number of layers can vary.`)
        if (!ok && !signal.aborted) cancel()
        signal.throwIfAborted()
      },
      preview: (id, ratio) => {
        if (signal.aborted) return
        setStage({
          ...presentation, layers: id && sessionDoc && sessionDoc.layers.length > 1 ? [id] : undefined,
          aspect: ratio ? promptAspect(ratio) : presentation.aspect,
        })
      },
    }), sessionDoc, presentation, clearDraft)
  }
  function compare() {
    // Move the existing history cursor, keeping both original and revised
    // documents fully interactive. A further edit ends the comparison.
    history(before)
    setBefore(!before)
    setDone(before ? 'After edit' : 'Before edit')
  }

  async function save(format: string) {
    if (!sessionDoc) return
    if (format === '2K' || format === '4K' || format === '8K') {
      const step = format === '8K' && needsStep(sessionDoc.width, sessionDoc.height)
      const estimate = format === '2K' ? '0.05' : format === '4K' ? '0.11' : step ? '0.39' : '0.34'
      if (!await approve('upscale to ' + format, `About $${estimate} for ${step ? 'two outputs including a 2K intermediate' : 'one output'}.`)) return
    }
    void run(async (signal, status) => {
      if (format === '2K' || format === '4K' || format === '8K') {
        const blob = await measure('upscale', signal, () => upscale(flatten(sessionDoc), format, signal, status))
        signal.throwIfAborted()
        download(blob, sessionDoc.name + '-' + format + (blob.type === 'image/jpeg' ? '.jpg' : '.png'))
      } else {
        status('Preparing export…')
        await exportFile(sessionDoc, format, layer, signal)
      }
      count('export')
    })
  }
  function requestReset(next: 'fresh' | File) {
    if (busy) return
    if (restoreFailed || session && (next === 'fresh' || session.generated || session.edited ||
        mark || draft.prompt || draft.refs.length || active.current || pendingResult.current))
      setPendingReset(next)
    else resetDocument(next)
  }
  function resetDocument(next: 'fresh' | File) {
    setPendingReset(null)
    if (next !== 'fresh') return void load(next)
    cancel()
    connection.disconnect()
    setReady(localServer())
    setSettings(false)
    setSaving(undefined)
    setRestoreFailed(false)
    void recovery.clear().catch(() => setError('The recovery data couldn’t be deleted. Clear this site’s data in your browser.'))
    setDraft({ prompt: '', refs: [] })
    setBrush({ radius: 18, erase: false })
    setSpatialEditor(undefined)
    setWalk(false)
    setMark(undefined)
    setBlank(false)
    setWorkspace((value) => value + 1)
    setPlacement(undefined)
    setSession(null)
    setInfo(null)
    setPicker(null)
  }

  async function load(file?: File) {
    if (busy) return
    cancel()
    setBusy(true)
    setError('')
    const sample = !file
    let doc: ImportedDocument | undefined
    try {
      if (!file) {
        const response = await fetch(sampleZip)
        if (!response.ok) throw new Error('The sample couldn’t be opened.')
        file = new File([await response.blob()], 'shanghai.zip', { type: 'application/zip' })
      }
      doc = await importFile(file)
      if (sample) markSample(doc)
      try {
        showDocument(doc)
      } catch (error) {
        // A browser can decode a bitmap larger than its canvas allocator can render.
        // Retry only standalone photos, leaving archive and SVG dimensions intact.
        if (!doc.original || Math.max(doc.width, doc.height) <= 3072) throw error
        dispose(doc)
        doc = undefined
        doc = await importFile(file, 3072)
        showDocument(doc)
      }
      count(sample ? 'sample' : 'import')
    } catch (e) {
      if (doc) dispose(doc)
      setError(
        e instanceof Error && !(e instanceof DOMException) && !('code' in e)
          ? e.message
          : 'Couldn’t open this file. Check the image or ZIP and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  function enter(e: DragEvent) {
    if (spatial || pendingReset || stage || original) return
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    depth.current++
    setDragging(true)
  }
  function drop(e: DragEvent) {
    e.preventDefault()
    if (spatial || pendingReset || stage || original) return
    depth.current = 0
    setDragging(false)
    if (e.dataTransfer.files.length !== 1) {
      setError('Drop one image or a single layered ZIP.')
      return
    }
    requestReset(e.dataTransfer.files[0])
  }

  if (restoring) return <main className="loading" role="status"><LoaderCircle size={20} /> Restoring…</main>
  return (
    <main
      className={`app${dragging ? ' dragging' : ''}${sessionDoc ? ' editing' : ''}${info?.overlay ? ' zoomed' : ''}`}
      onDragEnter={enter}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={() => {
        if ((depth.current = Math.max(0, depth.current - 1)) === 0) setDragging(false)
      }}
      onDrop={drop}
    >
      <input
        hidden
        ref={inputRef}
        type="file"
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) requestReset(file)
          e.target.value = ''
        }}
      />
      <header inert={!!stage}>
        <div className="brand">
          <img width="26" height="26" alt="" src={logo} />
          {sessionDoc ? (
            <span className="file-name">{sessionDoc.name}</span>
          ) : (
            <span className="wordmark">Image Canvas <span>by Haelō Labs</span></span>
          )}
        </div>
        {session && (
          <div className="view-controls" role="group" aria-label="History and zoom">
            <button
              className="icon history"
              aria-label="Undo"
              title="Undo · ⌘/Ctrl + Z"
              disabled={historyLocked || !sessionDoc || !(info?.canUndo || session?.generated)}
              onClick={() => history()}
            >
              <Undo2 size={17} />
            </button>
            <button
              className="icon history"
              aria-label="Redo"
              title={blank ? 'Redo generation' : 'Redo · ⌘/Ctrl + Shift + Z'}
              disabled={historyLocked || !(blank || info?.canRedo)}
              onClick={() => history(true)}
            >
              <Redo2 size={17} />
            </button>
            {sessionDoc && (
              <button
                type="button"
                className="fit fit-view"
                title="Fit view (0)"
                aria-label="Fit view"
                onClick={() => controller.current?.fit()}
              >
                <Scan size={16} />
                <span>{info?.zoom ?? 100}%</span>
              </button>
            )}
          </div>
        )}
        <div className="actions">
          <Help />
          {sessionDoc ? (
            <>
              <button
                type="button"
                className="fit spatial-entry"
                aria-label="Spatial edit"
                title={prepared(sessionDoc) ? 'Explore the prepared 3D sample for free' : analyzed(sessionDoc)
                  ? 'Open the saved 3D scene' : 'Build a 3D scene with Gemini'}
                disabled={running || busy || !!mark || !!info?.moving || !!pendingResult.current}
                onClick={async () => {
                  if (!controller.current || active.current) return
                  if (!prepared(sessionDoc) && !analyzed(sessionDoc)) {
                    if (!await approve('build a 3D scene', 'Gemini analyzes a preview and estimates depth. The 1K map costs about $0.034. Reopening this scene is free.', 'layout')) return
                  }
                  cancel()
                  setPicker(null)
                  setBusy(true)
                  setError('')
                  try {
                    const { SpatialEditor } = await import('./ui/SpatialEditor.tsx')
                    setSpatialEditor(() => SpatialEditor)
                    count('spatial')
                  } catch {
                    setError('Couldn’t load Spatial edit. Check the connection and try again.')
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Box size={16} /><span>Spatial edit</span>
              </button>
              {import.meta.env.DEV && import.meta.env.MODE === 'private' && (
                <button type="button" className="fit spatial-entry walk-entry"
                  aria-label="3D walk" title="Explore a 360° mesh from this photo"
                  disabled={running || busy || !!mark || !!info?.moving || !!pendingResult.current}
                  onClick={() => {
                    if (!controller.current || active.current) return
                    cancel()
                    setPicker(null)
                    setWalk(true)
                  }}>
                  <Footprints size={16} /><span>3D walk</span>
                </button>
              )}
              <Export doc={sessionDoc} original={session?.original} layer={layer} run={save} ready={ready} busy={running} />
            </>
          ) : (
            <button className="sample" onClick={() => load()} disabled={busy}>
              <img src={thumb} alt="" />
              Try sample
            </button>
          )}
          {(session || restoreFailed) && (
            <button className="fit start-fresh" title="Start fresh" aria-label="Start fresh"
              onClick={() => requestReset('fresh')} disabled={busy}>
              <RefreshCw size={16} /> <span>Start fresh</span>
            </button>
          )}
        </div>
      </header>

      {settings && <AISettings ready={ready} action={charge?.action} done={() => setSettings(false)} close={() => {
        approval.current?.decline()
        setSettings(false)
      }} change={value => {
        retry.current = null
        if (value) setDraft(current => ({ ...current, prompt: connection.redact(current.prompt) }))
        setReady(value)
        setError('')
      }} />}
      {!settings && charge && <ConfirmAI {...charge} />}
      {session && (
        <div
          hidden={blank}
          inert={!!stage || original}
          onPointerDownCapture={() => {
            if (mark && active.current) cancel()
          }}
          ref={hostRef}
          className="workspace"
          tabIndex={0}
          role="application"
          aria-label="Spatial image canvas"
        />
      )}
      {((stage && !charge) || original) && (
        <RenderStage stage={stage} message={progress} doc={sessionDoc}
          original={original ? controller.current?.original : undefined}
          view={controller.current?.viewBox} />
      )}
      {!sessionDoc && !stage && (
        <button type="button" className="empty" onClick={open} aria-label="Browse for an image or layered ZIP">
          <span className="atmosphere" aria-hidden="true" />
          <span className="invitation">
            <DropSymbol />
            <span className="headline">{dragging ? 'Release to open' : 'Drop your image or generate'}</span>
            <span className="formats">Photos, graphics, SVG or layered ZIP</span>
          </span>
        </button>
      )}
      {dragging && session && <div className="drop-overlay">Release to open</div>}
      {busy && (
        <div className="loading" role="status">
          <LoaderCircle size={20} /> Opening…
        </div>
      )}
      <div className="dock">
        {saving === 'failed' && !error && !running && (
          <div className="notice" role="alert">Can’t save in this tab. Export a ZIP before refreshing.</div>
        )}
        {restored && !running && !error && saving !== 'failed' && (
          <div className="notice" role="status">
            <span>{restored.pending ? 'Last save restored. Recent changes may be missing.' : 'Work restored.'}
              {restored.reconnect && !ready && ' Your API key was cleared for security.'}</span>
            {restored.reconnect && !ready && <button onClick={openSettings}>Reconnect</button>}
            <button aria-label="Dismiss recovery notice" onClick={() => setRestored(undefined)}><X size={14} /></button>
          </div>
        )}
        {error && (
          <div className="error" inert={original} role="alert">
            {error}
            {pendingResult.current && (
              <>
                <button onClick={applySaved}>Apply locally</button>
                <button onClick={() => void saveResult()}>Save ZIP</button>
              </>
            )}
            {retry.current && <button onClick={() => retry.current?.()}>Retry with AI</button>}
            <button
              className="icon"
              aria-label="Dismiss error"
              onClick={() => {
                retry.current = null
                clearResult()
                setError('')
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {progress && !stage && (
          <div className="notice working" inert={original} role="status">
            {progress}
            <button onClick={cancel}>Cancel</button>
          </div>
        )}
        {done && !progress && !error && (
          <div className="notice" inert={original} role="status">
            <Check size={15} />
            {done}
            {done !== 'Export ready' && (before || info?.canUndo || session?.generated) && (
              <>
                {(before || info?.canUndo) && (
                  <button onClick={compare}>{before ? 'Show after' : 'Compare'}</button>
                )}
                {!before && <button onClick={() => history()}>{info?.canUndo ? 'Revert' : 'Undo'}</button>}
              </>
            )}
            <button aria-label="Dismiss" onClick={() => setDone('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {showTools && (
          <div className="canvas-tools" ref={toolsRef}>
            {mark ? (
              <BrushControls mark={mark} brush={brush} setBrush={setBrush} clear={() => {
                cancel()
                mark.canvas.getContext('2d')!.clearRect(0, 0, mark.canvas.width, mark.canvas.height)
                setMark({ ...mark })
              }} exit={() => markArea()} inert={original} />
            ) : (
              <>
                <button
                  type="button"
                  className="icon paint-toggle"
                  aria-label="Paint a region"
                  title="Paint a region"
                  inert={original}
                  disabled={running || busy || !!info?.moving || !!pendingResult.current}
                  onClick={() => markArea('strict')}
                >
                  <Brush size={18} />
                </button>
                <div className="hint" inert={original} aria-live="polite">
                  <Hint info={info} editor={controller.current} />
                </div>
              </>
            )}
            <button
              className="icon original-hold"
              title="Press and hold to show original"
              aria-label="Show original"
              aria-pressed={original}
              disabled={!session?.edited || running || busy}
              onContextMenu={e => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.currentTarget.disabled || e.button || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                setOriginal(true)
              }}
              onPointerUp={() => setOriginal(false)}
              onLostPointerCapture={() => setOriginal(false)}
              onPointerCancel={() => setOriginal(false)}
              onBlur={() => setOriginal(false)}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault()
                  setOriginal(true)
                }
              }}
              onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') setOriginal(false) }}
            ><Eye size={18}/></button>
          </div>
        )}
        <Prompt
          key={session && !session.generated ? session.generation : workspace}
          draft={draft}
          setDraft={next => setDraft({ ...next, prompt: connection.redact(next.prompt) })}
          open={open}
          doc={sessionDoc}
          layer={mark ? undefined : layer}
          ready={ready}
          submit={submit}
          selectScene={() => controller.current?.select(null)}
          mark={mark}
          markArea={markArea}
          openSettings={openSettings}
          busy={busy}
          inert={original}
          pending={running}
          cancel={cancel}
          error={(message) => {
            cancel()
            setError(message)
          }}
          editText={(l, values) => {
            if (sessionDoc)
              void run(async () => {
                const updated = await changeText(l, values)
                return {
                  doc: { ...sessionDoc, layers: sessionDoc.layers.map((item) => (item === l ? updated : item)) },
                  label: 'Text updated',
                  target: l.id,
                }
              })
          }}
          shadow={(shadow) => {
            if (sessionDoc && layer)
              void run(async () => ({
                doc: { ...sessionDoc, layers: sessionDoc.layers.map((l) => (l === layer ? { ...l, shadow } : l)) },
                label: shadow ? 'Dynamic shadow applied' : 'Shadow removed',
                target: layer.id,
              }))
          }}
          remove={() => {
            if (sessionDoc && layer)
              void run(async () => ({ doc: remove(sessionDoc, layer), label: 'Layer removed' }))
          }}
        />
      </div>
      {picker && <LayerPicker picker={picker} choose={(id) => controller.current?.select(id)} />}
      {pendingReset && (
        <DiscardDialog
          action={pendingReset === 'fresh' ? 'fresh' : 'replace'}
          cancel={() => setPendingReset(null)}
          discard={() => resetDocument(pendingReset)}
        />
      )}
      {import.meta.env.DEV && import.meta.env.MODE === 'private' && walk && sessionDoc && controller.current &&
        <PhotoWalk name={sessionDoc.name} source={controller.current.composite} close={() => setWalk(false)} />}
      {SpatialEditor && sessionDoc && controller.current && (
        <SpatialEditor doc={sessionDoc} source={controller.current.composite}
          close={() => setSpatialEditor(undefined)}
          confirmRender={async (direct) => {
            if (direct) return approve('render from the 3D view', 'Use the camera and edits shown in your preview. Google will receive the photo, detail crops and placement guide. This skips AI planning. The image output costs about $0.034 to $0.05.', 'render')
            return approve('render the photo', 'Gemini will use your picture, detail crops and placement guides. One 1K or 2K output costs about $0.034 to $0.05.', 'render')
          }}
          apply={async (work, description) => {
            const ok = await run((signal, status) => measure('render', signal, () => work(signal, status)),
              sessionDoc, {spatial:true, prompt:description})
            if (ok) {
              setSpatialEditor(undefined)
              controller.current?.collapse()
              controller.current?.select(null)
            }
            return ok
          }}
        />
      )}
    </main>
  )
}
