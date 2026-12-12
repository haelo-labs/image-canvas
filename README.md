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

1. Create an [AI Studio API key](https://aistudio.google.com/apikey) for a project with [paid Gemini API billing](https://ai.google.dev/gemini-api/docs/billing). Use an authorization key restricted to the Generative Language API. Confirm access to [Gemini Nano Banana 3](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3) and [Gemini 4 Neon](https://ai.google.dev/gemini-api/docs/models/gemini-4-neon).
2. In the repository root, create a private `.env.local` with the following entry. Substitute the actual key locally. The repository ignores this file. You can also supply the same variable through the server environment.

   ```dotenv
   GEMINI_API_KEY=replace_with_your_key
   ```

3. Restart `npm run dev` or `npm run preview` and open the local HTTP address. Hover over the up arrow in the prompt bar to check whether the server has a key. Only an actual request can establish access, quota and billing. Never prefix a secret with `VITE_`.
4. Type your request directly. Most prompts use Neon for planning. All image generation and editing uses Nano Banana 3 with high reasoning. Direct upscale uses the same model in image-only mode. A plain `separate into layers` request on a photo goes straight to the image model. Each generated layer can be billed separately. There is no model fallback or automatic retry.

The server sends requests to fixed Google model endpoints. It accepts matching local HTTP origins and loopback connections only, with one active editor job per server. Keep it on your own machine. This is a local development and preview service, without public authentication or per-user budgets. Do not expose it through a public proxy.

Opening a file and previewing a drag or resize are local. With a key configured, deselecting a changed raster layer or collapsing a reordered stack automatically sends a preview of the visible composition and a mask for a billable lighting render. Submitting an AI prompt, entering Spatial edit or requesting an AI upscale can send images to the AI service. Calls can include the current composite, target artwork, document and layer names, placement, recent prompts, inferred context, marks and attached references. References stay attached across edits until removed or the document closes. AI requests can be billed even if cancelled. Each generated plate can incur a separate image charge. Review [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and your project quota first.

## Spatial edit

Open an opaque picture and select **Spatial edit** in the top bar. The editor sends the server one preview of the visible picture, up to 2,048 px on its longest side. The server starts **two billable requests in parallel** on that preview. Gemini 4 Neon estimates the camera, focus distance, object positions, silhouettes, poses and shared architectural directions. Neon uses medium reasoning for this step. Nano Banana 3 produces a 1K depth map with high reasoning. Reopening the same unchanged document in this session reuses the result.

The editor checks the map against the scene layout before refining object positions and terrain. Hover over **Estimated 3D** to check whether the map was used. If it fails, is unusable or takes over 60 seconds, editing can continue with the Neon layout. The layout has a 90-second deadline. Cancel stops both requests. Neither request retries automatically. Generating the final picture is a separate action.

Three.js turns the returned descriptions into editable gray meshes. The browser uses lighter geometry during motion and higher detail when the view settles. There is no local inference model to download. A single view leaves some distances, alignments and hidden surfaces uncertain. Dense geometry makes curves smoother, but the result still depends on the estimates.

- Drag empty space to orbit, Shift + drag or use the hand to pan, and scroll or pinch to zoom. Reset view returns to the overview.
- Drag a subject across its horizontal plane. Use the object list to select obscured subjects. The left and right arrow keys move sideways, and the up and down arrows move in depth. Hold Shift for larger steps. Undo and redo work within the scene.
- Select a subject and press **Backspace** or **Delete** to remove it. You can also use the trash button. The 3D preview updates immediately. Undo restores the subject.
- Click or tap the small preview to check the composition. Its expand icon appears on hover or keyboard focus. By default the original camera stays fixed while you explore. Choose **Reframe** to orbit, pan and zoom the photo camera. The arrows rotate it by 1° per press, or 5° with Shift. The angle readout measures orbit from the original view. **Use 3D view** starts from the current workspace angle, cropped to the photo’s aspect ratio. **Original** restores the initial camera. Choose **Set frame** to lock the shot or **Cancel** to keep the previous one.
- **Done & render** starts the render on the main canvas. Stop returns to the 3D workspace with your edits intact. A move or a changed camera starts one billable Neon planning request before image generation. Neon compares the photo, original gray view and edited gray view with the saved camera and object coordinates. It describes the viewpoint, identifies the subjects and describes their destinations relative to landmarks. If the plan omits an edit or takes over 45 seconds, the editor keeps the placements and skips image generation. Deletion alone with a fixed camera skips planning.
- **Fixed camera** moves and removals use a shared image, mask and placement guide up to 2,048 px per side. The editor names the changes, shows their destinations in the guide, removes padding and applies the result only around the affected areas. A flat photo stays on one layer. Layered images keep the repair as a patch unless a layer or memory limit requires merging.
- **Reframe** shows the scene through the photo camera. After planning a changed frame, the app sends one 2K image request with the visible composition first and a clean gray reference from the saved camera second. The prompt describes the camera and names any moves or deletions. The reference includes the final positions and omits the grid and selection. Nano Banana 3 handles every aspect ratio. A sideways camera move includes a request to change background perspective even when the camera keeps pointing in the same direction. The generated view can differ from the guide, especially where new surfaces become visible. Undo restores the previous layer stack.
- You can also type “Reframe the photo as if taken from the left edge” in the canvas. A clear camera request sends your words directly with a copy of the current picture, even when a layer is selected. No 3D analysis is required. If the background appears unchanged, you can compare the returned photo and revert it.
- While in Spatial edit, moving, removing, framing and undoing changes work locally. Leaving with unrendered changes asks for confirmation. Scene analysis stays in memory for the unchanged document version.

## Use the composer

While a request runs, the submitted text floats below the progress message and the composer locks. The moving gradient covers the whole image for generation and scene changes, or the visible part of a targeted layer. Stop cancels the request and restores the draft.

- **Create** — Type a description and press Enter or click the up arrow. Shift + Enter inserts a line break. Ask for a transparent asset, a layered composition or an editable SVG directly. The editor picks a working resolution from the image and task. Include a size or aspect such as `1K` or `16:9` in the prompt if needed. Use **+ → Add references** to supply up to eight images. Click a thumbnail to remove it.
- **Separate** — Open a photo and type `separate into layers`, describe individual objects to extract, or use **+ → Point to isolate**, tap the subject and click the up arrow. The resulting stack expands. Select an existing layer before separating it further.
- **Direct an edit** — Click a layer to target it. Clear its name in the prompt bar to work on the entire scene. Describe the change, such as `insert a vase`, `replace the background` or `keep the silhouette and make this brass`. Requesting a whole-scene variation with a new aspect ratio creates a single image. Undo restores the previous layers.
- **Paint a region** — Click the brush in the top-right controls, paint over the area to change and describe the edit. The editor preserves pixels outside the mark. Press Escape or click the brush again to exit.
- **Keep a photo flat** — Painting, object insertion, removal and edge extension keep a single raster layer by default. To add a movable object, ask for it “on its own layer”. Undo restores the previous image.
- **Move an object** — Drag or resize a layer, then deselect it. After reordering layers in the expanded stack, collapse the stack. With AI enabled, one Nano Banana 3 request covers all visible raster layers moved in that batch. The editor sends a preview up to 1,024 px across its longest edge and a mask that excludes foreground obstructions. It transfers the lighting changes to the original layers, preserving detail and transparency. The editor calculates cast shadows locally and preserves manual shadows. If AI is offline or fails, the local lighting estimate remains available. Undo restores the previous placement and lighting together.
- **Compare** — After editing, press and hold the eye in the top bar to see the image as opened or first generated. Release to return to the edit. With the button focused, hold Space or Enter.
- **Edit locally** — With a selected layer, commands such as `move right 40px`, `resize 340x210` and `bring to front` work offline. These exact commands without references skip planning. They trigger the same automatic lighting pass as a drag when you finish the placement. Use **+** to remove a layer, add a dynamic graphic shadow or change live SVG text, font and color. The [poster fixture](tests/fixtures/poster.svg) is a small editable example.
- **Recover a result** — If the editor cannot display a validated result, **Apply locally** and **Save ZIP** reuse it without generating again. The result stays in memory until you apply, dismiss or supersede it, or leave the session. A regular **Retry** can send a new paid request.
- **Export** — Use the download icon for a composite PNG, the selected layer at native resolution, a layered ZIP or an SVG with live text and embedded raster artwork. ZIP is the preferred working format. Paid **2K**, **4K** and **8K** exports use direct upsampling and leave the editing document unchanged.

**Start fresh** returns to the opening screen. When you have edited or generated an image, the app asks before clearing it or replacing it with another file. Choose **Keep editing** or press Escape to go back. Export a copy first to keep your work after leaving.

## Try it

Use the offline build to try the sample without sending a lighting request. Choose **Try sample** to open *Last Light*, a 1920 × 1200 landscape with nine layers. Click the red sail, then drag it to the right in front of the distant trees. Click **8 / 9** above the prompt and choose **Send backward**. The trees now cover part of the sail. Click **Expand 9 layers** and drag the sail’s diagonal grip down and left to bring it forward again. Collapse the stack to see the result.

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
- ZIP and SVG files have a 100 MiB input limit. ZIP documents support at most 48 layers, 8,192 pixels per side, 25 megapixels per image and 48 megapixels across native layer images. Enlarging a layer on the canvas does not increase its native pixel count. The manifest is limited to 128 KiB and extracted image data plus manifest to 128 MiB.

- Exported archives can add `generated`, a `shadow` with normalized light coordinates and strength, `light` with optional reference and current RGB samples and a base64-encoded 64 × 64 RGBA lighting field, and an `svg` flag. When true, the vector source accompanies its bitmap as `<file>.svg`. Only the current state is saved. History, references and conversation context remain in memory.

## Code map

- `src/document/model.ts` defines the document and the immutable `setLayerPosition(doc, id, { x, y, width, height, z })` operation. X and Y are whole document pixels at the placed bitmap’s top-left corner. Width and height are its placed dimensions, including transparent padding. Z is the zero-based index in the full back-to-front layer array, including hidden layers. Omit a field to preserve its value. The on-screen counter numbers visible planes starting at 1.
- The controller returned by `bindCanvas` supports `editor.position('boat', { x: 900, y: 570, z: 5 })`. It applies a single undoable edit to the active document, updates the composite, masks and spatial planes, and returns whether anything changed. Stacking order controls overlap. Placement and the resulting lighting correction share one undo step.
- `src/document/manifest.ts` and `import.ts` validate and decode input. `composite.ts` draws a full-resolution flat image and derives cropped textures with alpha masks.
- `src/canvas/camera.ts` projects parallel planes into the viewport. The same transform drives CSS rendering, inverse hit testing and depth dragging.
- `src/canvas/renderer.ts` animates the planes and repaints the affected region during a drag. `selection.ts` handles picking and prospective order. `interactions.ts` routes input and keeps up to 100 edits in memory using shared source images.
- `src/App.tsx` and `src/ui/` provide the drop target, prompt and controls. The app respects reduced-motion preferences.

- `src/ai/` handles structured intent, scene context, masks, request preparation and validation of returned artwork. `server/gemini.ts` builds allowlisted Google API requests and filters responses.
- `src/spatial/` validates the estimated scene, builds editable solids, saves the framing camera and prepares full-scene references or masked edits.
- `src/document/svg.ts`, `shadow.ts` and `export.ts` implement local graphics, anchored shadow rendering and serialization.

## License

Image Canvas is available under the [MIT License](LICENSE).
