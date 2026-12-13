# Image Canvas guide

[Quick start](../README.md#try-it-locally) · [API key help](#api-key-troubleshooting) · [Controls](#canvas-controls) · [Spatial edit](#spatial-edit) · [Files](#import-images)

## Explore the sample

Choose **Try sample** to open *Last Light*. Its nine layers are ready to edit without an API key.

1. Select the red sail and drag it to the right, in front of the distant trees.
2. Click **8 / 9** above the prompt and choose **Send backward**. The trees now cover part of the sail.
3. Click **Expand 9 layers** and drag the sail’s diagonal grip down and left to bring it forward again. Collapse the stack to see the result.

![Last Light expanded into separate layers for the sky, sun, birds, mountains, lake, trees and sailboat](last-light.jpg)

Hold the eye button to compare with the original. Export a **layered ZIP** before leaving to keep your edits. History and attached references last only for the current session.

## API key troubleshooting

Follow [Use your own Gemini API key](../README.md#use-your-own-gemini-api-key) first. You can check the setup without generating an image.

| What you see | What to check |
| --- | --- |
| The send arrow says **Local mode** on hover | In the cloned folder, look for `image-canvas/.env.local` beside `package.json`. Check that the filename starts with a dot and has no `.txt` extension. On macOS, press **⌘ + Shift + .** in Finder to see hidden files. |
| You saved the key but still see **Local mode** | Use the exact name `GEMINI_API_KEY`. Stop the terminal process with **Ctrl+C**, then run `npm run dev` from the same folder and reopen the printed URL. |
| AI controls stay disabled in a downloaded copy | Use the local server at `localhost` or `127.0.0.1`. Opening an HTML file directly or serving the static build gives you local editing only. |
| The arrow says **Generate** or **Apply**, but the request fails | The server found a value. Check the key’s project, [billing](https://aistudio.google.com/docs/billing#setup-billing), quota and access to [Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3) and [Gemini 4 Neon](https://aistudio.google.com/docs/models/gemini-4-neon). The status check itself never calls a model. |

Use an [authorization key](https://aistudio.google.com/docs/api-key) restricted to the Gemini API. Keep it in `.env.local` or the server environment. Never prefix it with `VITE_`, paste it into the editor or include it in screenshots or issue reports. Keep the local server private. It has no user accounts or per-user budgets.

### What gets sent

Opening a file and previewing a drag or resize happen in your browser. With AI enabled, these actions can use your [paid project](https://aistudio.google.com/docs/pricing#gemini-nano-banana-3).

| Action | Request |
| --- | --- |
| Submit a prompt | Depending on the edit, the app can send the composition, selected artwork, layer names and positions, recent prompts, masks and references. References stay attached until you remove them or close the document. Each generated layer can be billed separately. |
| Deselect a moved or resized raster layer, or collapse a reordered stack | One 1K lighting request includes the full composition, a guide showing what moved, and the previous and new positions, sizes and stacking order. Shadows and reflections can change on other visible raster layers. The original textures and transparency stay intact. |
| Enter **Spatial edit** | Two parallel requests analyze the same preview for scene layout and depth. The unchanged scene is cached for the session. Moving objects and exploring the 3D view stay local until you render. |
| Choose **Done & render** | A move or camera change triggers planning followed by an image render. Removing a subject with the camera fixed skips planning. |
| Upscale a download | A flattened picture goes to the image model. Small sources can require an intermediate 2K step for an 8K download. |

**Stop** cancels the local request. Work already started can still be billed. The editor never retries automatically. If you see **Apply locally** or **Save ZIP** after a display failure, either option reuses the result without sending another request.

## Work with the canvas

- **Generate** — Describe the image and press Enter. Shift + Enter adds a line break. Ask for a transparent asset, a layered composition or an editable SVG. Include an aspect ratio such as `16:9` if you have one in mind. Use **+ → Add references** to attach up to eight images.
- **Separate** — Open a photo and type `separate into layers`. To extract one subject, use **+ → Point to isolate**, tap the subject and click the send arrow. Select a layer to split it further.
- **Direct an edit** — Select a layer and ask for a change such as `Make the sail cobalt blue`. Clear its name in the prompt bar to work on the entire picture. To add a movable object, ask for it “on its own layer”.
- **Paint a region** — Use the brush in the top-right controls, paint over the area and describe the edit. The editor preserves pixels outside the mark. Press Escape to leave the brush.
- **Edit locally** — With a selected layer, `move right 40px`, `resize 340x210` and `bring to front` work without a key. With a key, they use the same automatic lighting pass as a drag. Use **+** to add a shadow or change live SVG text, font and color. Try the [sample poster](../tests/fixtures/poster.svg).
- **Save** — Use the download icon for a composite PNG, the selected layer at native resolution, an SVG with live text and embedded raster artwork, or a ZIP that retains the layer stack. Upscaling a download leaves the document unchanged.

A photo stays on one layer by default when you paint, insert, remove or extend it. A reframe or a variation with a new aspect ratio creates a single image. Undo restores the previous layers. **Start fresh** asks for confirmation before discarding work.

## Spatial edit

Open an opaque image and choose **Spatial edit**. Neon estimates the camera, poses and physical relationships while Nano Banana 3 generates a depth map. The browser fits the clay shapes to the view and checks the depth and contact points. For an unchanged original JPEG or TIFF, a local lens estimate can help set perspective. Only the rendered preview goes to analysis. The scene is an estimate from one picture. Hidden surfaces and distances can differ from the original.

1. **Explore** — Drag empty space to orbit, Shift + drag to pan, and scroll or pinch to zoom. The preview shows the photo camera. Exploring leaves that camera fixed.
2. **Move a subject** — Drag it across its horizontal plane or select it from the object list. Use ← and → to move sideways and ↑ and ↓ for depth. Hold Shift for larger steps. At release, a subject can settle onto a nearby compatible surface. Hold Option or Alt at release or during an arrow step to keep its height. Select walls, floors and ceilings from the list before dragging. Backspace or Delete removes the subject. Undo restores it.
3. **Change the shot** — Choose **Reframe** to control the photo camera. Use the arrow keys for 1° steps or Shift + arrows for 5°. **Use 3D view** copies the current workspace angle. **Original** restores the starting camera. Choose **Set frame** to save the shot.
4. **Render** — Choose **Done & render**. With the camera fixed, the editor masks the old and new visible outlines and nearby shadow areas. If the entire edit is hidden, move the subject into view or reframe. A changed camera uses the current picture and the saved gray preview to generate a new 2K view. **Stop** returns to the 3D editor with your placements intact.

You can also type `Reframe the photo as if taken from the left edge` directly on the canvas. Check the background perspective as well as the subject. A generated view can differ from the guide.

## Canvas controls

The same navigation works at every layer spacing. Zoom is relative to the fitted view.

| Action | Mouse or trackpad | Keyboard with canvas focused |
| --- | --- | --- |
| Pan | Drag outside the selected object or scroll in either axis. Space + drag and middle-button drag always pan, even over a selection or grip. | |
| Zoom | Pinch or Ctrl / ⌘ + wheel around the pointer | + and − around the view center |
| Fit and recenter | Click the zoom percentage | 0 |
| Select | Click the topmost visible pixel in either view. Click empty space to clear. | ↑ or ↓ to step through layers, Esc to clear |
| Select through overlaps | Right-click for a temporary list at that pixel, or Alt / Option + click repeatedly to cycle | ↑ or ↓ in the list, Enter to choose, Esc to dismiss |
| Remove a layer | Select a layer and use the + menu. Keep at least one visible layer. | Backspace or Delete |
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

Drop one file anywhere on the page, click the empty canvas or use **+ → Open document**. A static SVG opens as individually selectable graphic and text elements. Photos open as a single layer. JPEG, PNG and WebP are recommended. The editor also recognizes GIF, BMP, ICO, AVIF, HEIC, HEIF, TIFF and JPEG XL when the browser can decode them. Animated files open as a still. For multiple layers, use a ZIP containing one `manifest.json` and PNG or WebP files. Inspect [the sample archive](../src/assets/last-light.zip) for a complete example.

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
- ZIP and SVG files have a 100 MiB input limit. ZIP documents support at most 48 layers, 8,192 pixels per side, 25 megapixels per image and 48 megapixels across native layer images. Enlarging a layer on the canvas does not increase its native pixel count. The manifest is limited to 2 MiB and extracted image data plus manifest to 128 MiB.

- Exported archives can add `generated`, a `shadow` with normalized light coordinates and strength, `light` with optional reference and current RGB samples and a base64-encoded square RGBA lighting field (64, 128 or 256 pixels per side), and an `svg` flag. When true, the vector source accompanies its bitmap as `<file>.svg`. Only the current state is saved. History, references and conversation context remain in memory.

## Development

| Command | Purpose |
| --- | --- |
| `npm test` | Run the Node tests. |
| `npm run build` | Type-check and create the production build. |
| `npm run preview` | Serve the build locally with the optional API. |
| `npm run portable` | Create the offline editor in `offline/`. Open `offline/index.html` in a browser. |

See the [technical notes](../CAPABILITIES.md) for request formats, limits, and live and simulated checks.

## Code map

- `src/document/model.ts` defines the document and the immutable `setLayerPosition(doc, id, { x, y, width, height, z })` operation. X and Y are whole document pixels at the placed bitmap’s top-left corner. Width and height are its placed dimensions, including transparent padding. Z is the zero-based index in the full back-to-front layer array, including hidden layers. Omit a field to preserve its value. The on-screen counter numbers visible planes starting at 1.
- The controller returned by `bindCanvas` supports `editor.position('boat', { x: 900, y: 570, z: 5 })`. It applies a single undoable edit to the active document, updates the composite, masks and spatial planes, and returns whether anything changed. Stacking order controls overlap. Placement and the resulting lighting correction share one undo step.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes and repaints the affected region during a drag. `selection.ts` handles picking and prospective order. `interactions.ts` routes input and keeps up to 100 edits in memory using shared source images.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.

- `src/ai/` handles structured intent, scene context, masks, request preparation and validation of returned artwork. `server/gemini.ts` builds requests for the supported models and filters responses.
- [Spatial reconstruction](spatial-reconstruction.md) in `src/spatial/` validates observations, fits editable meshes, saves the framing camera and prepares full-scene references or masked edits.
- `src/document/svg.ts`, `shadow.ts` and `export.ts` implement local graphics, anchored shadow rendering and serialization.
