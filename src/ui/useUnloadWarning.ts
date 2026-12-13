import { useLayoutEffect } from 'react'

// Browsers supply the text. Install the guard only while work is at risk,
// so a recovered document or an empty canvas can reload without a warning.
export function useUnloadWarning(atRisk: boolean) {
  useLayoutEffect(() => {
    if (!atRisk) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [atRisk])
}
