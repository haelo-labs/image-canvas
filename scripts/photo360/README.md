# Single-photo volume experiment

In private local mode, **Spatial edit** reconstructs a 360° mesh from one flattened photo. Gemini generates visual predictions and Python builds the geometry locally. The editor imports the resulting GLB as editable subjects and a fixed environment. The original spatial workflow remains available under **Scene**.

## Run in Image Canvas

Use Node.js 22.18 or newer, Python 3.12 and a WebGL 2 browser. From the repository root on macOS or Linux, install the native dependencies in a virtual environment outside the served directory.

```sh
npm ci
python3.12 -m venv ../canvas-walk-env
../canvas-walk-env/bin/python -m pip install -r scripts/photo360/requirements.txt
PHOTO360_PYTHON="$PWD/../canvas-walk-env/bin/python" npm run dev:local
```

Set `GEMINI_API_KEY` in the ignored `.env.local` file for new predictions. You can also save the absolute `PHOTO360_PYTHON` path and an optional `PHOTO360_CACHE` path outside the repository in `.env.private.local`. Restart the server after changing them. Use this mode only on a trusted device over loopback. Keep the environment files private. Ordinary development, static, Sites and portable builds use the standard scene.

1. Import a photo or choose **Try sample**, then open **Spatial edit**. Only the visible composite goes to the mesh pipeline. Saved layer masks and the prepared Shanghai layout are independent of this reconstruction.
2. The browser checks the SHA-256 digest of the flattened JPEG. A cached scene opens directly. If all predictions are present, the server can rebuild it locally. Otherwise, check the number of paid requests shown before clicking **Build 360° mesh**. A fresh checkout contains no predictions, including for the bundled sample.
3. Drag an object to move it. Use the arrow keys to adjust its placement, Backspace to remove it and the history controls to undo or redo edits. The photo camera stays locked as you explore. **Reframe → Use 3D view → Set frame** applies your current viewpoint to the photo camera.
4. **Export GLB** saves the current object placements. Removed subjects disappear from the scene graph but their mesh data stays in the file. The export excludes the photo camera edit. The cache keeps the original build. Layered ZIP exports do not contain meshes.
5. **Scene → Rebuild locally** runs the native solver without remote requests. **Scene → Standard scene** returns to the original workflow, including the bundled 20-object Shanghai scene. Undo pending edits before switching.

| Spatial edit control | Effect |
| --- | --- |
| Step inside or X | Move to a standing viewpoint among the subjects. |
| Walk or V | Enter first person at the current position. Drag to look, use WASD to move, Q/E to change height and Shift to move faster. |
| Orbit or O | Return to editing. Drag empty space to orbit and scroll to zoom. |
| Viewpoint | Orbit the whole group or the selected subject at a preset angle. |
| Isolate or I | Hide or restore the rest of the scene in the workspace. |
| 1 through 5 | Texture, geometry, wireframe, normals and depth. |
| Space, R | Hold to compare the original photo or press R to reset the workspace camera. |

### Cost and storage

Private Spatial edit uses the server key without a key or billing dialog. Starting an uncached build and choosing **Done & render** are paid actions. The latter runs the existing image rendering pipeline using the edited scene and photo camera. **Review render** adds a paid check. Exploring a cached mesh, changing the framing and exporting GLB files require no Google requests.

Each approved build makes at most one high-reasoning Gemini request per missing step, in order. It estimates object outlines, generates four angles per group in a single sheet, estimates surface normals and generates a surrounding panorama. The two maps use 2K output and the other two images use 4K. The server sends a metadata-stripped JPEG and, only for the subject sheet, cutouts derived from the image. No API key goes into the browser or the Python worker. Generation stops on error. Stopping a build cancels local work and future requests. Google may charge for a request already sent.

The separate disk cache defaults to `~/.cache/image-canvas/photo360/v1/<digest>/`. It holds the working photo, completed predictions, intermediate images and the scene in plain files. Limit access to the cache directory. It persists across restarts and **Start fresh**. To clear a scene, stop the server and remove its digest folder. A different browser encoder, crop or edit can yield a new digest. Pay attention to the request count before starting a build. A local rebuild cannot switch to paid generation if files disappear.

The local server serves only `scene.json` and `scene.glb` through a temporary same-origin path. New builds include compact subject masks from the original instance prediction. Spatial edit uses these masks alongside mesh projections to cover the source and destination of moved subjects. Older meshes still open with projected coverage alone. Choose **Rebuild locally** to add the masks when the four predictions are still cached.

