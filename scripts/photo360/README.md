# Single-photo volume experiment

This is an experimental reconstruction and inspection tool separate from the editor. It consumes predictions derived from **one ordinary photo**. No sample project, saved layer masks, object categories, calibrated camera, geodata or model weights are required. The geometry stage runs in Python. The inspection file runs in a browser. Neither makes network requests. There is no new generation route or change in the editor's default behavior.

## Inputs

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
