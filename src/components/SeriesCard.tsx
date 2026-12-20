import { playedPercent } from '../lib/progress'
import { SegmentedProgress } from './SegmentedProgress'
import { LibraryRatings } from './RatingBadges'
import { useState } from 'react'
import { Film, Tv } from 'lucide-react'
import type { Movie, Series } from '../types'
import { queueConfig } from '../types'
import { posterUrl } from '../lib/tmdb'
import { formatAirDate, localDate } from '../lib/utils'

export function PosterCard({ item, onOpen, showStatus = true, dateLabel }: {
  item: Series | Movie
  onOpen: () => void
  showStatus?: boolean
  dateLabel?: string
}) {
  const tv = 'firstAirDate' in item
  const config = queueConfig(item)
  const poster = posterUrl(item.posterPath)
  const [failed, setFailed] = useState<string>()
  const Icon = tv ? Tv : Film
  const date = tv ? item.nextEpisodeDate : item.releaseDate
  const label = config.label
  const badge = dateLabel || (item.progress ? playedPercent(item.progress) : item.status === 'dropped' || item.status === 'completed' ? null :
    date && date > localDate() ? formatAirDate(date) : tv && date ? 'New' : null)

  return (
    <button className="poster-card" onClick={onOpen} aria-label={`${item.title}, ${label}${badge ? ', ' + badge : ''}`}>
      <span className="poster-art">
        {poster && poster !== failed
          ? <img src={poster} alt="" loading="lazy" draggable={false} onError={() => setFailed(poster)} />
          : <span className="poster-fallback"><Icon size={28} />{item.title}</span>}
        <LibraryRatings item={item} overlay />
        {badge && <span className="date-chip">{badge}</span>}
        {showStatus && <span className="status-dot" title={label} style={{ background: config.color }} />}
        {!!item.progress && <SegmentedProgress className="watch-progress" steps={10} percent={item.progress!} label="Played" />}
      </span>
      <span className="poster-title">{item.title}</span>
      <span className="poster-meta">{showStatus ? label : (tv ? item.firstAirDate : date)?.slice(0,4)}</span>
    </button>
  )
}

export function SeriesCard({ series, onClick }: {series: Series; onClick: (series: Series) => void}) {
  return <PosterCard item={series} onOpen={() => onClick(series)} />
}
