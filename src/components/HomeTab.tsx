import { playedPercent } from '../lib/progress'
import { LibraryRatings } from './RatingBadges'
import { ForYou } from './Recommendations'
import { toast } from 'sonner'
import { Spotlight } from './Spotlight'
import { PosterCard } from './SeriesCard'
import { localDate } from '../lib/utils'
import { useState, useRef, useEffect } from 'react'
import { Calendar, ChevronLeft, ChevronRight, ChevronDown, Tv } from 'lucide-react'
import type { Series, Movie, MovieList, MovieListItem } from '../types'
import { getLists, getAllListItems } from '../lib/api'
import { queueOf as queue } from '../types'
import { HomeListSections } from './HomeListSections'
import { LISTS_CHANGED } from './ListChips'
import { SeriesGrid } from './SeriesGrid'
import { formatAirDate } from '../lib/utils'
import { posterUrl } from '../lib/tmdb'
import type { ViewMode } from '../lib/useViewMode'

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

interface Props {
  onExplore:()=>void
  onSearch: () => void
  series: Series[]
  loading: boolean
  onSelect: (s: Series) => void
  allMovies: Movie[]
  onMovieSelect: (m: Movie) => void
  viewMode: ViewMode
}

function addMonths(date: Date, n: number): Date {
  const d = new Date(date)
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  return d
}

