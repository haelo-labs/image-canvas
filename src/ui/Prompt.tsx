import { Plus, Sparkles } from 'lucide-react'

export function Prompt({ open }: { open: () => void }) {
  return (
    <div className="prompt">
      <button type="button" className="attach icon" aria-label="Open image or layered ZIP" title="Open image or layered ZIP" onClick={open}>
        <Plus size={21} />
      </button>
      <textarea rows={1} placeholder="Imagine something..." aria-label="Image prompt" aria-describedby="unavailable"
        onInput={e => {
          const field = e.currentTarget
          field.style.height = 'auto'
          field.style.height = field.scrollHeight + 'px'
        }} />
      <div className="generation" title="Image generation is coming soon">
        <button disabled type="button" aria-label="Generate, coming soon">
          <Sparkles size={17} /> <span>Generate</span>
        </button>
        <span className="tooltip" id="unavailable" role="tooltip">Image generation is coming soon</span>
      </div>
    </div>
  )
}
