# Image Canvas

An open-source image editor by [Haelō Labs](https://github.com/haelo-labs). Turn a photo into editable layers, move subjects in 3D and reframe the shot in your browser.

[Try it locally](#try-it-locally) · [Use your own API key](#use-your-own-gemini-api-key) · [Editor guide](docs/guide.md)

![Shanghai Crossing beside its 14 editable layers, with the cyclist in the white jacket selected](docs/image-canvas.jpg)

*Shanghai Crossing* is adapted from [Tyler Zhang’s photograph on Unsplash](https://unsplash.com/photos/cyclists-at-intersection-in-shanghai-sGOHl0FWMiA). The [Unsplash License](https://unsplash.com/license) covers the source photo. The MIT license covers the code.

## Try it locally

You’ll need [Node.js](https://nodejs.org/) 22.18+ and npm.

```sh
git clone https://github.com/haelo-labs/image-canvas.git
cd image-canvas
npm ci
npm run dev
```

Open the local URL printed in your terminal and click **Try sample**. Drag the cyclist in the white jacket to the left, then click **Expand 14 layers**. Cancel the relighting prompt to keep your changes offline. Collapse the layers and choose **Spatial edit** to move a bike or reframe the camera. You can explore all 20 objects without an API key. Save a layered ZIP before closing the tab.

## Experimental 360° meshes in Spatial edit

With the [private local server](scripts/photo360/README.md), **Spatial edit** opens a cached mesh directly. Drag subjects, undo edits, or use **Reframe** to change the photo camera. Press **X** to step inside, drag to look around and use **WASD** to walk. Press **O** to return to orbit and editing. **Scene → Standard scene** opens the original workflow.

The private server uses its configured Gemini key. Opening cached meshes, navigating and exporting a GLB are free. **Build 360° mesh** can send up to four paid Gemini requests for a new photo. **Done & render** starts a paid render immediately. These actions have no extra confirmation dialog in private Spatial edit.

## Use your own Gemini API key

1. [Create a key in Google AI Studio](https://aistudio.google.com/apikey) for a [paid project](https://aistudio.google.com/docs/billing#setup-billing) with access to Gemini 4 Neon and Nano Banana 3. Restrict it to the Gemini API. Check [eligibility and terms](https://aistudio.google.com/docs/terms) before connecting.
2. On a trusted HTTPS site or localhost, click the key icon beside **+** in the prompt bar. Paste the key and click **Connect**. Two model lookups check access without generating an image. If an action opened the dialog, click **Done** to review its estimated cost. Choose **Continue with AI** to approve it.
3. Use **Disconnect** to remove or replace the key. Reloading disconnects it too.

The browser sends the key directly to Google and keeps it in page memory. Only use a browser and extensions you trust. Google bills your project for [AI actions](docs/guide.md#what-gets-sent). Moving, resizing, reordering and adjusting the camera stay local. After you move, resize or reorder a layer, deselect it to review the cost of AI relighting. Cancel to keep your edits without relighting.

Refreshing the same tab can [restore your project](docs/guide.md#refresh-recovery) from an encrypted copy in this browser. The editor never saves the Google API key. **Start fresh** clears the project and its recovery copy and disconnects the key. Export a ZIP before closing the tab.

[Connection help](docs/guide.md#api-key-troubleshooting) · [Self-hosting, private server mode and deployment](docs/deployment.md)

## What to try with AI

- **Generate** an image from a prompt or attach references with **+**.
- **Separate** a photo by typing `separate into layers`. Drag, resize or reorder the results.
- **Retouch** a detail by describing it, or use the brush to set the exact area. Try a separate lighting edit such as `Change the light to sunset`.
- **Spatial edit** lets you move subjects in a 3D scene estimated from your photo. Choose **Reframe** to change the viewpoint. Building the scene and rendering the result each offer an optional paid visual check.

Export a PNG to share or a layered ZIP to keep editing.

[Controls and shortcuts](docs/guide.md#canvas-controls) · [Spatial V3](docs/spatial-v3.md) · [Local mesh refinement](docs/local-depth.md) · [Technical notes](CAPABILITIES.md) · [Report an issue](https://github.com/haelo-labs/image-canvas/issues) · [MIT license](LICENSE)
