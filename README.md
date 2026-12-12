# Image Canvas

A local React and TypeScript editor for exploring layered images. Drag a composition apart, move a layer through the stack, then close it to see the new composite.

## Run

Use Node.js 22.18+ and npm. From the project root, run

```sh
npm ci
npm run dev
```

Open the URL Vite prints. For a production build, run `npm run build` and serve `dist/` or run `npm run preview`. For a standalone copy, run `npm run portable` and open `offline/index.html` in a modern browser. That file embeds the sample, artwork, code and fonts.

Run `npm test` to check archive handling, document edits, perspective, picking, zoom and drag calculations.

## Try it

Choose **Try sample** to open *Last Light*, a 1920 × 1200 landscape with nine layers. Click the red sail in the flat image. Drag anywhere on the image to pan, then press **0** to recenter. Drag **Expand 9 layers** to the left until the planes separate. Drag the small diagonal grip on the sail up and right from position 8 to 6. Release and click **Collapse layers**. The lake now covers the hull. Right-click where the hull was to select the sail again, or reopen the sample to restore the original.

## Canvas controls

The same navigation works at every layer spacing. Zoom is relative to the fitted view.

| Action | Mouse or trackpad | Keyboard with canvas focused |
| --- | --- | --- |
| Pan | Drag anywhere on the artwork or background, or scroll in either axis. Space + drag and middle-button drag also pan over the grip. | |
| Zoom | Pinch or Ctrl / ⌘ + wheel around the pointer | + and − around the view center |
| Fit and recenter | Click the zoom percentage | 0 |
| Select | Click the topmost visible pixel in either view. Click empty space to clear. | ↑ or ↓ to step through layers, Esc to clear |
| Select through overlaps | Right-click for a temporary list at that pixel, or Alt / Option + click repeatedly to cycle | ↑ or ↓ in the list, Enter to choose, Esc to dismiss |
| Adjust separation | Shift + drag left to expand or right to collapse. Shift + scroll or drag the layers label above the prompt for continuous adjustment. Click the label to toggle. | ← or → for steps, Shift + ← or → for full expansion or collapse |
| Explore depth | Alt / Option + scroll while expanded. Reverse to return. | 0 also resets depth |
| Change stacking order | In the expanded view, drag the selected layer’s grip down-left to bring it forward or up-right to send it back. Release to commit, Esc to cancel. | Shift + ↑ or ↓ in either view, or arrow keys on the focused grip |

On touchscreens, tap to select, drag to pan, and use two fingers to pinch and pan together. Drag the layers label for spacing and the selected plane’s grip to reorder.

Ordinary drags and scrolling always navigate, so diagonal trackpad movement cannot accidentally open the stack. A modifier or the existing layers label makes spacing deliberate. Only a grip drag or an explicit keyboard command edits the stack. The drag previews the order until release, and a second touch or loss of focus cancels the preview.

Both views use the original layers’ alpha masks and projected bounds to pick pixels from front to back. Transparent areas let clicks through. Selection follows the layer’s ID when spacing or stacking order changes. Reordering rebuilds the flat composite and leaves each layer’s x and y coordinates intact.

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

- `src/document/model.ts` defines the document and its immutable reorder operation. An image provider can supply a decoded `ImageDocument<ImageBitmap>` without going through a ZIP.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes. `selection.ts` handles picking and prospective order. `interactions.ts` routes pointer, wheel, pinch and keyboard input. Only a committed reorder changes the document.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.
