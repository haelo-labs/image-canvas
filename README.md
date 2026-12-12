# Image Canvas

An open-source image editor by [Haelō Labs](https://github.com/haelo-labs). Turn a photo into editable layers, move subjects in 3D and reframe the shot in your browser.

[Try it locally](#try-it-locally) · [Use your own API key](#use-your-own-gemini-api-key) · [Editor guide](docs/guide.md)

![Image Canvas showing the nine layers of a sunset landscape with the red sailboat selected](docs/image-canvas.jpg)

## Try it locally

You’ll need [Node.js](https://nodejs.org/) 22.18+ and npm.

```sh
git clone https://github.com/haelo-labs/image-canvas.git
cd image-canvas
npm ci
npm run dev
```

Open the local URL printed in your terminal and click **Try sample**. Select the red sail, drag it across the lake, then click **Expand 9 layers**. No API key needed.

## Use your own Gemini API key

1. [Copy or create a key in AI Studio](https://aistudio.google.com/apikey) for a project with [billing enabled](https://aistudio.google.com/docs/billing#setup-billing).
2. Create `.env.local` next to `package.json` and replace `your_key_here` with your key.

   ```dotenv
   GEMINI_API_KEY=your_key_here
   ```

3. Save the file. Press **Ctrl+C** in the terminal, run `npm run dev` again and reload the page.

Hover over the send arrow. **Generate** or **Apply** means the server found a key. [Still in Local mode?](docs/guide.md#api-key-troubleshooting)

> **Keep your key private.** Git ignores `.env.local`. AI edits send images and prompts to Gemini and [are billed to your project](https://aistudio.google.com/docs/pricing#gemini-nano-banana-3). This includes [automatic relighting](docs/guide.md#what-gets-sent) when you deselect a moved or resized layer or collapse a reordered stack.

## What to try with AI

- **Generate** an image from a prompt or attach references with **+**.
- **Separate** a photo by typing `separate into layers`. Drag, resize or reorder the results.
- **Brush** over a detail and describe its replacement.
- **Spatial edit** lets you move subjects in an estimated 3D scene. Choose **Reframe** to change the viewpoint.

Export a PNG to share or a layered ZIP to keep editing.

[Controls and shortcuts](docs/guide.md#canvas-controls) · [Technical notes](CAPABILITIES.md) · [Report an issue](https://github.com/haelo-labs/image-canvas/issues) · [MIT license](LICENSE)
