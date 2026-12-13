import { Privacy } from './AISettings.tsx'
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
        <p>Photos open as a single layer. Large photos use a local working copy. Export → Original saves the untouched file while the document is open.</p>
        <dl>
          <div><dt>Pan</dt><dd>Scroll, drag the background or Space + drag</dd></div>
          <div><dt>Zoom</dt><dd>Pinch or Ctrl / ⌘ + wheel</dd></div>
          <div><dt>Fit view</dt><dd>Click the zoom percentage or press 0</dd></div>
          <div><dt>Select</dt><dd>Click an object</dd></div>
          <div><dt>Move</dt><dd>Drag a selected object in flat view. Hold Shift after starting to lock one axis.</dd></div>
          <div><dt>Resize</dt><dd>Drag a corner to keep proportions or an edge to stretch. Shift reverses this. Alt / Option resizes from the center.</dd></div>
          <div><dt>Remove</dt><dd>Backspace or Delete on a selected layer or 3D object. Keep one visible layer.</dd></div>
          <div><dt>Overlaps</dt><dd>Right-click or Alt / Option + click</dd></div>
          <div><dt>Layer spacing</dt><dd>Shift + drag left or right, or Shift + scroll</dd></div>
          <div><dt>Explore depth</dt><dd>Alt / Option + scroll while expanded</dd></div>
          <div><dt>Reorder</dt><dd>Click the layer number or drag the expanded grip ↙ forward or ↗ back</dd></div>
          <div><dt>Undo / redo</dt><dd>Ctrl / ⌘ + Z, add Shift to redo</dd></div>
        </dl>
        <p>Click the layers label above the prompt to expand or collapse. Drag the label for precise spacing.</p>
        <p>Last Light includes a prepared 3D scene. For other pictures, Spatial edit sends a smaller copy of your picture to the AI service for scene analysis. The gray models approximate objects and hidden surfaces. Drag objects to move them, drag empty space to orbit, Shift + drag to pan, and scroll to zoom.</p>
        <p>Choose <strong>Reframe</strong> to adjust the photo camera. Drag to orbit or use the arrow keys for 1° steps and Shift + arrows for 5°. The gray models show the framing. Rendering uses the full picture. Choose <strong>Use 3D view</strong> to copy your workspace angle or <strong>Original</strong> to reset it, then <strong>Set frame</strong>.</p>
        <p>Done &amp; render returns to the canvas to apply your changes. You can also type “Reframe the photo from the left edge” in the canvas. Reframing changes the viewpoint for the entire picture and renders one layer. Undo restores the previous layers.</p>
        <p>Use ← and → for spacing, ↑ and ↓ to select, and Shift + ↑ or ↓ to reorder. Esc cancels a drag or clears selection.</p>
        <p>Use the top-right brush to paint the area to edit. Press Escape to exit. Use + to attach references, isolate an object or edit selected SVG text.</p>
        <p>Describe what you want in the prompt, including any format, aspect ratio or size. You can ask for separate layers, a transparent asset or an editable SVG.</p>
        <p>Deselect after moving or resizing, or collapse the stack after reordering. The highlight shows what moved. Lighting is estimated locally. Choose AI relight for a paid lighting pass. Hold Show original to compare.</p>
        <Privacy />
        <p>Image Canvas by Haelō Labs · MIT license · <a href="https://github.com/haelo-labs/image-canvas" target="_blank" rel="noreferrer">Source on GitHub</a></p>
        <p>Undo to compare the previous version and redo to restore. Export a layered ZIP before choosing Start fresh or opening another document.</p>
      </div>
    </dialog>
  </>
}