To run the native tests without an API key, use the same virtual environment.

```sh
../canvas-walk-env/bin/python -B -m unittest discover -s scripts/photo360
```

## Offline inputs and standalone viewer

Use a Python 3.12 environment with the packages in [requirements.txt](requirements.txt) and the repository's existing Node dependencies. Use a separate output directory for each experiment. All raster files must be oriented upright before processing.

The experiment uses four Gemini predictions. Each can be cached and reused. The two aligned maps must have the same photo framing, aspect ratio and pixel dimensions as each other. The reconstruction resizes the photograph to match them.

| File | Meaning |
| --- | --- |
| instances.png | Flat RGB [instance labels](instances.txt) on black ground and sky. Each separate item has a different solid color. |
| normals.png | [Camera-space unit normals](normals.txt), with X right, Y up, Z facing the camera. Encode RGB as 127.5 times (1−X, 1+Y, 1+Z). |
| world.png | Generated 360° × 180° equirectangular image centered on the source view with nearby subjects removed. See [world.txt](world.txt). |
| views.png | Generated [subject sheet](views.txt) on a solid color. Each row is a subject. Columns are left profile, front, right profile and back. |

The geometry stage never sends a request. To build the ordered cutouts for the last prediction, the following example starts in the repository root with the Python environment active. The guide step writes references.png and views-prompt.txt in the output directory. It chooses a red, green or blue background that minimizes color conflicts across the cutouts. Both the original photograph and that guide condition the multi-view prediction. Keep the same grouping and ordering across the two steps. Aim for a sheet aspect ratio of four columns to the requested row count. The decoder checks the actual screen color at the edges of the sheet.

```sh
python3 scripts/photo360/build.py --photo photo.jpg --instances instances.png --output output --guide-only
```

With the four predictions cached, build the binary glTF and the self-contained WebGL viewer.

```sh
python3 scripts/photo360/build.py --photo photo.jpg --instances instances.png --normals normals.png --world world.png --views views.png --output output
node scripts/photo360/viewer/build.mjs output
python3 scripts/photo360/test_geometry.py
```

Open output/inspect.html directly. It embeds the GLB and the source preview. Treat it as sensitive whenever the photo is private. The viewer controls are as follows.

| Input | Effect |
| --- | --- |
| Inside or X | Position the eye near the foreground group. |
| Drag, WASD, Q and E | Look around, walk and move vertically. Hold Shift to speed up. |
| Orbit or O | Rotate around the group or a subject. Zoom with the wheel. |
| Subject menu, I | Choose and isolate a subject. |
| Keys 1 through 4 | Texture, geometry, wireframe and normals. |
| F, Space, R | Toggle full viewport, hold to see the source, reset camera. |

## Assumptions

The default configuration favors standing subjects and attached supports on a common ground plane. The fitter ranks candidate groups by visible area, penalizes clipping and keeps up to six. Use --count for a different maximum, keeping the same setting when rebuilding. Initial camera height is 1.55 m. The assumed focal length and horizon are 1.15 and 0.47 in image-height units and can be changed with --focal and --horizon. Monocular coordinates do not establish metric scale. The fitter estimates yaw, scale and position against the observed silhouettes and colors. Similar, confidently aligned subjects supply a weak orientation prior when a later mask is incomplete.

Opposing silhouettes constrain width and depth. Cross sections combine the observed extents with a Poisson thickness estimate and transverse branch offsets. A bounded repair can join nearby fragments. Marching cubes extracts a closed surface, then projection weights select and blend the four views. Visible regions receive a second adjustment from the source pixels and normal gradients. The mesh contains vertex colors. The ground, estimated facade and distant panoramic shell carry textures. The viewer uses unlit source colors, with estimated contact shadows and an alternate neutral material.

The generated views contain invented detail. Mismatched poses, subjects matching the screen color, multiple objects per cell, large occlusions, wide-angle lenses, missing floors and scenes without distinct subjects can fail. The algorithm can join adjacent elements and lose holes or fine structures. A rider and its support form one assembly. Motion is unrestricted and can go beyond the finite scene. The far panorama does not reconstruct the unseen world as independent objects. A closed surface only establishes a property of the mesh, never the truth of the inferred shape.
