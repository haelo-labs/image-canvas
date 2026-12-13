# Spatial edit V3

[Editor guide](guide.md#spatial-edit) · [V2 baseline](spatial-reconstruction.md) · [Deployment](deployment.md)

## From a photo to a new view

Three stages can fail independently. Inspect the fitted view before moving the camera. Then compare the new gray preview with the rendered scene. Finally inspect small features at actual size, including any artwork that a later edit should retain.

### 1. Fit the original view

The first analysis sends an opaque, oriented preview of the visible photo to the scene and depth models in parallel. Scene observations include visible and cropped boundaries, contact points, lines, repeated parts, groups, and up to four distinctive regions per object with optional literal text. Unsupported depth ratios, duplicate identifiers and inferred features do not become trusted measurements.

- [Calibration](../src/spatial/calibration.ts) uses available lens evidence, lines and vanishing points. Repeated collinear segments should not multiply the influence of a single edge.
- [Photo evidence](../src/spatial/photo-evidence.ts) compares projected visible boundaries with gradients in the working image. Independent layer silhouettes can also constrain the fit. Large shifts or weak evidence leave the prior estimate intact.
- [Depth](../src/spatial/depth.ts) uses a registered field and agreement between reliable samples. A failed map still permits a layout. [Assembly fitting](../src/spatial/assembly.ts) and the [constraint solver](../src/spatial/constraints.ts) use visible approaches, common headings and finite supports. Inconsistent groups can fall back without discarding other solved groups.
- **Double-check the 3D scene** requests more reasoning on the scene analysis and adds one visual comparison. The reviewer sees the photo, a rasterization of the fitted meshes and selected crops. It can suggest bounded corrections to existing subjects. Before committing them, the editor requires a measurable improvement on a separate sampling grid, checks the fit against the photo and solves constraints again. If the check is inconclusive, unavailable or rejected, the original fit stays usable.

### 2. Carry the camera and placement through rendering

[Framing](../src/spatial/framing.ts) projects three states using the same optical model as the viewport. The first is the unedited shot. The middle state moves only the camera. The last applies subject placements and removals. This separates apparent motion from an intentional drag. The renderer gets the saved composition, visibility, projected size, contacts, crop edges and overlaps. The original framing is used for appearance. Padding is shared across the photo and guide and removed after rendering.

A fixed-camera move uses a masked edit covering the vacated and occupied regions. A changed camera produces a new full photo. With reliable depth the reframe can include a partial [projection](../src/spatial/reprojection.ts) of the source. It excludes conflicting layers, stale locations, unsupported surfaces and discontinuities. Newly exposed areas remain unknown. This guide is never pasted into the deliverable.

The local [motion check](../src/spatial/fidelity.ts) compares distributed texture matches with the requested displacement. If features disappear or repeat, it may have too little evidence to warn. **Check framing and fine details** adds one comparison of the source, requested geometry and final composite. Both checks can flag an issue. Neither automatically buys another render. Undo restores the previous document.

### 3. Preserve existing artwork

The spatial request can include up to four lossless [appearance crops](../src/spatial/details.ts) from the current source, subject to visibility, resolution and byte limits. Readable labels travel with those regions. Pixel recovery requires compatible perspective, projected aspect, ownership in both views and a local texture match. Big viewpoint changes can expose a different side of a cap, sign or face. In those cases the generator has the references but direct texture transfer is skipped.

For readable print there is a second, [local registration](../src/spatial/lettering.ts) step. When the camera moves substantially but a label still faces the viewer, the editor can locate the label by its line layout, scale and surrounding material. It checks foreground coverage, refuses competing matches and blends the original pixels using the measured local color change. Unresolved visible text gets a warning even if the generative review misses it.

A local retouch uses a bounded region and keeps the accepted artwork outside it. A targeted plate can change its outline within the edit. Matching and [detail transfer](../src/ai/fidelity.ts) for separation and relighting use the latest accepted pixels, respect occlusion and preserve transparency. [Registered labels](../src/ai/labels.ts) follow matching surfaces through separation and lighting. Retouching a label drops its protection. Hidden fill and uncertain matches stay generated. A subsequent lighting edit must not bring back something the user removed.

Both optional checks start off and are selected separately. Appearance crops and placement guides are part of ordinary spatial rendering. The development server and the browser-key connection share the same request builder. Reviews, saved geometry and reference caches are session data. The layer ZIP contains the edited artwork, without those caches.

## Reproduce the checks

1. Run `npm test` and `npm run benchmark:spatial`. Set `SPATIAL_HANDOFF` to an external launch handoff directory to include the optional four-subject camera regression. Its input is synthetic.
2. Run `npm run dev` and open `/tests/browser.html?large` for image, memory, mask, guide and export tests with simulated responses. Use `/tests/workflow.html` to exercise the editor and confirmation dialogs without contacting Google.
3. For an authorized live check, run `npm run dev:local` with a local Gemini key, open `/tests/japan.html`, select the original portrait with the pagoda, traveler and seated visitor and choose whether to include both reviews. **Run with Google AI** sends the selected image through successive billable operations. Stop cancels pending work. Previously dispatched work can still incur charges.
4. Compare the original with the fitted scene, then inspect the straight-on camera, centered traveler at roughly 35.6% of image height, seated visitor removal, background, steps and contact shadows. Compare the head crops after the render, layer split, pocket edit and sunset. A skipped separation is a partial run. The test page and the private source photograph are excluded from the deployed editor.

The geometry benchmark reports synthetic reprojection error. Comparing a fit to a model's own boxes measures internal agreement. Neither test independently establishes metric depth, text accuracy or photorealism. One photo cannot reveal hidden parts or determine the exact scale of a distant structure.
