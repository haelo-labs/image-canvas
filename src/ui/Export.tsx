import { Download, FileArchive, FileImage, FileCode, Layers2, Sparkles } from 'lucide-react'
import type { ImageDocument, Layer } from '../document/model.ts'
import type { OriginalPhoto } from '../document/photo.ts'
import { download } from '../document/export.ts'
import { needsStep } from '../ai/client.ts'
import { Menu } from './Menu.tsx'

export function Export({
  doc,
  original,
  layer,
  run,
  ready,
}: {
  doc: ImageDocument
  original?: OriginalPhoto
  layer?: Layer
  run: (format: string) => void
  ready: boolean
}) {
  return (
    <Menu title="Export" icon={<Download size={19} />} side="export">
      <button onClick={() => run('png')}>
        <FileImage />
        PNG{' '}
        <small>
          {doc.width} × {doc.height}
        </small>
      </button>
      {original && (
        <>
          <button onClick={() => download(original.file, original.file.name)}>
            <Download />
            Original <small>{original.width} × {original.height}</small>
          </button>
          <p>Original saves the untouched file. PNG includes your edits at the canvas size.</p>
        </>
      )}
      <button disabled={!layer} onClick={() => run('layer')}>
        <Layers2 />
        Selected layer <small>PNG</small>
      </button>
      <button onClick={() => run('zip')}>
        <FileArchive />
        Layered document <small>ZIP</small>
      </button>
      <button onClick={() => run('svg')}>
        <FileCode />
        Editable SVG
      </button>
      <hr />
      <p>{ready ? 'Nano Banana 3 · Paid upscale' : 'AI upscale requires a local API key'}</p>
      {['2K', '4K', '8K'].map((size) => (
        <button key={size} disabled={!ready} onClick={() => run(size)}>
          <Sparkles />
          {size} <small>{size === '8K' && needsStep(doc.width, doc.height) ? '2 calls' : '1 call'}</small>
        </button>
      ))}
    </Menu>
  )
}
