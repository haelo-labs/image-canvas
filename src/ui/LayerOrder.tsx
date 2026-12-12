import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, BringToFront, ChevronDown, SendToBack } from 'lucide-react'

interface Props {
  slot: number
  count: number
  arrange: (slot: number) => void
}

export function LayerOrder({ slot, count, arrange }: Props) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const menu = ref.current!
    function outside(e: Event) {
      if (menu.open && !menu.contains(e.target as Node)) menu.open = false
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [])

  const last = count - 1
  const actions = [
    { label: 'Bring to front', to: last, Icon: BringToFront },
    { label: 'Bring forward', to: slot + 1, Icon: ArrowUp },
    { label: 'Send backward', to: slot - 1, Icon: ArrowDown },
    { label: 'Send to back', to: 0, Icon: SendToBack },
  ]
  return <details className="layer-order" ref={ref} onKeyDown={e => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.currentTarget.open = false
      e.currentTarget.querySelector('summary')?.focus()
    }
  }}>
    <summary aria-label={`Layer order, ${slot + 1} of ${count}`} title="Change layer order">
      {slot + 1} / {count}<ChevronDown size={13}/>
    </summary>
    <div className="layer-picker order-menu" role="group" aria-label="Change layer order">
      {actions.map(({ label, to, Icon }) =>
        <button key={label} aria-label={label} disabled={to === slot || to < 0 || to > last} onClick={() => {
          ref.current!.open = false
          arrange(to)
        }}><Icon size={15}/>{label}</button>)}
    </div>
  </details>
}
