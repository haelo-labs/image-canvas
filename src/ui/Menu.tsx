import { useEffect, useRef, type ReactNode } from 'react'

export function Menu({
  title,
  icon,
  children,
  side = '',
  className = 'icon',
  showTitle = false,
}: {
  title: string
  icon: ReactNode
  children: ReactNode
  side?: string
  className?: string
  showTitle?: boolean
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const menu = ref.current!
    function outside(e: Event) {
      if (!menu.contains(e.target as Node)) menu.open = false
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [])
  return (
    <details
      className={'menu ' + side}
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.currentTarget.open = false
          e.currentTarget.querySelector('summary')?.focus()
        }
      }}
    >
      <summary className={className} title={title} aria-label={title}>
        {icon}
        {showTitle && <span>{title}</span>}
      </summary>
      <div
        className="popover"
        onClick={(e) => {
          if ((e.target as Element).closest('button')) ref.current!.open = false
        }}
      >
        {children}
      </div>
    </details>
  )
}
