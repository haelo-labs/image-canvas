import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Brush,
  Eraser,
  ImagePlus,
  FolderOpen,
  KeyRound,
  Layers,
  MousePointer2,
  Plus,
  Square,
  Type,
  X,
  Trash2,
} from 'lucide-react'
import type { ImageDocument, Layer } from '../document/model.ts'
import { textStyle } from '../document/svg.ts'
import type { Photo } from '../ai/protocol.ts'
import { photo } from '../ai/client.ts'
import { defaultIsolation } from '../ai/intent.ts'
import { openPhoto } from '../document/photo.ts'
import type { Options } from '../ai/edit.ts'
import type { Draft } from '../document/snapshot.ts'
import { Menu } from './Menu.tsx'

export type Mark = NonNullable<Options['mark']>
interface Props {
  draft: Draft
  setDraft: (draft: Draft) => void
  open: () => void
  openSettings: () => void
  busy: boolean
  inert: boolean
  doc?: ImageDocument
  layer?: Layer
  selectScene: () => void
  ready: boolean
  pending: boolean
  cancel: () => void
  submit: (options: Options, from: DOMRect | undefined, clearDraft: () => void) => void
  error: (message: string) => void
  mark?: Mark
  markArea: (kind: Mark['kind']) => void
  editText: (layer: Layer, style: NonNullable<ReturnType<typeof textStyle>>) => void
  shadow: (value: Layer['shadow']) => void
  remove: () => void
}
function ShadowControl({ layer, apply }: { layer: Layer; apply: Props['shadow'] }) {
  const [light, set] = useState(layer.shadow ? {...layer.shadow, automatic: false} : { lightX: 0.15, lightY: 0.08, strength: 0.32 })
  return (
    <>
      <label>
        Light position
        <select
          value={light.lightX + ',' + light.lightY}
          onChange={(e) => {
            const [lightX, lightY] = e.target.value.split(',').map(Number)
            set({ ...light, lightX, lightY })
          }}
        >
          <option value="0.15,0.08">Top left</option>
          <option value="0.85,0.08">Top right</option>
          <option value="0.15,0.92">Bottom left</option>
          <option value="0.85,0.92">Bottom right</option>
        </select>
      </label>
      <label>
        Strength
        <input
          type="range"
          min="0.05"
          max="1"
          step="0.01"
          value={light.strength}
          onChange={(e) => set({ ...light, strength: +e.target.value })}
        />
      </label>
      <button onClick={() => apply(light)}>{layer.shadow ? 'Update' : 'Add'} moving shadow</button>
      {layer.shadow && <button onClick={() => apply(undefined)}>Remove shadow</button>}
    </>
  )
}

function EditType({ layer, apply }: { layer: Layer; apply: Props['editText'] }) {
  const initial = textStyle(layer)!
  const [values, set] = useState(initial)
  return (
    <>
      <label>
        Text
        <input
          value={values.content}
          maxLength={1024}
          onChange={(e) => set({ ...values, content: e.target.value })}
        />
      </label>
      <label>
        Font
        <input value={values.font} list="fonts" onChange={(e) => set({ ...values, font: e.target.value })} />
      </label>
      <datalist id="fonts">
        {[
          'Arial',
          'Helvetica',
          'Georgia',
          'Times New Roman',
          'Courier New',
          'Impact',
          'Verdana',
          'serif',
          'sans-serif',
        ].map((s) => (
          <option key={s}>{s}</option>
        ))}
      </datalist>
      <label>
        Color
        <input
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(values.color) ? values.color : '#000000'}
          onChange={(e) => set({ ...values, color: e.target.value })}
        />
      </label>
      <button disabled={!values.content.trim()} onClick={() => apply(layer, values)}>
        <Type />
        Apply text changes
      </button>
    </>
  )
}

type BrushTool = { radius: number; erase: boolean }
export function BrushControls({ mark, brush, setBrush, clear, exit, inert }: {
  mark: Mark
  brush: BrushTool
  setBrush: (tool: BrushTool) => void
  clear: () => void
  exit: () => void
  inert: boolean
}) {
  return (
    <div className="brush-controls" inert={inert}>
      {mark.kind === 'isolate' && <span>Tap an object</span>}
      <button title="Paint" aria-pressed={!brush.erase} onClick={() => setBrush({ ...brush, erase: false })}>
        <Brush size={15} />
      </button>
      <button title="Erase" aria-pressed={brush.erase} onClick={() => setBrush({ ...brush, erase: true })}>
        <Eraser size={15} />
      </button>
      <input
        type="range"
        min="2"
        max="90"
        value={brush.radius}
        aria-label="Brush size"
        onChange={(e) => setBrush({ ...brush, radius: +e.target.value })}
      />
      <button
        title="Clear marks"
        onClick={clear}
      >
        <Trash2 size={15} />
      </button>
      <button title="Exit region" onClick={exit}>
        <X size={15} />
      </button>
    </div>
  )
}

