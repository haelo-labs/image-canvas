import type { ImageDocument, Size } from './model.ts'

export interface Optics {
  equivalent?: number
  millimetres?: number
  orientation?: number
  width?: number
  height?: number
}

// Restrict reads to the primary IFD, its Exif sub-IFD and this numeric
// allowlist. Never follow GPS, thumbnails, maker notes or arbitrary pointers.
export function readOptics(buffer: ArrayBuffer): Optics | undefined {
  const view = new DataView(buffer)
  try {
    let base = 0,
      end = view.byteLength
    if (view.getUint16(0) === 0xffd8) {
      let i = 2
      while (i + 10 <= end && view.getUint8(i) === 255) {
        const marker = view.getUint8(i + 1),
          len = view.getUint16(i + 2)
        if (len < 2 || i + 2 + len > end || marker === 0xda) break
        if (marker === 0xe1 && view.getUint32(i + 4) === 0x45786966 && view.getUint16(i + 8) === 0) {
          base = i + 10
          end = i + 2 + len
          break
        }
        i += len + 2
      }
    }
    const order = view.getUint16(base)
    if (order !== 0x4949 && order !== 0x4d4d) return
    const little = order === 0x4949
    const short = (i: number) => view.getUint16(base + i, little)
    const long = (i: number) => view.getUint32(base + i, little)
    if (base + 8 > end || short(2) !== 42) return
    const result: Optics = {}
    function directory(start: number, main: boolean) {
      if (start < 8 || base + start + 2 > end) return
      const count = Math.min(256, short(start))
      for (let k = 0; k < count; k++) {
        const i = start + 2 + k * 12
        if (base + i + 12 > end) return
        const tag = short(i),
          type = short(i + 2)
        if (long(i + 4) !== 1) continue
        if (tag === 0x920a && type === 5) {
          const offset = long(i + 8)
          if (offset + base + 8 > end) continue
          const mm = long(offset) / long(offset + 4)
          if (mm >= 0.1 && mm <= 2000) result.millimetres = mm
        }
        if (type !== 3 && type !== 4) continue
        const value = type === 3 ? short(i + 8) : long(i + 8)
        if (main && tag === 0x8769) directory(value, false)
        if (tag === 0x112 && value >= 1 && value <= 8) result.orientation = value
        if (tag === 0xa405 && value >= 8 && value <= 500) result.equivalent = value
        if (tag === 0xa002 && value) result.width = value
        if (tag === 0xa003 && value) result.height = value
      }
    }
    directory(long(4), true)
    if (result.equivalent || result.millimetres) return result
  } catch {
    // EXIF is optional. A corrupt directory must not prevent native decoding.
  }
}

const priors = new WeakMap<ImageBitmap, Optics>()
export function rememberOptics(image: ImageBitmap, source: Size, data?: Optics) {
  if (!data) return
  const portrait = (data.orientation ?? 1) >= 5
  if (
    data.width &&
    data.height &&
    (source.width !== (portrait ? data.height : data.width) ||
      source.height !== (portrait ? data.width : data.height))
  )
    return
  priors.set(image, data)
}

export function originalOptics(doc: ImageDocument) {
  const layer = doc.layers[0]
  if (
    doc.layers.length === 1 &&
    layer.visible &&
    layer.opacity === 1 &&
    !layer.generated &&
    !layer.shadow &&
    !layer.light &&
    !layer.x &&
    !layer.y &&
    layer.width === doc.width &&
    layer.height === doc.height &&
    layer.image.width === doc.width &&
    layer.image.height === doc.height
  )
    return priors.get(layer.image)
}
