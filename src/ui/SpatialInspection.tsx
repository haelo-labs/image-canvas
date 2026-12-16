import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Cpu, Layers, X } from 'lucide-react'
import type { InspectionMode } from '../spatial/inspection.ts'
import type { mountScene } from '../spatial/viewport.ts'

type View = ReturnType<typeof mountScene>
const modes = {
  geometry: 'Geometry',
  texture: 'Texture',
  wireframe: 'Wireframe',
  depth: 'Depth',
  normals: 'Normals',
}

export function SpatialInspection({ view, hidden, volume, children }: {
  view: View; hidden: boolean; volume: boolean; children?: ReactNode
}) {
  const [mode, setMode] = useState<InspectionMode>(volume ? 'texture' : 'geometry')
  const [hybrid, setHybrid] = useState(false)
  const [status, setStatus] = useState('')
  const [running, setRunning] = useState(false)
  const [stats, setStats] = useState<Awaited<ReturnType<View['refine']>>>()
  const job = useRef<AbortController | null>(null)
  useEffect(() => () => job.current?.abort(), [view])
  useEffect(() => {
    if (!volume || hidden) return
    const shortcut = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLSelectElement || e.repeat) return
      const next = (['texture', 'geometry', 'wireframe', 'normals', 'depth'] as const)[Number(e.key) - 1]
      if (next) {
        view.setMode(next)
        setMode(next)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [volume, view, hidden])

  function show(enabled: boolean) {
    view.setHybrid(enabled)
    setHybrid(enabled)
  }
  async function refine() {
    if (job.current) return
    const controller = new AbortController()
    job.current = controller
    setRunning(true)
    try {
      const result = await view.refine(controller.signal, setStatus)
      if (controller.signal.aborted) return
      setStats(result)
      if (result.subjects) {
        show(true)
        setStatus('')
      } else setStatus('Baseline kept. No reliable extra detail.')
    } catch {
      setStatus(controller.signal.aborted ? '' : 'Local depth unavailable. Baseline kept.')
    } finally {
      setRunning(false)
      job.current = null
    }
  }

  return (
    <div className="studio-display" hidden={hidden} role="group" aria-label="Workspace display">
      <label
        className="studio-pick"
        title={volume ? 'Workspace display · 1 Texture, 2 Geometry, 3 Wireframe, 4 Normals, 5 Depth'
          : 'Workspace display · Photo view and render guides stay in geometry mode'}
      >
        <Layers size={15} />
        {modes[mode]}
        <ChevronDown size={14} />
        <select
          aria-label="Visualization"
          value={mode}
          onChange={(event) => {
            const next = event.target.value as InspectionMode
            view.setMode(next)
            setMode(next)
          }}
        >
          {Object.entries(modes).map(([id, name]) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {children}
      {!volume && import.meta.env.SPATIAL_DEPTH &&
        (stats?.subjects ? (
          <div
            className="studio-compare"
            role="group"
            aria-label="Mesh detail"
            title={`${stats.backend} · ${stats.width} × ${stats.height} · ${stats.subjects} refined · +${stats.added.toLocaleString()} triangles`}
          >
            <button aria-pressed={!hybrid} onClick={() => show(false)}>
              Baseline
            </button>
            <button aria-pressed={hybrid} onClick={() => show(true)}>
              Hybrid
            </button>
          </div>
        ) : running ? (
          <button onClick={() => job.current?.abort()}>
            <X size={14} /> Cancel refinement
          </button>
        ) : (
          !stats && (
            <button
              onClick={refine}
              title="Refine visible meshes on this device · 123 MiB on first use · No Gemini request"
            >
              <Cpu size={15} /> Refine locally
            </button>
          )
        ))}
      {status && <span role="status">{status}</span>}
    </div>
  )
}
