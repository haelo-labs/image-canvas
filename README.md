# Image Canvas

A local React and TypeScript editor for layered images. Position and resize objects in the flat composition, separate the planes and move objects through the stack.

## Run

Use Node.js 22.18+ and npm. From the project root, run

```sh
npm ci
npm run dev
```

Open the URL Vite prints. For a production build, run `npm run build` and serve `dist/` or run `npm run preview`. For a standalone copy, run `npm run portable` and open `offline/index.html` in a modern browser. That file embeds the sample, artwork, code and fonts.

Run `npm test` to check archive handling, document edits, perspective, picking, zoom and drag calculations.

## Try it

Choose **Try sample** to open *Last Light*, a 1920 × 1200 landscape with nine layers. Click the red sail, then drag it to the right in front of the distant trees. Click **8 / 9** above the prompt and choose **Send backward**. The trees now cover part of the sail. Click **Expand 9 layers** and drag the sail’s diagonal grip down and left to bring it forward again. Collapse the stack to see the result.

## Canvas controls

The same navigation works at every layer spacing. Zoom is relative to the fitted view.

| Action | Mouse or trackpad | Keyboard with canvas focused |
| --- | --- | --- |
| Pan | Drag outside the selected object or scroll in either axis. Space + drag and middle-button drag always pan, even over a selection or grip. | |
| Zoom | Pinch or Ctrl / ⌘ + wheel around the pointer | + and − around the view center |
| Fit and recenter | Click the zoom percentage | 0 |
| Select | Click the topmost visible pixel in either view. Click empty space to clear. | ↑ or ↓ to step through layers, Esc to clear |
| Select through overlaps | Right-click for a temporary list at that pixel, or Alt / Option + click repeatedly to cycle | ↑ or ↓ in the list, Enter to choose, Esc to dismiss |
| Move in X and Y | Select a layer in flat view, then drag its pixels. Hold Shift **after starting** the drag to lock the dominant axis. | Esc cancels the drag |
| Resize | In flat view, drag a circular corner handle to scale proportionally, or an edge midpoint to stretch one dimension. Shift swaps these behaviors. Alt / Option resizes around the center. | Esc cancels the drag |
| Adjust separation | Shift + drag left to expand or right to collapse. Shift + scroll or drag the layers label above the prompt for continuous adjustment. Click the label to toggle. | ← or → for steps, Shift + ← or → for full expansion or collapse |
| Explore depth | Alt / Option + scroll while expanded. Reverse to return. | 0 also resets depth |
| Change stacking order (Z) | Click the selected layer’s number to move one step or all the way to the front or back. In the expanded view, drag the grip down-left to bring it forward or up-right to send it back. | Shift + ↑ or ↓ in either view, or arrow keys on the focused grip |
| Undo or redo | Each released drag or menu action is one edit. View changes stay independent. | Ctrl / ⌘ + Z to undo, Ctrl / ⌘ + Shift + Z to redo |

On touchscreens, tap to select, drag the selected object to move it and use two fingers to pinch and pan together. Drag the layers label for spacing and the selected plane’s grip to reorder.

The first click selects an object so a casual drag over an unselected image still pans. The app decides what a drag does at press time. Shift held before pressing on the artwork adjusts spacing. Shift held during a move constrains that move. A second touch, Esc or loss of focus cancels a preview. A single image filling the document keeps drag-to-pan. After resizing it, drag the selected image to reposition it.

The circles follow the artwork’s bounds, excluding transparent padding. They stay the same size on screen and some hide when space is tight. Zoom in to expose all eight. During a resize, the hint shows the artwork’s dimensions in document pixels. Each resize uses the original bitmap and counts as one undoable edit. Expand the stack to change depth with the separate diagonal grip.

Both views use alpha masks and projected bounds to pick pixels from front to back. Transparent areas let clicks through. A selected object stays draggable through an overlap, even after moving behind an opaque layer. A click without dragging picks the frontmost visible object. The grabbed pixel stays inside the document. Parts extending past its edges are clipped and reappear when moved back.

Edits live in memory until you close, replace or reload the document. Source files are never overwritten. The prompt accepts text, but generation and automatic layer extraction are disabled. Files are decoded locally and the prompt is never submitted.

## Import images

Drop one file anywhere on the page, click the empty canvas or use **+**. A PNG, JPEG or WebP opens as one layer. To open multiple layers, use a ZIP containing one `manifest.json` and PNG or WebP files. Inspect [the sample archive](src/assets/last-light.zip) for a complete example.

### Manifest version 1

The manifest declares the document size in pixels. Layers are listed **back to front**. File paths are case-sensitive and relative to the manifest. The archive may contain one enclosing folder. Use static images with transparency where needed.

```json
{
  "version": 1,
  "name": "Sunrise",
  "width": 1600,
  "height": 1000,
  "layers": [
    {
      "id": "sky",
      "name": "Sky",
      "file": "layers/sky.webp",
      "width": 1600,
      "height": 1000
    },
    {
      "id": "sun",
      "name": "Sun",
      "file": "layers/sun.png",
      "width": 320,
      "height": 320,
      "x": 820,
      "y": 120,
      "opacity": 0.9,
      "visible": true
    }
  ]
}
```

- Give each layer a unique string `id`, a `name`, a `file`, and the actual decoded `width` and `height`. All dimensions are positive integers.
- Integer offsets `x` and `y` start at the upper-left corner and default to zero. Content outside the document is clipped. Opacity ranges from 0 to 1 and defaults to 1. Visibility defaults to true.
- Hidden and fully transparent layers stay in the document. Only planes containing visible pixels participate in navigation. The compositor uses normal source-over blending.
- The importer accepts files up to 100 MiB, at most 48 layers, 8,192 pixels per side, 24 megapixels per image and 48 megapixels across layers. The manifest is limited to 128 KiB and extracted image data plus manifest to 128 MiB.

## Code map

- `src/document/model.ts` defines the document and the immutable `setLayerPosition(doc, id, { x, y, width, height, z })` operation. X and Y are whole document pixels at the placed bitmap’s top-left corner. Width and height are its placed dimensions, including transparent padding. Z is the zero-based index in the full back-to-front layer array, including hidden layers. Omit a field to preserve its value. The on-screen counter numbers visible planes starting at 1.
- The controller returned by `bindCanvas` supports `editor.position('boat', { x: 900, y: 570, z: 5 })`. It applies a single undoable edit to the active document, updates the composite, masks and spatial planes, and returns whether anything changed. Depth affects occlusion. Scale, perspective within the source image and lighting stay unchanged.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes and repaints the affected region during a drag. `selection.ts` handles picking and prospective order. `interactions.ts` routes input and keeps up to 100 edits in memory using shared source images.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.

## License

Image Canvas is available under the [MIT License](LICENSE).
