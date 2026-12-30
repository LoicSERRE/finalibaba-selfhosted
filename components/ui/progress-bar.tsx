/**
 * A slim coloured bar. The native <progress> carries the meaning for
 * assistive tech, out of sight: styling its fill needs vendor-prefixed
 * pseudo-elements that do not render the same across browsers, so the bar
 * drawn is a plain, hidden-from-them pair of boxes.
 */
export function ProgressBar({
  value,
  max,
  label,
  className = "",
  fillClassName = "",
  fillColor,
}: Readonly<{ value: number; max: number; label: string; className?: string; fillClassName?: string; fillColor?: string }>) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`relative h-1.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden ${className}`}>
      <progress className="sr-only" value={value} max={max} aria-label={label} />
      <div aria-hidden="true" className={`h-full ${fillClassName}`} style={{ width: `${pct}%`, background: fillColor }} />
    </div>
  );
}
