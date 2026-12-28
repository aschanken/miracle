import type { HTMLAttributes } from 'react'

/** A pressable thing that is not drawn as a button. The theme and the plain look both style every <button>; the
 *  calendar's squares, entries and rows need to look like themselves, so they are this instead. It takes the
 *  keyboard the way a button does: Tab reaches it, Enter and Space press it. */
export function B({ onClick, onKeyDown, role = 'button', className, ...rest }: HTMLAttributes<HTMLDivElement> & { type?: string }) {
  const { type: _type, ...props } = rest
  return (
    <div role={role} tabIndex={0} className={`bare ${className ?? ''}`} onClick={onClick}
      onKeyDown={(e) => { onKeyDown?.(e); if (!e.defaultPrevented && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click() } }}
      {...props} />
  )
}
