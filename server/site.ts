import { collect, enabled, owner, privateResponse, report, type Env } from './metrics.ts'

// Only the deployment build supplies these constants. Assets come from Vite's
// production directory, never from arbitrary filesystem paths or a remote URL.
declare const EDITOR_HTML: string
declare const EDITOR_FILES: Record<string, [string, string, boolean]>

const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:", "img-src 'self' data: blob:",
  "connect-src 'self' https://generativelanguage.googleapis.com", "base-uri 'none'",
  "form-action 'none'", "object-src 'none'", "frame-ancestors 'none'",
].join('; ')

function file(path: string, method: string) {
  if (!Object.hasOwn(EDITOR_FILES, path)) return privateResponse(null, 404)
  const [type, content, compressed] = EDITOR_FILES[path]
  const headers = {
    'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': path === '/preview.jpg' ? 'private, max-age=3600' : 'private, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'same-origin',
  }
  if (method === 'HEAD') return new Response(null, {headers})
  const raw = atob(content)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const data = compressed ? new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip')) : bytes
  return new Response(data, { headers })
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      const url = new URL(request.url)
      if (url.pathname === '/admin') return await report(request, env)
      if (url.pathname === '/api/metrics' || url.pathname === '/api/metrics/start') return await collect(request, env)
      if (!['GET', 'HEAD'].includes(request.method)) return privateResponse(null, 405)
      if (url.pathname !== '/' && url.pathname !== '/index.html') return file(url.pathname, request.method)
      const useMetrics = enabled(url, env) && !owner(request, env)
      const html = useMetrics ? EDITOR_HTML.replace('</head>', '<meta name="canvas-metrics" content="on"></head>') : EDITOR_HTML
      return new Response(request.method === 'HEAD' ? null : html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
          'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer',
          'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
          'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
        },
      })
    } catch {
      return privateResponse('Temporarily unavailable.', 503)
    }
  },
}
