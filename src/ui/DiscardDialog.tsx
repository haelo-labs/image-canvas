import { useLayoutEffect, useRef } from 'react'

type Props = {
  action: 'fresh' | 'replace' | 'spatial'
  cancel: () => void
  discard: () => void
}

export function DiscardDialog({ action, cancel, discard }: Props) {
  const spatial = action === 'spatial'
  const label = spatial ? 'Discard edits' : action === 'replace' ? 'Replace image' : 'Start fresh'
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      className="sheet discard"
      ref={ref}
      aria-labelledby="discard-title"
      aria-describedby="discard-detail"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }}
    >
      <h2 id="discard-title">{spatial ? 'Discard spatial edits' : label}?</h2>
      <p id="discard-detail">
        {spatial
          ? 'Your unrendered changes will be lost. The image in the editor will stay as it was.'
          : action === 'fresh'
            ? 'This clears your project and recovery copy. It also disconnects your API key. Export a ZIP first to keep your work.'
            : 'This clears the current image and its edit history. Export a copy first to keep your work.'}
      </p>
      <div>
        <button onClick={cancel}>Keep editing</button>
        <button onClick={discard}>{label}</button>
      </div>
    </dialog>
  )
}
