import { useEffect, useRef, useState } from 'react'
import {
  Brush,
  ChevronDown,
  Eraser,
  ImagePlus,
  FolderOpen,
  Layers,
  MousePointer2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Type,
  X,
  Trash2,
  Scan,
} from 'lucide-react'
import type { ImageDocument, Layer } from '../document/model.ts'
import { textStyle } from '../document/svg.ts'
import { ratios, type Photo } from '../ai/protocol.ts'
import { photo } from '../ai/client.ts'
import { openPhoto } from '../document/photo.ts'
import type { Options } from '../ai/edit.ts'
import { Menu } from './Menu.tsx'

type Mode = Options['mode']
export type Mark = NonNullable<Options['mark']>
interface Props {
  open: () => void
  doc?: ImageDocument
  layer?: Layer
  selectScene: () => void
  ready: boolean
  pending: boolean
  cancel: () => void
  submit: (options: Options) => Promise<boolean>
  error: (message: string) => void
  auto: boolean
  toggle: (value: boolean) => void
  mark?: Mark
  markArea: (kind?: Mark['kind']) => void
  brush: { radius: number; erase: boolean }
  setBrush: (tool: { radius: number; erase: boolean }) => void
  editText: (layer: Layer, style: NonNullable<ReturnType<typeof textStyle>>) => void
  shadow: (value: Layer['shadow']) => void
  remove: () => void
}
const labels: Record<Mode, string> = {
  auto: 'Auto',
  variation: 'Variation',
  image: 'Image',
  transparent: 'Transparent asset',
  layers: 'Separate layers',
  svg: 'Editable SVG',
  insert: 'Insert object',
  edit: 'Edit',
  replace: 'Replace object',
}
function ShadowControl({ layer, apply }: { layer: Layer; apply: Props['shadow'] }) {
  const [light, set] = useState(layer.shadow ?? { lightX: 0.15, lightY: 0.08, strength: 0.32 })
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

export function Prompt(props: Props) {
  const { doc, layer, mark, pending, ready, brush, setBrush } = props
  const [prompt, setPrompt] = useState('')
  const [refs, setRefs] = useState<Photo[]>([])
  const [adding, setAdding] = useState(false)
  const [mode, setMode] = useState<Mode>('auto')
  const [ratio, setRatio] = useState<Options['ratio']>()
  const [size, setSize] = useState<Options['size']>('1K')
  const [strict, setStrict] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const modes: Mode[] = doc
    ? ['auto', 'edit', 'variation', 'layers', 'insert', ...(layer ? ['replace' as const] : []), 'svg']
    : ['auto', 'image', 'transparent', 'layers', 'svg']
  const choice = modes.includes(mode) && !mark ? mode : 'auto'
  const capped = !!mark || ['layers', 'svg'].includes(choice) || (!!layer && strict)
  const selectedSize = size === '4K' && capped ? '2K' : size
  const action =
    mark?.kind === 'isolate'
      ? 'Isolate'
      : choice === 'layers' && doc
        ? 'Separate'
        : doc
          ? choice === 'auto'
            ? 'Apply'
            : labels[choice].split(' ')[0]
          : 'Generate'
  const target = mark ? { strict: 'Paint', guide: 'Guide', isolate: 'Point' }[mark.kind] : layer?.name || 'Scene'
  const live = textStyle(layer)
  useEffect(() => {
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [prompt])
  useEffect(() => {
    setMode('auto')
    setStrict(false)
  }, [layer?.id, !!doc])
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
      setRefs([...refs, ...additions])
    } catch (error) {
      props.error(error instanceof Error && !(error instanceof DOMException)
        ? error.message
        : 'Couldn’t open this reference. Try a JPEG or PNG copy.')
    } finally {
      setAdding(false)
    }
  }
  async function submit() {
    if (pending || adding) return
    const text =
      prompt.trim() ||
      (mark?.kind === 'isolate'
        ? 'Extract the indicated object and reconstruct what is behind it.'
        : doc && choice === 'variation'
          ? 'Create a new variation of this image.'
          : doc && choice === 'layers'
            ? 'Separate the image into meaningful editable layers.'
            : doc && choice === 'svg'
              ? 'Convert this composition to an editable layered graphic.'
              : '')
    if (!text) {
      field.current?.focus()
      return
    }
    const saved = prompt
    const ok = await props.submit({
      prompt: text,
      mode: choice,
      size: selectedSize,
      ratio,
      references: refs,
      strict: !!layer && strict,
      mark,
    })
    if (ok) {
      setPrompt((value) => (value === saved ? '' : value))
      setMode('auto')
    }
  }
  return (
    <>
      {mark && (
        <div className="brush-controls">
          <span>
            {mark.kind === 'isolate'
              ? 'Tap an object'
              : mark.kind === 'strict'
                ? 'Paint to edit'
                : 'Sketch a guide'}
          </span>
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
            onClick={() => {
              props.cancel()
              mark.canvas.getContext('2d')!.clearRect(0, 0, mark.canvas.width, mark.canvas.height)
            }}
          >
            <Trash2 size={15} />
          </button>
          <button title="Exit region" onClick={() => props.markArea()}>
            <X size={15} />
          </button>
        </div>
      )}
      {!!refs.length && (
        <div className="refs">
          {refs.map((r, i) => (
            <button
              key={i}
              title={'Remove reference ' + (i + 1)}
              onClick={() => setRefs(refs.filter((_, n) => i !== n))}
            >
              <img alt={'Reference ' + (i + 1)} src={'data:' + r.mimeType + ';base64,' + r.data} />
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="prompt">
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
        <Menu title="Open or attach" icon={<Plus size={21} />} className="icon attach">
          <button onClick={props.open}>
            <FolderOpen />
            Open document
          </button>
          <button disabled={adding} onClick={() => file.current?.click()}>
            <ImagePlus />
            Add references
          </button>
        </Menu>
        {doc && (
          <Menu
            title={'Target · ' + target}
            className="target"
            side="target-menu"
            icon={
              <>
                {mark ? <Brush size={15} /> : layer ? <Layers size={15} /> : <Scan size={15} />}
                <span>{target}</span>
                <ChevronDown size={12} />
              </>
            }
          >
            <button
              onClick={() => {
                props.markArea()
                props.selectScene()
              }}
            >
              <Scan />
              Entire scene
            </button>
            {doc.layers.length === 1 && (
              <button onClick={() => props.markArea('isolate')}>
                <MousePointer2 />
                Point to isolate
              </button>
            )}
            <button onClick={() => props.markArea('strict')}>
              <Brush />
              Paint a strict region
            </button>
            <button onClick={() => props.markArea('guide')}>
              <Sparkles />
              Sketch a scene guide
            </button>
            {layer && !mark && (
              <>
                <hr />
                <label>
                  Keep silhouette
                  <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
                </label>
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
          </Menu>
        )}
        <textarea
          ref={field}
          rows={1}
          maxLength={3000}
          placeholder={
            adding
              ? 'Attaching…'
              : mark?.kind === 'isolate'
                ? 'Describe or tap an object…'
                : doc
                  ? 'Describe an edit…'
                  : 'Imagine something...'
          }
          aria-label="Image prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        <Menu
          title="Creation settings"
          side="settings"
          className={'icon ' + (props.auto || choice !== 'auto' ? 'accent' : '')}
          icon={<SlidersHorizontal size={17} />}
        >
          {!mark && (
            <label>
              Operation
              <select value={choice} onChange={(e) => setMode(e.target.value as Mode)}>
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {!doc && m === 'layers' ? 'Layered image' : labels[m]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!doc && (
            <label>
              Aspect ratio
              <select
                value={ratio ?? ''}
                onChange={(e) => setRatio((e.target.value as Options['ratio']) || undefined)}
              >
                <option value="">From prompt</option>
                {ratios.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Resolution
            <select
              disabled={mark?.kind === 'strict'}
              value={selectedSize}
              onChange={(e) => setSize(e.target.value as Options['size'])}
            >
              <option>1K</option>
              <option>2K</option>
              {!capped && <option>4K</option>}
            </select>
          </label>
          {doc && (
            <label>
              Auto-refine moves
              <input
                type="checkbox"
                checked={props.auto}
                disabled={!ready}
                onChange={(e) => props.toggle(e.target.checked)}
              />
            </label>
          )}
          <hr />
          <p>
            {ready
              ? 'Nano Banana 3 · Paid requests. Auto uses Gemini 4 Neon for planning. Layers are billed individually.'
              : 'Local mode · Configure GEMINI_API_KEY to use AI.'}
          </p>
          {capped && <p>Layers, SVG and masks use up to 2K.</p>}
          {doc && <p>Auto-refine sends the scene after each significant raster move and uses a paid 1K request.</p>}
          {choice === 'svg' && doc && (
            <p>Creates a new version of the entire scene. Undo restores the previous layers.</p>
          )}
        </Menu>
        <div className="generation">
          <button
            type="button"
            className={pending ? 'stop' : ready || prompt ? 'active' : ''}
            title={!ready ? 'Local mode · Add GEMINI_API_KEY to enable AI' : undefined}
            aria-label={pending ? 'Cancel request' : action}
            onClick={pending ? props.cancel : submit}
            disabled={adding && !pending}
          >
            {pending ? <Square size={15} /> : <Sparkles size={17} />}
            <span>{pending ? 'Stop' : action}</span>
          </button>
        </div>
      </div>
    </>
  )
}
