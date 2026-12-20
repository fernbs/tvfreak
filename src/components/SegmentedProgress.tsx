import { progressSegments } from '../lib/segments'

interface Props {
  percent: number
  label: string
  steps?: number | boolean[]
  className?: string
}

export function SegmentedProgress({ percent, label, steps = 20, className = '' }: Props) {
  const playback = className === 'watch-progress' && typeof steps === 'number'
  const continuous = playback && document.documentElement.hasAttribute('data-tv')
  const values = progressSegments(percent, continuous ? 1 : steps)
  return <span className={'segment-track ' + className} role="progressbar"
    aria-label={label} aria-valuenow={Math.round(100 * values.reduce((a,b) => a+b, 0) / values.length)}>
    {values.map((value, i) => <span key={i}>
      <span style={{
        backgroundSize: values.length * 100 + '% 100%',
        backgroundPositionX: (i * 100 / Math.max(1, values.length - 1)) + '%',
        clipPath: 'inset(0 ' + (100 - value * 100) + '% 0 0)',
      }}/>
    </span>)}
  </span>
}
