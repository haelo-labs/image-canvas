# Spatial reconstruction V2

This document records the V2 baseline. See [Spatial edit V3](spatial-v3.md) for the current pipeline, optional checks and live photo test.

[Editor controls](guide.md#spatial-edit) · [Benchmark](#geometric-benchmark) · [Try a new photo](#try-a-new-photo) · [Files](#files)

**Validation on 13 December 2026** used deterministic observations, simulated depth and local browser sessions. No live inference, paid retries, external photo transfers or changes to the promotional project were made. Accuracy on a new photograph and the quality of the final generated pixels remain unverified.

## How a photograph becomes an editable scene

1. **Measure the camera.** Before decoding, read at most 512 KiB of a JPEG or TIFF. Inspect only numeric focal length, 35 mm equivalent, orientation and image dimensions. Ignore GPS and maker notes. A weakly keyed prior applies only to the same full-frame, single, unmodified bitmap. A mismatch in oriented dimensions discards it. Physical millimetres alone cannot determine field of view. Combine a plausible equivalent focal length with image estimates and, when supported, an orthogonal vanishing-point pair. Fix the lens before fitting objects. Missing evidence retains the legacy off-axis camera.
2. **Collect observations.** Gemini 4 Neon and Nano Banana 3 receive the same opaque preview concurrently. The JSON describes up to 24 editable objects, 8 with up to 12 point or line observations, and 32 relations. Each object can contain 12 parts with at most 48 instances including repeats and mirrors. The parser bounds counts, profiles, numeric ranges and IDs, ignores unusable optional data and rejects excessive or unusable scenes. Ambiguous IDs cannot create links. Older observations remain usable. Model output is data only.
3. **Fit actual meshes.** A proxy contains local vertices, triangle indices, semantic anchors and finite supports. Project through the Three.js camera matrix and clip crossing triangles at the depth planes. At the current extremal vertices, each observed image edge defines a plane through the eye. Solve for two displacements parallel to the image, uniform horizontal footprint scale and vertical scale. The solver freezes optical depth and yaw, limits changes to human proportions, uses a robust loss and accepts improving steps for up to 12 iterations. Crops impose one-sided limits. Hidden edges and inferred landmarks contribute no equality. Slabs separate apparent depth from physical thickness. A sufficiently isolated matching layer silhouette can further adjust the shape.
4. **Compare visible surfaces.** A CPU raster pass produces perspective-correct depth, the nearest object ID and per-pixel membership bits for all 24 silhouettes. Decode the prompted map onto a grid with a 384 px maximum side. Reject incompatible framing, noise, inconsistent range and likely registration errors. Compare radial and axial hypotheses after removing per-object scale. Compare the observed depth with exposed mesh material, accounting for foreground coverage, thin structures and torso features. Preserve the source projection during range corrections. The editor remains usable with only the structured observations.
5. **Solve connected objects.** Resolve shared headings and openings. Use confidence-weighted, iteratively reweighted least squares with priors, bounded steps and a maximum of 120 variables. Residuals include image features, visible depth, finite contacts, aligned centers, connected edges, attachments, containment and depth order. Contact with an infinite extension of a tabletop is insufficient. A group of explicit ground contacts supplies its own reference. Reject cycles, implausible supports and excessive projection or surface evidence loss. Interleaved depth samples validate the joint solve. Contradictions can preserve the entire preceding fit. Rejected links are excluded from snapping and planning.
6. **Build the clay scene.** Architectural profiles share foundations, tier heights, overhangs, roof curvature, entrances, rail openings and landings. Poses use measured joints or bounded presets. Wheel radii use final world dimensions. The library covers furniture, room surfaces, openings, vegetation and custom solids including extruded profiles and surfaces of revolution. Reliable irregular surfaces use unprojected depth, a discontinuity test and inferred backs. Terrain adjusts a continuous ridged solid along camera rays only when depth agreement improves. Deformed terrain retains the base and the hidden slope through foreground occlusions.
7. **Edit and render.** Keep validated source measurements, fitted objects and the undoable placements and framing separate. The unchanged document caches one completed analysis. No provisional scene is exposed, so late depth cannot overwrite edits. Geometry loads on demand. Dragging uses the workspace camera, a bounded mapping near the horizon and cached frustum constraints for the saved photo. Check support transitions on release or an arrow step. Alt or Option bypasses settling. A decorative floor or wall is selectable through the list. The original, saved and freely navigable cameras remain independent.

### Coordinate conventions

World units are estimated metres. Y points up. The original eye is at the origin looking toward negative Z before pitch and roll. A building's origin is at the nearest footprint extent, other ordinary origins are bottom centers. Use generated anchors for contacts. Image points are fractions of width and height from top left. The model transmits thousandths, boxes in top, left, bottom, right order, angles in degrees and depths in centimetres. The field stores positive optical-axis metres. Internal angles are radians. Focal length is relative to image height. The legacy framing field `horizon` holds the vertical principal point after calibration. The physical horizon can differ under tilt. Positive optical pitch looks down, positive roll tilts the image clockwise.

### Photographic output and cost

| Action | Requests and behavior |
| --- | --- |
| First analysis | One medium-reasoning Neon scene request and one 1K Nano Banana 3 depth request in parallel. The optional map has a 60 s deadline. |
| Reopen an unchanged document, select, orbit, drag, undo or save framing | Local only. No automatic refinement, segmentation or per-object calls. |
| Remove only, fixed camera | One masked render when visible. |
| Move, fixed camera | One Neon plan followed by one masked render. The local mask joins vacated and occupied silhouettes, expands edges and contact shadows, then protects unchanged foreground occluders. Local clipping preserves unrelated pixels even if the response changes the whole image. |
| Reframe, including combined edits | One Neon plan and one full-photo 2K image request. The plan includes view parameters, visible and projected boxes, facing, depth, occluders, stationary links and stable edit IDs. The exact saved target guide is reused. Missing actions prevent the image request. |

Request counts are unchanged. Extra structured output can raise token costs and delay layout completion. Inference latency is driven by the slower analysis request plus local work. No live token, price or wall-time estimates were measured. In private loopback mode, development diagnostics log stage times, geometry counts, projection error, constraint counts and available token totals. For an optional linear estimate, set the server process variables `CANVAS_NEON_INPUT_PER_M`, `CANVAS_NEON_OUTPUT_PER_M`, `CANVAS_IMAGE_INPUT_PER_M` and `CANVAS_IMAGE_OUTPUT_PER_M` to your per-million rates before starting Vite. Each pair is optional. The estimate treats output and thinking tokens alike and excludes any other fees. Logs omit prompts, photos, object names and keys.

## Geometric benchmark

`npm run benchmark:spatial` runs the production refinement on 15 deterministic fixtures. To compare a previous engine, provide `SPATIAL_BASELINE` pointing to an extracted checkout with the same physical Three.js installation. The reported run used an archive of `e497946` and a shared node_modules directory. The optional handoff test reads `SPATIAL_HANDOFF` or the Spatial Handoff directory under Desktop/Image Canvas Launch. It skips when the material is unavailable. Neither source is part of the production bundle.

The harness first projects known objects. It supplies rounded wire observations and optional quantized RGB depth to reconstruction. Ground-truth vertices, held-out anchors and the second camera are reserved for scoring. The second view translates the eye sideways by 27% of focus distance, raises it by 9%, changes focal length and shifts the principal point. Mesh-edge error is mean absolute deviation of four unclamped edges at 720 px image height. Silhouette IoU is intersection over union of depth-tested **visible** object masks. Empty masks on both sides are omitted. The truth uses the same procedural family as the V2 decoder, so these results measure recovery given compatible observations. Independent raycasts, direct vertex projection and the separate handoff provide additional checks.

| Synthetic set | Engine | Source edge px | Source IoU | Second edge px | Second IoU |
| --- | --- | ---: | ---: | ---: | ---: |
| 9 controlled scenes, 13 subjects | Previous | 13.185 | 80.21% | 14.115 | 79.92% |
| Same | V2 | 0.228 | 99.62% | 0.217 | 99.58% |
| 12 comparable scenes, 18 subjects | Previous | 14.681 | 78.88% | 14.653 | 77.64% |
| Same | V2 | 0.765 | 98.86% | 0.648 | 98.83% |
| All 15 scenes, 29 subjects | V2 initialization | 15.359 | 76.01% | 14.924 | 75.78% |
| Same | V2 refined | 0.556 | 98.91% | 0.488 | 98.76% |
| Four handoff subjects, 540 × 720 | Recorded baseline | 15.430 | — | 16.125 | — |
| Same | V2 with handoff observations | 0.00034 | — | 0.556 | — |

The old parser lacks the room, seated-chair and two-landing configurations. It also ignores lathe and capsule parts on the sculpture in the comparable group. All comparative rows use identical observations within each group. The all-scene initialization is a V2 ablation. The handoff baseline is recorded in its analysis files. The handoff's separate experimental fitter measured 0.0018 and 0.545 px. V2 preserved all four requested +0.01 X movements exactly.

Across all clean fixtures, withheld landmark error fell from 22.12 to 0.95 px and mean contact error from 13.08 to 0.026 cm. The finite landing gap fell from 44.39 cm to below 0.001 cm. Parallel-axis error was zero. There were no reversed front IDs in 166,202 comparable overlapping pixels across both cameras and no newly detected box intersections over 2 cm on all axes. That overlap test is a broad-phase warning, without a guarantee of mesh clearance. The cropped tree still had 7.89 px of edge error and 91.12% IoU.

### Failure cases

| Controlled change | Source IoU | Second IoU |
| --- | ---: | ---: |
| Depth −10% / +10%, no map | 98.91% / 98.91% | 60.65% / 64.58% |
| Same with registered synthetic depth | 98.92% / 98.91% | 98.13% / 98.20% |
| Common 15° heading error | 84.94% | 81.67% |
| Missing camera evidence | 96.72% | 94.47% |
| Lower 20% and associated landmarks hidden | 76.59% | 70.86% |
| Every shape replaced by a box | 68.77% | 69.25% |
| Invalid depth, or contradictory links | 98.91% | 98.76% |

A correct first view cannot identify scale or depth. The synthetic depth map is an intentionally well-registered observation. A generated map can be shifted, smooth out openings, confuse reflected surfaces or have the wrong scale. A shared unbiased heading corrected opposing 15° deviations in the street test. A common bias remained. Thin rails, articulation, large crops and unseen sides remain difficult. No general foreground segmentation, automatic calibration of lens distortion or guarantee of photographic identity is implied.

## Performance and visual checks

Measurements on arm64 with Node 24.14.0 and local Chromium are indicative single-run values, excluding network, decoding of the source file and model work.

| Measurement | Result |
| --- | --- |
| Mean local fit, no depth / synthetic depth | 7.8 ms / 16.5 ms |
| Mean display mesh construction, 15 clean scenes | 34.2 ms |
| Largest proxy position and index buffers in that set | 1,075,368 bytes per scene combined |
| Mean / maximum per-object proxy-to-idle edge drift | 0.071 / 0.430 px |
| Chromium, 13-subject simulated layout on the original photo | 31.8 ms fit, 14.4 ms solve, 223.9 ms mesh generation, 44 meshes, 1,792,874 triangles |
| Chromium room / vehicle, fit plus solve and mesh creation | 15.1 ms / 12.5 ms |
| Chromium ridge with synthetic depth | 3.8 ms fit, 15.4 ms depth, 9.9 ms surface, 15,904 triangles |

The triangle allocator favors visible structure, caps detailed figures and checks actual upgrade cost against about two million visible triangles. A geometry-only pass over the separate 15-object handoff yielded 127,468 proxy and 1,851,900 idle triangles. Two people used 854,308 triangles (46.1%, compared with 57.7% in the lower-detail film). A 24-person stress scene reached 1,947,768 idle triangles. The warmed 336 × 448 visibility pass was about 7.5 ms for a nine-object fixture and 38 ms for 24 figures. Pathological overlapping parts reached about 420 ms. Fitting and mesh construction remain synchronous and can briefly block on dense inputs. Pointer movement swaps existing levels of detail. It does not rebuild the scene or run the CPU visibility pass. The small camera preview still uses the existing canvas capture path.

The original photograph was opened locally with a simulated layout derived from handoff projections and added synthetic links. Two subjects outside the frame were excluded. The previous parser ignored the platform. This visual fixture is separate from the four-subject numeric regression. The clay reproduction improves the stair opening, platform and figure scale. Roof widths, spire and traveler position remain visibly different from the photograph. Browser review led to fixes for cropped tree volume, disconnected shadows, wheel shape, horizon drags and gaps in depth-derived hills. The unrelated room, vehicle and mountain views use synthetic inputs. Mocked render failure preserved edits, and a separate simulated full-frame response exercised local clipping.

### Experiments and next checks

The historical implementation at `4a26df7` informed depth-discontinuity filtering, unprojection and a local source-pixel lookup. The new experiment checks both cameras' object IDs, depth agreement, foldovers, magnification and missing areas. A fully confident 384 × 288 two-plane simulation with a 0.16 m horizontal shift covered 93.44% at about 5.75 ms warm median. Development builds report coverage for eligible reframes. Source textures remain disabled in production. Coverage alone cannot establish that the generated depth is accurate enough to copy photographic pixels.

[Microsoft MoGe](https://github.com/microsoft/MoGe#-pretrained-models) lists metric MoGe-2 variants with normals from 35M to 331M parameters. Numerical depth, intrinsics and validity masks could replace palette decoding. First compare the smallest model against aligned, consented multi-view photographs, including cold start, memory, registration, held-out silhouette and contact errors on target hardware. No weights, inference runtime, GPU service or extra dependency were installed. The current request path stays unchanged.

## Try a new photo

1. For a cost-free trial, start `npm run dev` and open `/tests/workflow.html` on the printed local URL. Generate its fixture scene and enter **Spatial edit**. This page uses simulated responses. For a real trial, follow the [API key setup](../README.md#use-your-own-gemini-api-key) and use only a photo you are authorized to share. The built-in sample opens a prepared scene for free. Confirming a new analysis sends a preview and can incur charges.
2. Try a room with a chair and table, a street with a vehicle and people, and a landscape with a cropped foreground. Include a rotated camera JPEG and a generated or cropped image. A second photo from a nearby viewpoint is useful as a reference. Keep it out of the input.
3. Inspect **Photo view** before moving anything. Compare the horizon, roof tips, feet, wheels and relative sizes. Orbit the workspace, inspect support gaps and confirm the preview stays fixed. Use the object list to inspect hidden subjects.
4. Drag a cropped subject a few pixels. Try a step onto a nearby compatible surface, then repeat holding Option or Alt at release. Check arrow directions, removal, undo and redo. Watch foreground objects where silhouettes overlap.
5. Choose **Reframe**, try a 10–15° change and select **Set frame**. Orbit the workspace again. Compare visible sides, parallax and occlusion against the reserved view. Try **Original** as well.
6. If authorized to generate, render a fixed-camera move and a reframe separately. Check both footprints, background preservation, clothing, shadows and viewpoint. Undo on the canvas to recover the original stack. Record model latency and disagreements separately from local geometry metrics.

## Verification

`npm test` passed 160 tests including the handoff on this machine. `npm run build` and `npm run portable` succeeded. All 82 checks in `/tests/browser.html?large` passed. The portable HTML opened its nine-layer sample over file access with no network calls. AI controls remained disabled. The main UI received only local simulated responses during the comparison.

## Files

The following paths are relative to the project root. Generated builds and local review captures are excluded.

| Directory | Modified | Added |
| --- | --- | --- |
| `.` | [`CAPABILITIES.md`](../CAPABILITIES.md), [`package.json`](../package.json) | — |
| `docs` | [`guide.md`](../docs/guide.md) | [`spatial-reconstruction.md`](../docs/spatial-reconstruction.md) |
| `server` | [`gemini.ts`](../server/gemini.ts) | — |
| `src` | [`App.tsx`](../src/App.tsx) | — |
| `src/ai` | [`edit.ts`](../src/ai/edit.ts) | — |
| `src/document` | [`photo.ts`](../src/document/photo.ts) | [`optics.ts`](../src/document/optics.ts) |
| `src/spatial` | [`depth.ts`](../src/spatial/depth.ts), [`geometry.ts`](../src/spatial/geometry.ts), [`instructions.ts`](../src/spatial/instructions.ts), [`model.ts`](../src/spatial/model.ts), [`render.ts`](../src/spatial/render.ts), [`viewport.ts`](../src/spatial/viewport.ts) | [`architecture.ts`](../src/spatial/architecture.ts), [`cache.ts`](../src/spatial/cache.ts), [`calibration.ts`](../src/spatial/calibration.ts), [`components.ts`](../src/spatial/components.ts), [`constraints.ts`](../src/spatial/constraints.ts), [`depthCalibration.ts`](../src/spatial/depthCalibration.ts), [`depthSurface.ts`](../src/spatial/depthSurface.ts), [`evidence.ts`](../src/spatial/evidence.ts), [`figure.ts`](../src/spatial/figure.ts), [`fit.ts`](../src/spatial/fit.ts), [`interior.ts`](../src/spatial/interior.ts), [`least-squares.ts`](../src/spatial/least-squares.ts), [`lens.ts`](../src/spatial/lens.ts), [`motion.ts`](../src/spatial/motion.ts), [`observations.ts`](../src/spatial/observations.ts), [`palette.ts`](../src/spatial/palette.ts), [`parts.ts`](../src/spatial/parts.ts), [`projection.ts`](../src/spatial/projection.ts), [`reconstruction.ts`](../src/spatial/reconstruction.ts), [`reprojection.ts`](../src/spatial/reprojection.ts), [`scene-fit.ts`](../src/spatial/scene-fit.ts), [`silhouette.ts`](../src/spatial/silhouette.ts), [`slab.ts`](../src/spatial/slab.ts), [`support.ts`](../src/spatial/support.ts), [`visibility.ts`](../src/spatial/visibility.ts) |
| `src/ui` | [`SpatialEditor.tsx`](../src/ui/SpatialEditor.tsx) | — |
| `tests` | [`browser.ts`](../tests/browser.ts), [`depth.test.ts`](../tests/depth.test.ts), [`spatial.test.ts`](../tests/spatial.test.ts) | [`benchmark.test.ts`](../tests/benchmark.test.ts), [`benchmark.ts`](../tests/benchmark.ts), [`constraints.test.ts`](../tests/constraints.test.ts), [`depth-v2.test.ts`](../tests/depth-v2.test.ts), [`geometry-v2.test.ts`](../tests/geometry-v2.test.ts), [`handoff.test.ts`](../tests/handoff.test.ts), [`observations.test.ts`](../tests/observations.test.ts), [`reprojection.test.ts`](../tests/reprojection.test.ts) |
| `tests/fixtures` | — | [`benchmark.ts`](../tests/fixtures/benchmark.ts), [`measurement.ts`](../tests/fixtures/measurement.ts) |
