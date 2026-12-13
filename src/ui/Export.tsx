import { Download, FileArchive, FileImage, FileCode, Layers2 } from 'lucide-react'
import type { ImageDocument, Layer } from '../document/model.ts'
import type { OriginalPhoto } from '../document/photo.ts'
import { count } from '../metrics.ts'
import { download } from '../document/export.ts'
import { Menu } from './Menu.tsx'

export function Export({
  doc,
  original,
  layer,
  run,
  ready,
  busy,
}: {
  doc: ImageDocument
  original?: OriginalPhoto
  layer?: Layer
  run: (format: string) => void
  ready: boolean
  busy: boolean
}) {
  return (
    <Menu title="Export" icon={<Download size={16} />} className="fit" side="export" showTitle>
      {busy && <p>Finish or cancel the current request to export your edits.</p>}
      <button disabled={busy} onClick={() => run('png')}>
        <FileImage />
        PNG{' '}
        <small>
          {doc.width} × {doc.height}
        </small>
      </button>
      {original && (
        <>
          <button onClick={() => { download(original.file, original.file.name); count('export') }}>
            <Download />
            Original <small>{original.width} × {original.height}</small>
          </button>
          <p>Original saves the untouched file. PNG includes your edits at the canvas size.</p>
        </>
      )}
      <button disabled={busy || !layer} onClick={() => run('layer')}>
        <Layers2 />
        Selected layer <small>PNG</small>
      </button>
      <button disabled={busy} onClick={() => run('zip')}>
        <FileArchive />
        Layered document <small>ZIP</small>
      </button>
      <button disabled={busy} onClick={() => run('svg')}>
        <FileCode />
        Editable SVG
      </button>
      <hr />
      <p>AI upscale · {ready ? 'Billed by Google' : 'Connect Google AI'}</p>
      <div className="upscale-options">
        {['2K', '4K', '8K'].map((size) => (
          <button key={size} disabled={busy} onClick={() => run(size)}>
            {size}
          </button>
        ))}
      </div>
    </Menu>
  )
}
