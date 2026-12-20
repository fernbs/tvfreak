import { SegmentedProgress } from './SegmentedProgress'
import { RatingBadges } from './RatingBadges'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Clapperboard } from 'lucide-react'
import type { Series, TmdbShowDetail } from '../types'
import { getWatchedEpisodes } from '../lib/api'
import { getTvDetails, IMG_BASE } from '../lib/tmdb'
import { releasedCount } from '../lib/progress'
import { localDate } from '../lib/utils'

function nextUp(detail: TmdbShowDetail, seen: Set<string>) {
  const today = localDate()
  let count = 0, total = 0, next = ''
  const steps: boolean[] = []
  for (const s of detail.seasons) {
    const released = releasedCount(s, detail.last_episode_to_air, today)
    total += released
    for (let ep = 1; ep <= released; ep++) {
      steps.push(seen.has(`${s.season_number}-${ep}`))
      if (seen.has(`${s.season_number}-${ep}`)) count++
      else if (!next) next = `S${String(s.season_number).padStart(2,'0')} · E${String(ep).padStart(2,'0')}`
    }
  }
  return { count, total, next, steps, backdrop: detail.backdrop_path }
}

export function Spotlight({ item, onSelect }: { item: Series; onSelect: (series: Series) => void }) {
  const [info, setInfo] = useState<ReturnType<typeof nextUp>>()
  const [failed, setFailed] = useState<string>()
  useEffect(() => {
    if (!item.id || !item.tmdbId) return
    let current = true
    Promise.all([getTvDetails(item.tmdbId), getWatchedEpisodes(item.id)])
      .then(([detail,eps]) => {
        if (current && detail) setInfo(nextUp(detail,new Set(eps.map(w => `${w.seasonNumber}-${w.episodeNumber}`))))
      }).catch(() => {})
    return () => { current = false }
  }, [item.id,item.tmdbId,item.updatedAt])
  const resume = item.resumeSeason && item.resumeEpisode && item.progress
    ? `S${String(item.resumeSeason).padStart(2,'0')} · E${String(item.resumeEpisode).padStart(2,'0')} · ${Math.round(item.progress)}%` : null
  const progress = resume ? item.progress : info?.total ? info.count / info.total * 100 : 0
  const artwork = info?.backdrop || item.posterPath
  return (
    <button className="spotlight" onClick={() => onSelect(item)}>
      {artwork && artwork !== failed && <img alt="" src={`${IMG_BASE}/${info?.backdrop ? 'w1280' : 'w500'}${artwork}`}
        className={info?.backdrop ? 'wide' : 'portrait'} onError={() => setFailed(artwork)} />}
      <span className="spotlight-copy">
        <span className="spotlight-label"><Clapperboard size={15} />{resume ? 'In progress' : info?.next ? 'Up next' : 'In your queue'}</span>
        <strong>{item.title}</strong>
        <span className="spotlight-info">
          {resume || info?.next || item.firstAirDate?.slice(0,4)}
          <RatingBadges imdb={item.imdbRating} rt={item.rtRating} />
        </span>
        {item.overview && <span className="spotlight-summary">{item.overview}</span>}
        <span className="spotlight-action">View episodes <ArrowUpRight size={16} /></span>
      </span>
      {!!progress && <SegmentedProgress className="watch-progress" percent={progress!}
        steps={resume ? 20 : info?.steps} label={resume ?? `${info?.count} of ${info?.total} watched`} />}
    </button>
  )
}
