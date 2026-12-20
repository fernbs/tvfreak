import { SegmentedProgress } from './SegmentedProgress'
import { LibraryRatings } from './RatingBadges'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Clapperboard } from 'lucide-react'
import type { Movie, Series, TmdbShowDetail } from '../types'
import { getWatchedEpisodes } from '../lib/api'
import { getMovieDetails, getTvDetails, IMG_BASE } from '../lib/tmdb'
import { playedPercent, releasedCount } from '../lib/progress'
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
  return { count, total, next, steps }
}

type Title = Movie | Series

function Slide({ item }: { item: Title }) {
  const [info, setInfo] = useState<ReturnType<typeof nextUp>>()
  const [backdrop, setBackdrop] = useState<string | null>()
  const [failed, setFailed] = useState<string>()
  const series = 'firstAirDate' in item
  useEffect(() => {
    const { id, tmdbId } = item
    let current = true
    async function load() {
      if (!tmdbId) return
      if (!series) {
        const film = await getMovieDetails(tmdbId)
        if (current) setBackdrop(film?.backdrop_path)
        return
      }
      const [detail, eps] = await Promise.all([
        getTvDetails(tmdbId),
        id && !item.progress ? getWatchedEpisodes(id) : Promise.resolve([]),
      ])
      if (!current || !detail) return
      setBackdrop(detail.backdrop_path)
      if (!item.progress && detail.seasons) {
        setInfo(nextUp(detail, new Set(eps.map(w => `${w.seasonNumber}-${w.episodeNumber}`))))
      }
    }
    void load().catch(() => { /* Keep the saved poster and resume position offline. */ })
    return () => { current = false }
  }, [item, series])

  const episode = series && item.resumeSeason != null && item.resumeEpisode != null
    ? `S${String(item.resumeSeason).padStart(2,'0')} · E${String(item.resumeEpisode).padStart(2,'0')}`
    : info?.next
  const progress = item.progress || (info?.total ? info.count / info.total * 100 : 0)
  const detail = [
    series ? episode || item.firstAirDate?.slice(0,4) : 'Film',
    item.progress ? playedPercent(item.progress) : null,
  ].filter(Boolean).join(' · ')
  const artwork = backdrop && backdrop !== failed ? backdrop : item.posterPath
  return (
    <>
      {artwork && artwork !== failed && <img alt="" src={`${IMG_BASE}/${artwork === backdrop ? 'w1280' : 'w500'}${artwork}`}
        className={artwork === backdrop ? 'wide' : 'portrait'} onError={() => setFailed(artwork)} />}
      <span className="spotlight-copy">
        <span className="spotlight-label"><Clapperboard size={15} />{navigator.language.startsWith('es') ? 'Seguir viendo' : 'Continue watching'}</span>
        <strong>{item.title}</strong>
        <span className="spotlight-info">{detail}<LibraryRatings item={item} /></span>
        {item.overview && <span className="spotlight-summary">{item.overview}</span>}
        <span className="spotlight-action">{series ? 'View episodes' : 'View film'} <ArrowUpRight size={16} /></span>
      </span>
      {progress > 0 && <SegmentedProgress className="watch-progress" percent={progress}
        steps={item.progress ? 20 : info?.steps} label={item.progress ? detail : `${info?.count} of ${info?.total} watched`} />}
    </>
  )
}

const keyOf = (item: Title) => `${'firstAirDate' in item ? 'series' : 'film'}:${item.id ?? item.tmdbId ?? item.title}`

export function Spotlight({ items, onSelect, onMovieSelect }: {
  items: Title[]
  onSelect: (series: Series) => void
  onMovieSelect: (movie: Movie) => void
}) {
  const [selected, setSelected] = useState<string>()
  const touch = useRef<{ x:number; y:number } | null>(null)
  const swiped = useRef(false)
  const index = Math.max(0, items.findIndex(item => keyOf(item) === selected))
  const item = items[index]
  if (!item) return null
  const slide = (delta: number) => setSelected(keyOf(items[(index + delta + items.length) % items.length]))
  const multiple = items.length > 1

  return (
    <section className="resume-carousel" aria-label="Continue watching" aria-roledescription="carousel"
      onKeyDown={e => {
        if (!multiple || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        slide(e.key === 'ArrowRight' ? 1 : -1)
      }}>
      <button className="spotlight" onPointerDown={e => {
        swiped.current = false
        touch.current = multiple ? { x:e.clientX, y:e.clientY } : null
      }} onPointerCancel={() => { touch.current = null }} onPointerUp={e => {
        if (!touch.current) return
        const dx = e.clientX - touch.current.x
        const dy = e.clientY - touch.current.y
        touch.current = null
        if (Math.abs(dx) > Math.max(40, Math.abs(dy) * 1.4)) {
          swiped.current = true
          slide(dx < 0 ? 1 : -1)
        }
      }} onClick={e => {
        if (swiped.current && e.detail !== 0) return
        if ('firstAirDate' in item) onSelect(item)
        else onMovieSelect(item)
      }}>
        <Slide key={keyOf(item)} item={item} />
      </button>
      {multiple && <div className="resume-controls">
        <button aria-label="Previous title" onClick={() => slide(-1)}><ChevronLeft size={18}/></button>
        <span aria-live="polite" aria-atomic="true">
          <span className="sr-only">{item.title}, </span>{index + 1} <span>/</span> {items.length}
        </span>
        <button aria-label="Next title" onClick={() => slide(1)}><ChevronRight size={18}/></button>
      </div>}
    </section>
  )
}
