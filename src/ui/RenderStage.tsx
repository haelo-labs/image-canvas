import { useLayoutEffect, useRef, useState } from 'react'
import { surface } from '../document/composite.ts'
import { paintable, type ImageDocument, type Rect } from '../document/model.ts'
import { paint } from '../document/shadow.ts'
import './render.css'

export interface Presentation {
  prompt?: string
  from?: DOMRect
  aspect?: number
  layers?: string[]
  spatial?: boolean
  placement?: boolean
}

export function promptAspect(prompt: string) {
  const match = prompt.match(/\b(\d{1,5})\s*[:×x]\s*(\d{1,5})\b/i)
  if (match) {
    const aspect = +match[1] / +match[2]
    if (aspect >= 1 / 8 && aspect <= 8) return aspect
  }
  return /\b(portrait|vertical|tall)\b/i.test(prompt)
    ? 3 / 4
    : /\b(landscape|horizontal|wide)\b/i.test(prompt)
      ? 4 / 3
      : 1
}

// Occluders above the target punch holes through the effect just as they
// do in the composition. Limit the temporary alpha map to display resolution.
export function layerMask(doc: ImageDocument, ids: string[]) {
  const scale = Math.min(1, 1536 / Math.max(doc.width, doc.height))
  const ctx = surface(Math.max(1, Math.round(doc.width * scale)), Math.max(1, Math.round(doc.height * scale)))
  ctx.scale(ctx.canvas.width / doc.width, ctx.canvas.height / doc.height)
  for (const layer of doc.layers) {
    if (!paintable(layer)) continue
    ctx.globalCompositeOperation = ids.includes(layer.id) ? 'source-over' : 'destination-out'
    ctx.globalAlpha = layer.opacity
    ctx.drawImage(layer.image, layer.x, layer.y, layer.width, layer.height)
  }
  return ctx.canvas
}

type Props = {
  stage?: Presentation
  message?: string
  doc?: ImageDocument
  original?: ImageDocument
  view?: () => Rect | undefined
}

export function RenderStage({ stage, message, doc, original, view }: Props) {
  const area = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLCanvasElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Rect>()
  const image = original ?? doc
  const aspect = stage?.aspect ?? (image ? image.width / image.height : 1)
  const layers = stage?.layers
  const overlay = !!original || !!layers?.length
  useLayoutEffect(() => {
    const host = area.current!
    function update(rect: Rect) {
      setBox((last) =>
        last && last.x === rect.x && last.y === rect.y && last.width === rect.width && last.height === rect.height
          ? last
          : rect,
      )
    }
    function measure() {
      const current = view?.()
      if (current && Math.abs(current.width / current.height / aspect - 1) < 0.001) {
        update(current)
      } else {
        const width = Math.min(host.clientWidth * 0.92, host.clientHeight * 0.93 * aspect)
        const height = width / aspect
        update({ width, height, x: (host.clientWidth - width) / 2, y: (host.clientHeight - height) / 2 })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [aspect, view])

  const ink = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!overlay || !image || !paper.current || !box) return
    const canvas = paper.current
    const k = Math.min(1, 4096 / Math.max(image.width, image.height), (box.width * devicePixelRatio) / image.width)
    canvas.width = Math.max(1, Math.round(image.width * k))
    canvas.height = Math.max(1, Math.round(image.height * k))
    const ctx = canvas.getContext('2d')!
    ctx.scale(canvas.width / image.width, canvas.height / image.height)
    for (const layer of image.layers) if (paintable(layer)) paint(ctx, layer, image)
    if (ink.current && layers?.length) {
      const mask = layerMask(image, layers)
      ink.current.style.maskImage = 'url(' + mask.toDataURL() + ')'
      mask.width = 0
    }
    const element = ink.current
    return () => {
      if (element) element.style.maskImage = ''
      canvas.width = 0
    }
  }, [image, overlay, layers, box])

  useLayoutEffect(() => {
    const node = bubble.current
    const origin = stage?.from
    if (!node || !origin || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const dest = node.getBoundingClientRect()
    node.animate(
      [
        {
          transform: `translate(${origin.left - dest.left - 10}px,${origin.top - dest.top}px) scale(.97)`,
          backgroundColor: 'transparent',
          opacity: 0.65,
        },
        { transform: 'translate(0,0)', opacity: 1 },
      ],
      { duration: 540, easing: 'cubic-bezier(.16,1,.3,1)' },
    )
  }, [stage?.from])
  return (
    <div
      ref={area}
      className={
        'render-stage' +
        (stage?.placement ? ' relighting' : '') +
        (original ? ' showing-original' : overlay ? ' layer-render' : '')
      }
    >
      <div className="render-frame" style={box && { left: box.x, top: box.y, width: box.width, height: box.height }}>
        {overlay && <canvas ref={paper} />}
        {!original && (
          <div ref={ink} className="render-ink">
            <span className="atmosphere" />
          </div>
        )}
      </div>
      {original ? (
        <div className="original-label">Original</div>
      ) : (
        <div className="render-caption" style={box ? { maxWidth: Math.max(175, box.width * 0.88) } : undefined}>
          <div className="render-status" role="status" key={message}>
            {message}
          </div>
          {stage?.prompt && (
            <div ref={bubble} className="sent-prompt">
              <span>{stage.prompt}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
