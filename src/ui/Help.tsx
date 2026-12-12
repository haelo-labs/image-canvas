import { CircleHelp, X } from 'lucide-react'
import { useRef } from 'react'

export function Help() {
  const ref = useRef<HTMLDialogElement>(null)
  return <>
    <button className="icon help" title="Canvas controls" aria-label="Canvas controls" onClick={() => ref.current?.showModal()}>
      <CircleHelp size={20} />
    </button>
    <dialog ref={ref} aria-labelledby="help-title" onClick={e => {
      if (e.target === e.currentTarget) ref.current?.close()
    }}>
      <div className="sheet">
        <button className="icon dismiss" aria-label="Close controls" onClick={() => ref.current?.close()}><X size={18}/></button>
        <h2 id="help-title">Canvas controls</h2>
        <p>Open a layered ZIP or try the sample to explore depth. PNG, JPEG and WebP files open as a single layer.</p>
        <dl>
          <div><dt>Open or collapse</dt><dd>Drag left or right</dd></div>
          <div><dt>Explore depth</dt><dd>Scroll in the open stack</dd></div>
          <div><dt>Select a layer</dt><dd>Click its visible pixels</dd></div>
          <div><dt>Bring forward</dt><dd>Drag selection down-left</dd></div>
          <div><dt>Send backward</dt><dd>Drag selection up-right</dd></div>
          <div><dt>Zoom</dt><dd>Pinch or Alt + scroll</dd></div>
          <div><dt>Pan</dt><dd>Space + drag</dd></div>
          <div><dt>Fit view</dt><dd>0</dd></div>
        </dl>
        <p>Use ← and → to open or close, ↑ and ↓ to select, and Shift + ↑ or ↓ to reorder. Press Esc to deselect.</p>
        <p>Edits last until you replace or close the image. Generation is coming soon.</p>
      </div>
    </dialog>
  </>
}