export function Prompt(props: Props) {
  const { doc, layer, mark, pending, ready } = props
  const { prompt, refs } = props.draft
  const [adding, setAdding] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const action = mark?.kind === 'isolate' ? 'Isolate' : doc ? 'Apply' : 'Generate'
  const hint = ready ? action + ' · Google bills AI requests' : 'Connect your Google API key for AI edits'
  const live = textStyle(layer)
  useLayoutEffect(() => {
    if (CSS.supports('field-sizing: content')) return
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [prompt, pending, layer, mark, adding, doc])
  async function attach(files: File[]) {
    if (refs.length + files.length > 8) return props.error('Attach up to eight references.')
    setAdding(true)
    try {
      const additions: Photo[] = []
      for (const f of files) {
        const { image } = await openPhoto(f, 1280)
        try {
          additions.push(await photo(image, 1280, true))
        } finally {
          image.close()
        }
      }
      if (field.current) props.setDraft({ prompt: field.current.value, refs: [...refs, ...additions] })
    } catch (error) {
      props.error(error instanceof Error && !(error instanceof DOMException)
        ? error.message
        : 'Couldn’t open this reference. Try a JPEG or PNG copy.')
    } finally {
      setAdding(false)
    }
  }
  function submit() {
    if (pending || adding) return
    const text = prompt.trim() || (mark?.kind === 'isolate' ? defaultIsolation : '')
    if (!text) {
      field.current?.focus()
      return
    }
    props.submit({ prompt: text, references: refs, mark }, field.current?.getBoundingClientRect(),
      () => props.setDraft({ prompt: '', refs }))
  }
  return (
    <>
      {!pending && !!refs.length && (
        <div className="refs" inert={props.inert}>
          {refs.map((r, i) => (
            <button
              key={i}
              title={'Remove reference ' + (i + 1)}
              onClick={() => props.setDraft({ prompt, refs: refs.filter((_, n) => i !== n) })}
            >
              <img alt={'Reference ' + (i + 1)} src={'data:' + r.mimeType + ';base64,' + r.data} />
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="prompt" inert={props.inert}>
        <input
          ref={file}
          hidden
          multiple
          type="file"
          accept="image/*,.heic,.heif,.avif,.jxl,.tif,.tiff"
          onChange={(e) => {
            void attach(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {pending ? <button className="icon attach" disabled aria-label="Attach"><Plus size={21}/></button> : <Menu title="Open, attach or isolate" icon={<Plus size={21} />} className="icon attach">
          <button onClick={props.open}>
            <FolderOpen />
            Open document
          </button>
          <button disabled={adding} onClick={() => file.current?.click()}>
            <ImagePlus />
            Add references
          </button>
          {doc?.layers.length === 1 && !mark && (
            <>
              <hr />
              <button onClick={() => props.markArea('isolate')}>
                <MousePointer2 />
                Point to isolate
              </button>
            </>
          )}
          {doc && layer && (
            <>
              <hr />
              <p>{layer.name}</p>
              {live && <EditType key={layer.id + JSON.stringify(live)} layer={layer} apply={props.editText} />}
              <details className="shadow-settings">
                <summary>Dynamic shadow</summary>
                <ShadowControl key={layer.id + JSON.stringify(layer.shadow)} layer={layer} apply={props.shadow} />
              </details>
              {doc.layers.length > 1 && (
                <button onClick={props.remove}>
                  <Trash2 />
                  Remove layer
                </button>
              )}
            </>
          )}
        </Menu>}
        <button type="button" className="icon key-button" onClick={props.openSettings} aria-pressed={ready}
          aria-label={ready ? 'Google AI connected' : 'Connect Google AI'} disabled={pending || props.busy}
          title={ready ? 'Google AI connected · Manage key' : 'Connect Google AI'}>
          <KeyRound size={18} />
        </button>
        {layer && !pending && (
          <button
            className="target"
            title="Clear selection to edit the entire scene"
            aria-label={'Clear selection · ' + layer.name}
            onClick={props.selectScene}
          >
            <Layers size={15} />
            <span>{layer.name}</span>
            <X size={12} />
          </button>
        )}
        <textarea
          ref={field}
          rows={1}
          maxLength={3000}
          placeholder={
            adding
              ? 'Attaching…'
              : mark?.kind === 'isolate'
                ? 'Describe an object…'
                : doc
                  ? 'Describe an edit…'
                  : 'Imagine something...'
          }
          aria-label="Image prompt"
          autoComplete="off"
          disabled={pending}
          value={pending ? '' : prompt}
          onChange={(e) => props.setDraft({ prompt: e.target.value, refs })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.repeat && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        <div className="generation">
          <button
            type="button"
            className={pending ? 'stop' : ready || prompt ? 'active' : ''}
            title={pending ? 'Cancel request' : hint}
            aria-label={pending ? 'Cancel request' : action}
            onClick={pending ? props.cancel : submit}
            disabled={adding && !pending}
          >
            {pending ? (
              <>
                <Square size={15} />
                <span>Stop</span>
              </>
            ) : (
              <ArrowUp size={22} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </>
  )
}
