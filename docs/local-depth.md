# Optional browser depth assets

The Spatial editor can run Depth Anything V2 Small in a dedicated browser worker. It tries WebGPU and falls back to single-threaded WebAssembly. Both paths use the same local FP32 weights. Inference reads static assets on the editor's origin and sends no images or prompts. The existing Gemini analysis and rendering requests remain separate.

## Setup

In the lab workspace, run `npm run setup:spatial-depth` from Image Canvas. This uses the existing sibling model and ONNX Runtime installation. The setup script only reads local files. It checks all four SHA-256 hashes before writing to the ignored `public/spatial-depth/assets/` directory.

For a standalone checkout, supply the model and ONNX Runtime Web 1.31.1 distribution explicitly. The `curl` and `npm install` commands fetch the pinned dependencies. Skip those downloads if you already have both files locally.

```sh
depth_dir="$(mktemp -d)"
curl --fail --location --proto '=https' --output "$depth_dir/model.onnx" \
  https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx
npm install --prefix "$depth_dir" --no-audit --ignore-scripts onnxruntime-web@1.31.1
npm run setup:spatial-depth -- "$depth_dir/model.onnx" "$depth_dir/node_modules/onnxruntime-web/dist"
```

Run setup before building. Vite serves these files during development and copies them into the static build. Serve the whole `spatial-depth/` directory on the same origin, including [asset notices](../public/spatial-depth/NOTICE.txt). The initial transfer is about 123 MiB including the model and runtime. Serve `.mjs` as JavaScript and `.wasm` as `application/wasm`. The current single-worker Sites package excludes the model directory. Opening portable HTML with `file://` also disables local inference. Missing assets or an unsupported browser leave the baseline available.

## Output

The worker fits a 770 px long edge, rounding to 14 px patch boundaries. Its output is relative inverse depth with larger values toward the camera. The unknown scale and offset must be fitted to the scene before using any distances. Image-guided edge corrections stay within the local range of the depth prediction. The worker terminates on completion, cancellation, failure or a three-minute timeout.

## Spatial editor

Open **Spatial edit** and choose a view from **Geometry**, **Texture**, **Wireframe**, **Depth** or **Normals**. These change the workspace display only. Depth is camera-relative mesh depth, with near surfaces lighter. Texture uses the photo camera, the original visible object IDs, layer evidence and a depth comparison. Unseen surfaces remain clay. Moving a subject preserves its source coordinates.

**Refine locally** is optional. The control appears when the model is installed before starting Vite or making a standard build. No weights are downloaded on opening the editor. On success, compare **Baseline** and **Hybrid** from the same camera. The switch preserves placements and history. Cancel, no accepted corrections, missing assets and unsupported browsers all leave the baseline intact. Closing the editor releases local meshes and textures.

The prepared sample is free to inspect. Ordinary scene analysis, optional review and **Done & render** keep their existing Gemini requirements. The photo view and both Gemini guides always use the validated baseline. This isolates the experiment from paid rendering and keeps the edit masks, support constraints, selection proxies and cached reconstructions unchanged.

## Refinement checks

1. Rasterize the original full meshes at the network output size. Exclude ambiguous borders, inferred surfaces and conflicts with existing layer or depth ownership.
2. Fit scale and offset in inverse depth. Check ordering, residuals and depth variation on a separate interleaved subset. These checks measure agreement with the fitted scene, not real-world distance accuracy.
3. Filter local residuals inside each object. Preserve support planes, surveyed vertices, holes and hidden surfaces. Only split edges of the original triangles. No triangles connect separate objects.
4. Displace along the calibrated source rays. The maximum proposed offset is 0.6% of camera depth, further bounded by object dimensions. Render the candidates again. Reject changes to source pixel ownership at the working resolution, worse aggregate agreement with trusted depth samples or insignificant evidence. Recheck after rollbacks.

The additional triangle limit is 240,000 per scene. During movement the existing motion proxies are still used. This pass cannot supply missing objects, recover an unseen back or guarantee that fine relief is correct from every angle. A texture can look detailed even with approximate geometry. Compare in Geometry and Wireframe as well.
