import { CircleHelp, X } from 'lucide-react'
import { useRef } from 'react'
import { Privacy, independence } from './AISettings.tsx'

export function Help() {
  const ref = useRef<HTMLDialogElement>(null)
  return <>
    <button className="icon help" title="Canvas controls" aria-label="Canvas controls" onClick={() => ref.current?.showModal()}>
      <CircleHelp size={20} />
    </button>
    <dialog className="help-dialog" ref={ref} aria-labelledby="help-title" onClick={e => {
      if (e.target === e.currentTarget) ref.current?.close()
    }}>
      <div className="sheet">
        <button className="icon dismiss" aria-label="Close controls" onClick={() => ref.current?.close()}><X size={18}/></button>
        <h2 id="help-title">Canvas controls</h2>
        <dl>
          <div><dt>Pan</dt><dd>Scroll or drag the background</dd></div>
          <div><dt>Zoom</dt><dd>Pinch or Ctrl / ⌘ + scroll</dd></div>
          <div><dt>Fit view</dt><dd>Click the zoom level or press 0</dd></div>
          <div><dt>Undo / redo</dt><dd>Ctrl / ⌘ + Z, add Shift to redo</dd></div>
          <div><dt>Compare</dt><dd>Hold the eye above the prompt</dd></div>
          <div><dt>Save layers</dt><dd>Export a layered ZIP</dd></div>
        </dl>
        <details>
          <summary>Layers and shortcuts</summary>
          <dl>
            <div><dt>Move</dt><dd>Select a layer, then drag it in flat view</dd></div>
            <div><dt>Resize</dt><dd>Drag a corner to scale or an edge to stretch</dd></div>
            <div><dt>Overlaps</dt><dd>Right-click to choose a layer</dd></div>
            <div><dt>Spacing</dt><dd>Click or drag the layers button</dd></div>
            <div><dt>Reorder</dt><dd>Click the layer number or press Shift + ↑ / ↓</dd></div>
            <div><dt>Remove</dt><dd>Backspace or Delete</dd></div>
            <div><dt>Deselect</dt><dd>Esc or click empty space</dd></div>
          </dl>
          <p>After a move, resize or reorder, deselect to review the AI relight cost. Cancel to keep your layout as is.</p>
        </details>
        <details>
          <summary>Brush and AI edits</summary>
          <p>Use <strong>+</strong> to add references or isolate an object. For a precise edit, brush over the area, then describe the change. Press Esc to exit the brush.</p>
          <p>To split a photo, type “separate into layers”. Google bills your project for AI requests.</p>
        </details>
        <details>
          <summary>Spatial edit</summary>
          <p>The sample includes a ready-made 3D scene. Other photos need paid scene analysis.</p>
          <p>Drag an object to move it or drag empty space to orbit. Choose <strong>Reframe</strong> to change the camera, then <strong>Set frame</strong>. Google charges for rendering.</p>
        </details>
        <Privacy />
        <footer>
          <a href="https://github.com/haelo-labs/image-canvas/blob/main/docs/guide.md" target="_blank" rel="noreferrer">Full guide</a>
          <a href="https://github.com/haelo-labs/image-canvas" target="_blank" rel="noreferrer">GitHub · MIT license</a>
          <p>Sample adapted from a <a href="https://unsplash.com/photos/cyclists-at-intersection-in-shanghai-sGOHl0FWMiA" target="_blank" rel="noreferrer">photo by Tyler Zhang on Unsplash</a>.</p>
          <p>By <a href="https://haelolabs.ai" target="_blank" rel="noreferrer">Haelō Labs</a>. {independence}</p>
        </footer>
      </div>
    </dialog>
  </>
}
