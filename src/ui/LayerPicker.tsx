import { useLayoutEffect, useRef } from 'react'
import { Check } from 'lucide-react'
import type { Picker } from '../canvas/interactions.ts'

export function LayerPicker({ picker, choose }: { picker: Picker; choose: (id: string | null) => void }) {
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = menu.current!
    node.style.left = Math.max(10, Math.min(picker.x, innerWidth - node.offsetWidth - 10)) + 'px'
    node.style.top = Math.max(10, Math.min(picker.y, innerHeight - node.offsetHeight - 10)) + 'px'
    const selected = node.querySelector<HTMLButtonElement>('[aria-checked=true]')
    const item = selected ?? node.querySelector('button')!
    item.focus({ preventScroll: true })
    item.scrollIntoView({ block: 'nearest' })
  }, [picker])

  const dismiss = () => choose(picker.selected)
  return <div className="picker-backdrop"
    onContextMenu={e => e.preventDefault()}
    onPointerDown={e => { if (e.target === e.currentTarget) { e.preventDefault(); dismiss() } }}>
    <div ref={menu} className="layer-picker" role="menu" aria-label="Layers at this point"
      onKeyDown={e => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          dismiss()
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const items = [...e.currentTarget.querySelectorAll('button')]
          const i = items.indexOf(e.target as HTMLButtonElement)
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
        }
      }}>
      {picker.items.map(item => <button key={item.id} role="menuitemradio"
        aria-checked={item.id === picker.selected} onClick={() => choose(item.id)}>
        {item.id === picker.selected ? <Check size={14} /> : <span />}
        <span className="picker-name">{item.name}</span>
        <span className="picker-position">{item.position}</span>
      </button>)}
    </div>
  </div>
}
