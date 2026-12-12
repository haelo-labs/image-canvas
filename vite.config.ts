import { defineConfig, type Plugin } from 'vite'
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

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), mode === 'portable' && portable],
  build: mode === 'portable' ? {
    outDir: 'offline',
    assetsInlineLimit: 4 * 1024 * 1024,
    modulePreload: false,
    chunkSizeWarningLimit: 4096,
  } : {},
}))
