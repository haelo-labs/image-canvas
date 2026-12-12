/** Two translucent prints, gently fanned out over the light field. */
export function DropSymbol() {
  return (
    <svg className="prints" viewBox="0 0 96 84" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="glass" x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="#ffffff" stopOpacity=".4"/>
          <stop offset=".48" stopColor="#c6cbf9" stopOpacity=".19"/>
          <stop offset="1" stopColor="#efe4fc" stopOpacity=".32"/>
        </linearGradient>
        <linearGradient id="rim" x1="0" x2=".6" y1="0" y2="1">
          <stop stopColor="white"/>
          <stop offset="1" stopColor="white" stopOpacity=".46"/>
        </linearGradient>
      </defs>
      <g className="back-print">
        <rect x="14" y="12" width="56" height="51" rx="12" fill="url(#glass)" stroke="url(#rim)" strokeWidth="1.4"/>
      </g>
      <g className="front-print">
        <rect x="26" y="22" width="56" height="51" rx="12" fill="#494967"/>
        <rect x="26" y="22" width="56" height="51" rx="12" fill="url(#glass)" stroke="url(#rim)" strokeWidth="1.6"/>
        <circle cx="45" cy="39" r="4.3" fill="white" fillOpacity=".95"/>
        <path d="M35 59l7.2-7.3a3 3 0 0 1 4.2 0l3.3 3.3 9.2-10.2a3.1 3.1 0 0 1 4.7.04L73 56" stroke="white" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
    </svg>
  )
}