export function HomeTab({ onExplore, onSearch, series, loading, onSelect, allMovies, onMovieSelect, viewMode }: Props) {
  const [view, setView] = useState<'watching' | 'watchlist' | 'upcoming'>('watching')
  const [calMonth, setCalMonth] = useState(() => {
    const d = new Date()
    d.setDate(1)
    return d
  })
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [calOpen, setCalOpen] = useState(false)
  const [visibleCount, setVisibleCount] = useState(20)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [lists, setLists] = useState<MovieList[]>([])
  const [movieListItems, setMovieListItems] = useState<(MovieListItem & { listId: number })[]>([])

  // Listas de películas: se leen al abrir y cada vez que cambia una (AddToList, ListChips)
  useEffect(() => {
    if (loading) return
    let revision = 0
    const load = async () => {
      if (document.hidden) return
      const request = ++revision
      try {
        const [lists,items] = await Promise.all([getLists(),getAllListItems()])
        if (request === revision) { setLists(lists); setMovieListItems(items) }
      } catch { if (request === revision) toast.error('Could not refresh film lists') }
    }
    void load()
    window.addEventListener(LISTS_CHANGED, load)
    document.addEventListener('visibilitychange', load)
    return () => {
      revision++
      window.removeEventListener(LISTS_CHANGED, load)
      document.removeEventListener('visibilitychange', load)
    }
  }, [loading])

  const today = new Date()
  const todayStr = localDate(today)

  const episodeMap = new Map<string, Series[]>()
  for (const s of series) {
    if (s.status === 'dropped' || s.status === 'completed') continue
    const dates = new Set([...(s.futureDates ?? []),s.nextEpisodeDate].filter((d): d is string => !!d && d >= todayStr))
    for (const d of dates) {
      if (!episodeMap.has(d)) episodeMap.set(d, [])
      if (!episodeMap.get(d)!.find(x => x.id === s.id)) episodeMap.get(d)!.push(s)
    }
  }

  const movieDateMap = new Map<string, Movie[]>()
  for (const m of allMovies) {
    if (m.status !== 'plantowatch' || !m.id || !m.releaseDate || m.releaseDate < todayStr) continue
    if (!movieDateMap.has(m.releaseDate)) movieDateMap.set(m.releaseDate, [])
    movieDateMap.get(m.releaseDate)!.push(m)
  }

  type UpcomingItem = { date: string; series: Series } | { date: string; movie: Movie }
  const allUpcoming: UpcomingItem[] = []
  const sortedEventDates = [...new Set([...episodeMap.keys(), ...movieDateMap.keys()])].sort()
  for (const date of sortedEventDates) {
    for (const s of (episodeMap.get(date) ?? [])) allUpcoming.push({ date, series: s })
    for (const m of (movieDateMap.get(date) ?? [])) allUpcoming.push({ date, movie: m })
  }

  const calMonthPrefix = `${calMonth.getFullYear()}-${String(calMonth.getMonth() + 1).padStart(2, '0')}-`
  const listItems: UpcomingItem[] = selectedDate
    ? [
        ...(episodeMap.get(selectedDate) ?? []).map(s => ({ date: selectedDate, series: s } as UpcomingItem)),
        ...(movieDateMap.get(selectedDate) ?? []).map(m => ({ date: selectedDate, movie: m } as UpcomingItem)),
      ]
    : allUpcoming.filter(item => item.date.startsWith(calMonthPrefix))

  const watchlist = view === 'watchlist'
  const recent = (item: Series | Movie) => watchlist ? item.addedAt.getTime()
    : item.pausedAt ? Date.parse(item.pausedAt) : item.updatedAt.getTime()
  const byRecent = (a: Series | Movie,b: Series | Movie) => recent(b) - recent(a) || a.title.localeCompare(b.title)
  const watchingNow = series.filter(s => queue(s) === view).sort(byRecent)
  const started = new Set(allMovies.filter(m => queue(m) !== 'watchlist').map(m => m.tmdbId))
  const savedItems = movieListItems.filter(it => !started.has(it.tmdbId))
  const inAList = new Set(savedItems.map(it => it.tmdbId))
  const hasListSections = watchlist && lists.some(l => savedItems.some(it => it.listId === l.id))
  const watchingMovies = allMovies.filter(m => queue(m) === view)
    .filter(m => !watchlist || !m.tmdbId || !inAList.has(m.tmdbId)).sort(byRecent)
  const carousel = view === 'watching' ? [...watchingNow, ...watchingMovies].sort(byRecent) : []
  const featured = carousel.length > 0
  const hasSaved = series.some(s => queue(s) === 'watchlist') || allMovies.some(m => queue(m) === 'watchlist') || savedItems.length > 0

  const year = calMonth.getFullYear()
  const month = calMonth.getMonth()
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const calCells: (number | null)[] = [
    ...Array(firstDow).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ]
  while (calCells.length % 7 !== 0) calCells.push(null)

  const monthLabel = calMonth.toLocaleString('default', { month: 'long', year: 'numeric' })

  function handleDayClick(day: number) {
    const pad = (n: number) => String(n).padStart(2, '0')
    const dateStr = `${year}-${pad(month + 1)}-${pad(day)}`
    setSelectedDate(prev => prev === dateStr ? null : dateStr)
    setVisibleCount(20)
    setCalOpen(false)
  }


  return (
    <div className="flex flex-col h-full">
      <div className="home-switch">
        <button aria-pressed={view === 'watching'} onClick={() => { setView('watching'); scrollRef.current?.scrollTo(0,0) }}>
          Watching now
        </button>
        <button aria-pressed={watchlist} onClick={() => { setView('watchlist'); scrollRef.current?.scrollTo(0,0) }}>
          Watchlist
        </button>
        <button aria-pressed={view === 'upcoming'} onClick={() => { setView('upcoming'); scrollRef.current?.scrollTo(0,0) }}>
          Upcoming
        </button>
      </div>

      {/* Scrollable content */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overscroll-contain px-4 pb-6 min-h-0"
      >
        {loading ? (
          <SeriesGrid series={[]} loading onSelect={onSelect} viewMode={viewMode} />
        ) : view !== 'upcoming' ? (
          watchingNow.length === 0 && watchingMovies.length === 0 && !hasListSections ? (
            <div className="py-16 text-center">
              <Tv className="w-10 h-10 text-[#2C2C2E] mx-auto mb-3" />
              <h2 className="text-xl font-semibold">{watchlist ? 'No saved titles yet' : 'Nothing in progress'}</h2>
              <p className="text-sm text-[#8E8E93] mt-2">{watchlist ? 'Save a title here to start it later.' : 'Series and films you start appear here.'}</p>
              {!watchlist && hasSaved
                ? <button onClick={() => setView('watchlist')} className="spotlight-action mt-5">Open watchlist</button>
                : <button onClick={onSearch} className="spotlight-action mt-5">Search titles</button>}
            </div>
          ) : (
            <div>
              {watchlist && <p className="text-sm text-[#8E8E93] mb-4">Saved for later. Started titles move to Watching now.</p>}
              {featured && <Spotlight items={carousel} onSelect={onSelect} onMovieSelect={onMovieSelect} />}
              {featured && <ForYou compact onExplore={onExplore}/>}
              {watchingNow.length > 0 && <>
                <h2 className="shelf-heading">Series <span>{watchingNow.length}</span></h2>
                <SeriesGrid series={watchingNow} loading={false} onSelect={onSelect} viewMode={viewMode} />
              </>}
              {watchingMovies.length > 0 && (
                <div className={watchingNow.length > 0 ? 'mt-5' : ''}>
                  <h2 className="shelf-heading">Films <span>{watchingMovies.length}</span></h2>
                  {viewMode === 'list' ? (
                    <div className="space-y-2">
                      {watchingMovies.map(m => (
                        <button
                          key={m.id}
                          onClick={() => onMovieSelect(m)}
                          className="w-full flex items-center gap-3 p-3 bg-[#111111] rounded-xl border border-white/7 active:bg-[#1C1C1E] transition-colors text-left"
                        >
                          <div className="w-10 h-14 rounded-lg overflow-hidden bg-[#1C1C1E] shrink-0">
                            {m.posterPath && (
                              <img src={posterUrl(m.posterPath, 'w185') ?? ''} alt={m.title} className="w-full h-full object-cover" loading="lazy" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-[#F5F5F7] truncate">{m.title}</p>
                            <div className="flex items-center gap-2 mt-0.5">
                              <p className="text-[10px] text-[#48484A]">Film</p>
                              <LibraryRatings item={m} />
                            </div>
                          </div>
                          <div className="shrink-0">
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[rgba(var(--accent-rgb),0.12)] text-[var(--color-accent)] leading-tight">
                              {m.progress ? playedPercent(m.progress) + ' watched' : formatAirDate(m.releaseDate)}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className={`poster-grid grid gap-2.5 ${viewMode === 'big' ? 'grid-cols-2' : 'grid-cols-3'}`}>
                      {watchingMovies.map(m => <PosterCard key={m.id} item={m} onOpen={() => onMovieSelect(m)} />)}
                    </div>
                  )}
                </div>
              )}
              {/* Una sección por lista de películas, debajo de "Films" */}
              {watchlist && <HomeListSections lists={lists} items={savedItems} allMovies={allMovies} viewMode={viewMode} onMovieSelect={onMovieSelect} />}
            </div>
          )
        ) : (
          <div>
            {/* Calendar accordion */}
            <div className="bg-[#111111] rounded-2xl border border-white/7 mb-4 mt-2 overflow-hidden">
              {/* Month header */}
              <div className="flex items-center justify-between px-4 py-3.5">
                <button
                  aria-label="Previous month" onClick={() => { setCalMonth(addMonths(calMonth, -1)); setSelectedDate(null) }}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-[#48484A] active:bg-white/5 transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  aria-expanded={calOpen} onClick={() => setCalOpen(prev => !prev)}
                  className="flex items-center gap-1.5 text-sm font-semibold text-[#F5F5F7] active:opacity-60 transition-opacity"
                >
                  {monthLabel}
                  <ChevronDown
                    className="w-3.5 h-3.5 text-[#48484A] transition-transform duration-200"
                    style={{ transform: calOpen ? 'rotate(180deg)' : 'none' }}
                  />
                </button>
                <button
                  aria-label="Next month" onClick={() => { setCalMonth(addMonths(calMonth, 1)); setSelectedDate(null) }}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-[#48484A] active:bg-white/5 transition-colors"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {/* Collapsible grid */}
              <div
                style={{
                  visibility: calOpen ? 'visible' : 'hidden',
                  maxHeight: calOpen ? '320px' : '0px',
                  overflow: 'hidden',
                  transition: 'max-height 0.25s ease',
                }}
              >
                <div className="px-4 pb-4">
                  <div className="grid grid-cols-7 mb-2">
                    {DAY_LABELS.map(d => (
                      <div key={d} className="text-center text-[10px] font-medium text-[#48484A] uppercase tracking-wide">
                        {d.slice(0, 1)}
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 gap-y-1">
                    {calCells.map((day, i) => {
                      if (!day) return <div key={i} />
                      const pad = (n: number) => String(n).padStart(2, '0')
                      const dateStr = `${year}-${pad(month + 1)}-${pad(day)}`
                      const isToday = dateStr === todayStr
                      const isSelected = dateStr === selectedDate
                      const hasEpisode = episodeMap.has(dateStr) || movieDateMap.has(dateStr)
                      const isPast = dateStr < todayStr
                      return (
                        <button
                          key={i}
                          onClick={() => !isPast && handleDayClick(day)}
                          disabled={isPast && !hasEpisode}
                          className="flex flex-col items-center py-1 rounded-lg transition-colors"
                          style={{ backgroundColor: isSelected ? 'rgba(var(--accent-rgb),0.18)' : undefined }}
                        >
                          <span
                            className={`text-sm leading-none font-medium ${
                              isSelected
                                ? 'text-[var(--color-accent)]'
                                : isToday
                                  ? 'text-[var(--color-accent)]'
                                  : isPast
                                    ? 'text-[#2C2C2E]'
                                    : 'text-[#8E8E93]'
                            }`}
                            style={isToday && !isSelected ? { textDecoration: 'underline', textUnderlineOffset: 3 } : undefined}
                          >
                            {day}
                          </span>
                          <div className="h-1.5 mt-0.5 flex items-center justify-center">
                            {hasEpisode && <div className="w-1 h-1 rounded-full bg-[var(--color-accent)]" />}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Episode list header */}
            {selectedDate && (
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs text-[#48484A] uppercase tracking-wider font-medium">
                  {new Date(selectedDate + 'T12:00:00').toLocaleDateString('default', { weekday: 'long', day: 'numeric', month: 'long' })}
                </p>
                <button onClick={() => setSelectedDate(null)} className="text-[10px] text-[#48484A] active:text-[#8E8E93]">
                  Clear
                </button>
              </div>
            )}

            {listItems.length === 0 ? (
              <div className="py-10 text-center">
                <Calendar className="w-10 h-10 text-[#2C2C2E] mx-auto mb-3" />
                <p className="text-sm text-[#48484A]">
                  {selectedDate ? 'No episodes airing this day.' : 'No upcoming episodes found.'}
                </p>
                {!selectedDate && (
                  <p className="text-xs text-[#2C2C2E] mt-1">Dates update automatically on launch.</p>
                )}
              </div>
            ) : viewMode === 'list' ? (
              <div className="space-y-2">
                {listItems.slice(0, visibleCount).map((item, i) => {
                  const isMovie = 'movie' in item
                  const title = isMovie ? item.movie.title : item.series.title
                  const posterPath = isMovie ? item.movie.posterPath : item.series.posterPath
                  const key = isMovie ? `m-${item.movie.id}-${item.date}-${i}` : `${item.series.id}-${item.date}-${i}`
                  return (
                    <button
                      key={key}
                      onClick={() => isMovie ? onMovieSelect(item.movie) : onSelect(item.series)}
                      className="w-full flex items-center gap-3 p-3 bg-[#111111] rounded-xl border border-white/7 active:bg-[#1C1C1E] transition-colors text-left"
                    >
                      <div className="w-10 h-14 rounded-lg overflow-hidden bg-[#1C1C1E] shrink-0">
                        {posterPath && (
                          <img src={posterUrl(posterPath, 'w185') ?? ''} alt={title} className="w-full h-full object-cover" loading="lazy" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-[#F5F5F7] truncate">{title}</p>
                        <LibraryRatings item={isMovie ? item.movie : item.series} />
                      </div>
                      <div className="shrink-0">
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[rgba(var(--accent-rgb),0.12)] text-[var(--color-accent)] leading-tight">
                          {formatAirDate(item.date)}
                        </span>
                      </div>
                    </button>
                  )
                })}
                {visibleCount < listItems.length && (
                  <button
                    onClick={() => setVisibleCount(c => c + 20)}
                    className="w-full py-3 text-xs font-medium text-[#48484A] active:text-[#8E8E93] transition-colors"
                  >
                    Load more ({listItems.length - visibleCount} remaining)
                  </button>
                )}
              </div>
            ) : (
              <div>
                <div className={`poster-grid grid gap-2.5 ${viewMode === 'big' ? 'grid-cols-2' : 'grid-cols-3'}`}>
                  {listItems.slice(0, visibleCount).map((item, i) => {
                    const isMovie = 'movie' in item
                    return <PosterCard key={i} item={isMovie ? item.movie : item.series} dateLabel={formatAirDate(item.date)}
                      onOpen={() => isMovie ? onMovieSelect(item.movie) : onSelect(item.series)} />
                  })}
                </div>
                {visibleCount < listItems.length && (
                  <button
                    onClick={() => setVisibleCount(c => c + 20)}
                    className="w-full py-3 mt-2 text-xs font-medium text-[#48484A] active:text-[#8E8E93] transition-colors"
                  >
                    Load more ({listItems.length - visibleCount} remaining)
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {!loading && view==='watching' && !featured && <ForYou compact onExplore={onExplore}/>}
      </div>

    </div>
  )
}
