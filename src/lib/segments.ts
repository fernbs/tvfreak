export function progressSegments(percent: number, steps: number | boolean[]): number[] {
  // Preserve out-of-order episodes. On very long seasons use a readable
  // percentage scale, with a precise partial segment and the exact count nearby.
  if (Array.isArray(steps) && steps.length > 0 && steps.length <= 24) return steps.map(Number)
  const count = typeof steps === 'number' ? Math.min(60, Math.max(1, Math.floor(steps))) : 20
  const filled = Number.isFinite(percent) ? percent * count / 100 : 0
  return Array.from({ length: count }, (_, i) => Math.max(0, Math.min(1, filled - i)))
}
