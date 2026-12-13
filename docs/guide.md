# Image Canvas guide

[Quick start](../README.md#try-it-locally) · [API key help](#api-key-troubleshooting) · [Controls](#canvas-controls) · [Spatial edit](#spatial-edit) · [Files](#import-images)

## Explore the sample

Choose **Try sample** to open *Shanghai Crossing*. The [photograph by Tyler Zhang](https://unsplash.com/photos/cyclists-at-intersection-in-shanghai-sGOHl0FWMiA) is available under the [Unsplash License](https://unsplash.com/license). The sample uses photographic cutouts and AI-assisted fills for the street, distant riders and partially hidden bicycles. You can edit all 14 layers without an API key.

1. Select the cyclist in the white jacket. Drag him left until the two yellow bikes overlap.
2. Click **14 / 14** above the prompt and choose **Send backward**. The cyclist in the black jacket now appears in front.
3. Click **Expand 14 layers** and drag the white jacket’s diagonal grip down and left to bring it forward again. Collapse the stack. Choose **Cancel** if prompted to relight the scene and you want to keep the edit offline.
4. Choose **Spatial edit**. Move a cyclist, orbit around the intersection or choose **Reframe**. This hand-built scene has 20 selectable objects. The geometry approximates the photograph. Rendering a new photograph is a separate paid action. Opening an exported ZIP starts a fresh document without the prepared layout.

![Shanghai Crossing and the expanded stack of riders, street signs, traffic lights, tree, road and buildings](image-canvas.jpg)

Hold the eye button above the prompt to compare with the original. Export a **layered ZIP** before leaving to keep your edits. See [refresh recovery](#refresh-recovery) for what the browser can restore.

## API key troubleshooting

Follow [Use your own Gemini API key](../README.md#use-your-own-gemini-api-key) first. If an AI action opens the key dialog, choose **Connect**, then **Done** to see the estimated cost for that action. **Continue with AI** approves it. Closing either dialog cancels the request.

| What you see | What to check |
| --- | --- |
| The editor asks to connect | Open the key icon. Use a [Gemini API key](https://aistudio.google.com/docs/api-key) restricted to the Gemini API. Vertex AI service accounts, OAuth tokens and application default credentials use different authentication. |
| A key disappeared | Refreshing clears your key. Choose **Reconnect** in the recovery notice or use the key icon. Use **Disconnect** then **Connect** to change Google projects. |
| Connection is unavailable | Open the static build over HTTPS or run `npm run dev` on localhost. A portable file supports offline edits only. Check that the browser allows connections to `generativelanguage.googleapis.com`. |
| Validation or generation fails | Check the key’s restrictions, [billing](https://aistudio.google.com/docs/billing#setup-billing), quota and access to [Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3) and [Gemini 4 Neon](https://aistudio.google.com/docs/models/gemini-4-neon). Successful model lookups cannot guarantee a particular generation will run. |
| You want to use a private local server | Follow the [loopback instructions](deployment.md#local-development-and-self-hosting). Only the explicit `npm run dev:local` mode uses `GEMINI_API_KEY`. |

Never paste a key into a prompt, commit it, prefix it with `VITE_` or share it in screenshots or issue reports. Avoid exporting network traces. If a key is exposed, revoke it in Google AI Studio.

### What gets sent

Opening a file, moving layers and collapsing a stack happen in your browser. The following actions can use your [paid project](https://aistudio.google.com/docs/pricing#gemini-nano-banana-3).

| Action | Request |
| --- | --- |
| Submit a prompt | Depending on the edit, the app can send the composition, a close-up of the area to change, selected artwork, layer names and positions, recent prompts, masks and references. References stay attached until you remove them or close the document. Each generated layer can be billed separately. |
| Approve **Relight and recompose?** after deselecting a changed layer or collapsing the stack | One 1K lighting request includes the full composition, a guide showing what moved, and the previous and new positions, sizes and stacking order. Shadows and reflections can change on other visible raster layers. The original textures and transparency stay intact. |
| Confirm **Build a 3D scene** for a new image | Two parallel requests analyze the same preview for scene layout and depth. The unchanged scene is cached for the session. Moving objects and exploring the 3D view stay local until you render. |
| Choose **Done & render** | A move or camera change sends the photo and two views showing the original and requested layouts for planning. Rendering uses the photo and a placement guide. It can also include a mask, a partial projection into the new view and close-ups of faces or lettering, even with both checks off. Removing a subject with the camera fixed skips planning. |
| Upscale a download | A flattened picture goes to the image model. Small sources can require an intermediate 2K step for an 8K download. |

Each spatial confirmation has its own optional check, off by default. Enabling one adds a paid analysis and can increase reasoning costs.

- **Double-check the 3D scene** compares the photo, the fitted scene and selected close-ups. The browser checks any proposed corrections against visible edges before changing the fit.
- **Check framing and fine details** compares the photo, the requested layout and the result, with close-ups when available. It can flag issues such as a changed face, missing lettering or a camera angle that looks too similar. You keep the result. The check never regenerates the image.

**Stop** cancels the local request. Work already started can still be billed. The editor never retries automatically. If you see **Apply locally** or **Save ZIP** after a display failure, either option reuses the result without sending another request.

## Work with the canvas

- **Generate** — Describe the image and press Enter. Shift + Enter adds a line break. Ask for a transparent asset, a layered composition or an editable SVG. Include an aspect ratio such as `16:9` if you have one in mind. Use **+ → Add references** to attach up to eight images.
- **Separate** — Open a photo and type `separate into layers`. To extract one subject, use **+ → Point to isolate**, tap the subject and click the send arrow. Select a layer to split it further. The editor can reuse visible source pixels where the new layers line up. Move the subject to inspect the generated background behind it.
- **Direct an edit** — Select a layer and ask for a change such as `Make the sail cobalt blue`. Clear its name in the prompt bar to work on the entire picture. To add a movable object, ask for it “on its own layer”.
- **Retouch a detail** — Try `Remove the jacket draped over the traveler’s arm`. When the planner can locate a single change, the editor blends the patch into the current artwork and keeps pixels outside the patch. The estimated area can be too wide or miss part of the subject. Use the brush when the boundary matters.
- **Change the light** — Try `Change only the lighting to sunset`. The editor can apply the new light to existing texture where details still line up. Separate lighting from changes to clothing, materials or text to help preserve earlier edits. Zoom in to check faces and lettering.
- **Paint a region** — Choose the brush above the prompt, paint over the area and describe the edit. The editor preserves pixels outside the mark. Press Escape to leave the brush.
- **Edit locally** — With a selected layer, `move right 40px`, `resize 340x210` and `bring to front` work without a key. Deselecting a changed layer offers an optional paid AI relight. Declining keeps the new placement. Use **+** to add a shadow or change live SVG text, font and color. Try the [sample poster](../tests/fixtures/poster.svg).
- **Save** — Use the download icon for a composite PNG, the selected layer at native resolution, an SVG with live text and embedded raster artwork, or a ZIP that retains the layer stack. Upscaling a download leaves the document unchanged.

A photo stays on one layer by default when you paint, insert, remove or extend it. A reframe or a variation with a new aspect ratio creates a single image. Undo restores the previous layers. **Start fresh** asks for confirmation before discarding work.

## Spatial edit

Open an opaque image and choose **Spatial edit**. For a new scene, connect and approve the analysis. Neon estimates the camera, poses and physical relationships while Nano Banana 3 generates a depth map. The browser checks the clay shapes against visible edges, layer outlines, depth and contact points. Lens information in an unchanged JPEG or TIFF can help set perspective locally. The initial requests use a preview. The [optional checks](#what-gets-sent) can send additional views and crops.

One picture leaves distances and hidden surfaces uncertain. Large viewpoint changes can expose areas the camera never captured. Check the preview for overlap, foot placement and scale before you render.

1. **Explore** — Drag empty space to orbit, Shift + drag to pan, and scroll or pinch to zoom. The preview shows the photo camera. Exploring leaves that camera fixed.
2. **Move a subject** — Drag it across its horizontal plane or select it from the object list. Use ← and → to move sideways and ↑ and ↓ for depth. Hold Shift for larger steps. At release, a subject can settle onto a nearby compatible surface. Hold Option or Alt at release or during an arrow step to keep its height. Select walls, floors and ceilings from the list before dragging. Backspace or Delete removes the subject. Undo restores it.
3. **Change the shot** — Choose **Reframe** to control the photo camera. Use the arrow keys for 1° steps or Shift + arrows for 5°. **Use 3D view** copies the current workspace angle. **Original** restores the starting camera. Choose **Set frame** to save the shot.
4. **Render** — Choose **Done & render**. With the camera fixed, the editor masks the old and new visible outlines and nearby shadow areas. If the entire edit is hidden, move the subject into view or reframe. A changed camera uses the current picture and the saved gray preview to request a new 2K view. **Stop** returns to the 3D editor with your placements intact.

If the AI plan misses or changes an edit, Image Canvas pauses before generating the photo. Choose **Render from 3D** to use the camera and placements in your preview. This skips a second planning request. Google still bills for the image and any optional check. Changing the scene starts a new plan the next time you render.

You can also type `Reframe the photo as if taken from the left edge` directly on the canvas. This uses your words and the current picture. To specify a camera position and subject placement together, use **Spatial edit** and **Set frame**. Check the background perspective as well as the subject. Even a result with no warnings can differ from the guide.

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

## Refresh recovery

While an image is open, the browser saves an encrypted recovery copy. Refreshing the same tab restores your last completed save, including the original file, editable layers, applied edits, selection, brush marks, prompt, references and up to 20 steps each of undo and redo. Source files are never overwritten.

- **Your Google API key is never saved.** Refreshing clears it. Choose **Reconnect** to enter it again. The editor never resubmits interrupted AI requests.
- **Start fresh** clears the project, history, drafts and recovery copy, and disconnects your key. Opening a replacement removes the previous recovery copy once the new image opens.
- **Export a layered ZIP before closing the tab.** The recovery copy is temporary. A new tab starts empty. Private browsing, limited storage, very large files or clearing browser data can prevent recovery.
- **Finish 3D edits before reloading.** The photo and applied results are recoverable. The 3D preview, unrendered moves and analysis data stay in memory. The browser may warn before leaving if a save or request is in progress, work is unsaved or recovery is unavailable.

## Import images

Drop one file anywhere on the page, click the empty canvas or use **+ → Open document**. A static SVG opens as individually selectable graphic and text elements. Photos open as a single layer. JPEG, PNG and WebP are recommended. The editor also recognizes GIF, BMP, ICO, AVIF, HEIC, HEIF, TIFF and JPEG XL when the browser can decode them. Animated files open as a still. For multiple layers, use a ZIP containing one `manifest.json` and PNG or WebP files. Inspect [the sample archive](../src/assets/shanghai.zip) for a complete example.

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

- Exported archives can add `generated`, a `shadow` with normalized light coordinates and strength, `light` with optional reference and current RGB samples and a base64-encoded square RGBA lighting field (64, 128 or 256 pixels per side), and an `svg` flag. When true, the vector source accompanies its bitmap as `<file>.svg`. The ZIP contains the current layers. History, references and conversation context stay out of exported archives.

## Development

| Command | Purpose |
| --- | --- |
| `npm test` | Run the Node tests. |
| `npm run build` | Type-check and create the production build. |
| `npm run preview` | Serve the production build locally with browser-based Google access. |
| `npm run portable` | Create the offline editor in `offline/`. Open `offline/index.html` in a browser. |

See [deployment and privacy](deployment.md) for hosting and the [technical notes](../CAPABILITIES.md) for request formats, limits, and live and simulated checks.

## Code map

- `src/document/model.ts` defines the document and the immutable `setLayerPosition(doc, id, { x, y, width, height, z })` operation. X and Y are whole document pixels at the placed bitmap’s top-left corner. Width and height are its placed dimensions, including transparent padding. Z is the zero-based index in the full back-to-front layer array, including hidden layers. Omit a field to preserve its value. The on-screen counter numbers visible planes starting at 1.
- The controller returned by `bindCanvas` supports `editor.position('boat', { x: 900, y: 570, z: 5 })`. It applies a single undoable edit to the active document, updates the composite, masks and spatial planes, and returns whether anything changed. Stacking order controls overlap. The placement and any approved AI lighting correction share one undo step.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes and repaints the affected region during a drag. `selection.ts` handles picking and prospective order. `interactions.ts` routes input and keeps up to 100 edits in memory using shared source images.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.

- `src/ai/` handles structured intent, scene context, masks, request preparation and validation of returned artwork. `server/google.ts` builds and filters requests for the supported models. `src/ai/connection.ts` calls Google in the browser. `server/gemini.ts` is the optional development transport.
- [Spatial V3](spatial-v3.md) in `src/spatial/` validates observations, fits editable meshes, saves the framing camera and prepares full-scene references or masked edits.
- `src/document/svg.ts`, `shadow.ts` and `export.ts` implement local graphics, anchored shadow rendering and serialization.
