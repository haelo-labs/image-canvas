import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { api } from './server/gemini.ts'
import { photo360Api } from './server/photo360.ts'
import { loadEnv, defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// The optional offline build embeds all assets, including the demo, for file:// use.
const portable: Plugin = {
  name: 'portable-html',
  transformIndexHtml: {
    order: 'post',
    handler(html, { bundle }) {
      if (!bundle) return html
      html = html.replace(/<link rel="icon" [^>]+>/, '')
      for (const asset of Object.values(bundle)) {
        if (asset.type === 'chunk' && asset.isEntry) {
          const code = asset.code.replaceAll(/<\/script/gi, '<\\/script')
          html = html.replace(/<script [^>]*src="[^"]+\.js"><\/script>/, () => `<script type="module">${code}</script>`)
        } else if (asset.type === 'asset' && asset.fileName.endsWith('.css')) {
          html = html.replace(/<link rel="stylesheet" [^>]*>/, () => `<style>${asset.source}</style>`)
        }
      }
      return html
    },
  },
}

function localAI(mode: string): Plugin {
  // The personal .env key requires an explicit, loopback-only dev session.
  const root = process.cwd()
  const env = mode === 'private' ? loadEnv(mode, root, ['GEMINI_API_KEY', 'PHOTO360_']) : {}
  const key = env.GEMINI_API_KEY?.trim()
  return {
    name: 'local-gemini',
    configureServer(server) {
      server.middlewares.use(api(key))
      if (mode === 'private') {
        const cache = resolve(env.PHOTO360_CACHE || resolve(homedir(), '.cache/image-canvas/photo360'), 'v1')
        if (cache.startsWith(root + '/')) throw Error('Set PHOTO360_CACHE outside the served repository.')
        server.middlewares.use(photo360Api({ root, key, cache, python: env.PHOTO360_PYTHON || 'python3' }))
      }
    },
  }
}

export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    'import.meta.env.SPATIAL_DEPTH': mode !== 'portable' && mode !== 'sites' &&
      existsSync('public/spatial-depth/assets/model.onnx'),
  },
  // Discover Three.js dependencies before the first Spatial edit. Late
  // optimization can reload the page while an unsaved photo is open.
  optimizeDeps: {
    include: [
      'three',
      'three/addons/controls/OrbitControls.js',
      'three/addons/loaders/GLTFLoader.js',
      'three/addons/geometries/RoundedBoxGeometry.js',
      'three/addons/utils/BufferGeometryUtils.js',
    ],
  },
  plugins: [react(), localAI(mode), mode === 'portable' && portable, (mode === 'production' || mode === 'sites') && {
    name: 'sharing-preview',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'preview.jpg', source: readFileSync('docs/image-canvas.jpg') })
    },
  }],
  build: mode === 'portable' ? {
    copyPublicDir: false,
    outDir: 'offline',
    assetsInlineLimit: 4 * 1024 * 1024,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
    chunkSizeWarningLimit: 4096,
  } : {
    copyPublicDir: mode !== 'sites',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/three/build/three.core.js')) return 'three-core'
        },
      },
    },
  },
}))
