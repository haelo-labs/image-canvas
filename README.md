# Image Canvas

A spatial image editor built with React and TypeScript. Move and resize artwork in a flat composition, open the stack to inspect individual planes, or use the floating composer to generate and edit scenes. The local canvas works without an account. Optional image operations use Google’s Gemini Developer API.

**Validation status** — A live 1K still life was generated, analyzed and separated into two layers through the local API. Local editing, archive and SVG round trips, request construction, error handling and simulated response workflows have also been tested. See the [capability report](CAPABILITIES.md) for the results and remaining live checks.

## Run locally

Use Node.js 22.18+ and npm in the project root.

```sh
npm ci
npm run dev
```

Open the loopback URL printed by Vite. Run `npm test` for the Node test suite. Run `npm run build` for a type-checked production build and `npm run preview` to serve it locally with the same optional API. Serving `dist/` as static files provides local editing only.

For a standalone copy, run `npm run portable` and open `offline/index.html` in a modern browser. It embeds the sample, artwork, application and fonts. The file URL never enables AI.

## Enable AI

1. Create a [Google AI Studio API key](https://aistudio.google.com/apikey) for a project with [paid Gemini API billing](https://ai.google.dev/gemini-api/docs/billing). Use an authorization key restricted to the Generative Language API. Confirm access to [Gemini Nano Banana 3](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3) and, for Auto, [Gemini 4 Neon](https://ai.google.dev/gemini-api/docs/models/gemini-4-neon).
2. In the repository root, create a private `.env.local` with the following entry. Substitute the actual key locally. The repository ignores this file. You can also supply the same variable through the server environment.

   ```dotenv
   GEMINI_API_KEY=replace_with_your_key
   ```

3. Restart `npm run dev` or `npm run preview` and open the local HTTP address. The settings menu reports whether the server has a key. Only an actual request can establish access, quota and billing. Never prefix a secret with `VITE_`.
4. To check image access independently of Neon, choose **Creation settings → Operation → Image** on an empty canvas, leave **1K** selected and submit one prompt. This is a paid request. **Auto** uses Neon for planning and can then issue a Nano Banana 3 request. Explicit image operations skip Neon. There is no model fallback.

The server sends requests to fixed Google model endpoints. It accepts matching local HTTP origins and loopback connections only, with one active request per server. Keep it on your own machine. This is a local development and preview service, without public authentication or per-user budgets. Do not expose it through a public proxy.

Local files stay on the device until you request AI or enable automatic refinement. Calls can include the current composite, target artwork, before image, document and layer names, placement, recent prompts, inferred context, marks and attached references. References stay attached across edits until removed or the document closes. AI requests can be billed even if cancelled. Each generated plate can incur a separate image charge. Review [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and your project quota first.

## Use the composer

- **Create** — Type a description and press Enter. Shift + Enter inserts a line break. Creation settings include aspect ratio, working resolution, a transparent asset, a layered composition and editable SVG. Use **+ → Add references** to supply up to eight images without replacing the document. Click a thumbnail to remove it.
- **Separate** — Open a photo, then ask for layers. For deliberate control, choose **Separate layers** and describe just the elements to extract, or submit with an empty prompt for a general split. On a flat image, choose **Scene → Point to isolate**, tap the subject and press **Isolate**. The resulting stack expands. Select an existing layer before separating it further.
- **Direct an edit** — Click a layer to target it. The composer shows its name. Use the target menu to return to **Entire scene**. Request a material, palette, lighting change or variation. Choose **Insert object** to add an independent asset or **Replace object** for a selected plate. Removing an independent layer reveals what is underneath. Describe the removal in a flat photo to request generative repair.
- **Work precisely** — Choose **Paint a strict region** to paint, erase and size a mask. A transparent patch preserves pixels outside the mark. **Sketch a scene guide** gives the model visual context and permits a soft margin. **Keep silhouette** uses the alpha of a selected cutout for appearance changes. Press Escape to leave the region tools.
- **Refine a placement** — Enable **Auto-refine moves** in settings to send a paid 1K request after a significant raster move, resize or reorder. Changes appear immediately. **Cancel** keeps the manual placement. **Compare** and **Show after** step through the same history as undo and redo. **Revert** keeps the earlier version. A new edit while comparing starts a new history branch.
- **Edit locally** — With a selected layer, commands such as `move right 40px`, `resize 340x210`, `bring to front` and `send backward` work without AI. Click the target menu to remove a layer, adjust a dynamic graphic shadow, or change live SVG text, font and color. The [poster fixture](tests/fixtures/poster.svg) is a small editable example.
- **Export** — Use the download icon for a composite PNG, the selected layer at native resolution, a layered ZIP or an SVG with live text and embedded raster artwork. ZIP is the preferred working format. Paid **2K**, **4K** and **8K** exports use direct upsampling and leave the editing document unchanged.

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

Edits live in memory until you close, replace or reload the document. Source files are never overwritten.

## Import images

Drop one file anywhere on the page, click the empty canvas or use **+ → Open document**. A static SVG opens as individually selectable graphic and text elements. Photos open as a single layer. JPEG, PNG and WebP are recommended. The editor also recognizes GIF, BMP, ICO, AVIF, HEIC, HEIF, TIFF and JPEG XL when the browser can decode them. Animated files open as a still. For multiple layers, use a ZIP containing one `manifest.json` and PNG or WebP files. Inspect [the sample archive](src/assets/last-light.zip) for a complete example.

### Large photos

Open the original file directly. Photo and reference imports have no fixed source file size or pixel cutoff. Available memory and browser image decoders still set practical limits. Opening an image and preparing references happen locally.

The editor keeps full resolution up to 25 megapixels and 8,192 pixels per side. Larger photos open as a proportional working copy. A smaller copy may be used if the browser cannot allocate the canvas. References are scaled separately to a maximum long edge of 1,280 pixels.

**Export → Original** downloads the untouched source file, including its original metadata, while the photo is open. The PNG export includes edits at the displayed canvas dimensions. Layered ZIPs store the working layers only. Keep the source file separately if you need it later.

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

- Give each layer a unique string `id`, a `name`, a `file`, and its placed `width` and `height`. They must match the decoded image unless separate native `sourceWidth` and `sourceHeight` values are supplied. All dimensions are positive integers.
- Integer offsets `x` and `y` start at the upper-left corner and default to zero. Content outside the document is clipped. Opacity ranges from 0 to 1 and defaults to 1. Visibility defaults to true.
- Hidden and fully transparent layers stay in the document. Only planes containing visible pixels participate in navigation. The compositor uses normal source-over blending.
- ZIP and SVG files have a 100 MiB input limit. ZIP documents support at most 48 layers, 8,192 pixels per side, 25 megapixels per image and 48 megapixels across layers. The manifest is limited to 128 KiB and extracted image data plus manifest to 128 MiB.

- Exported archives can add `generated`, a `shadow` with normalized light coordinates and strength, and an `svg` flag. When true, the vector source accompanies its bitmap as `<file>.svg`. Only the current state is saved. History, references and conversation context remain in memory.

## Code map

- `src/document/model.ts` defines the document and the immutable `setLayerPosition(doc, id, { x, y, width, height, z })` operation. X and Y are whole document pixels at the placed bitmap’s top-left corner. Width and height are its placed dimensions, including transparent padding. Z is the zero-based index in the full back-to-front layer array, including hidden layers. Omit a field to preserve its value. The on-screen counter numbers visible planes starting at 1.
- The controller returned by `bindCanvas` supports `editor.position('boat', { x: 900, y: 570, z: 5 })`. It applies a single undoable edit to the active document, updates the composite, masks and spatial planes, and returns whether anything changed. Stacking order controls overlap. Placement geometry remains independent from optional AI adaptation.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes and repaints the affected region during a drag. `selection.ts` handles picking and prospective order. `interactions.ts` routes input and keeps up to 100 edits in memory using shared source images.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.

- `src/ai/` handles structured intent, scene context, masks, request preparation and validation of returned artwork. `server/gemini.ts` builds allowlisted Google API requests and filters responses.
- `src/document/svg.ts`, `shadow.ts` and `export.ts` implement local graphics, anchored shadow rendering and serialization.

## License

Image Canvas is available under the [MIT License](LICENSE).
