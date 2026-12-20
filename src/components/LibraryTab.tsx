import { LibraryRatings } from './RatingBadges'
import { PosterCard } from './SeriesCard'
import { useState, type ReactNode } from 'react'
import { SlidersHorizontal, GitMerge, Wand2, Film, X } from 'lucide-react'
import type { Series, SeriesStatus, Movie, MovieStatus, MovieListItem } from '../types'
import { ListChips } from './ListChips'
import { queueConfig } from '../types'
import type { DuplicateGroup } from '../lib/api'
import { SeriesGrid } from './SeriesGrid'
import { formatAirDate } from '../lib/utils'
import type { ViewMode } from '../lib/useViewMode'
import { TV_GENRES, MOVIE_GENRES } from '../lib/genres'

type SortKey = 'title' | 'added' | 'updated' | 'nextEpisode'

const RATING_OPTIONS = [null, 5, 6, 7, 8] as const

const TV_STATUS_FILTERS: { label: string; value: SeriesStatus | 'all' | 'watchlist' }[] = [
  { label: 'All', value: 'all' },
  { label: 'Watchlist', value: 'watchlist' },
  { label: 'Caught up', value: 'plantowatch' },
  { label: 'Watching', value: 'watching' },
  { label: 'Completed', value: 'completed' },
  { label: 'Dropped', value: 'dropped' },
]
const MOVIE_STATUS_FILTERS: { label: string; value: MovieStatus | 'all' | 'watching' }[] = [
  { label: 'All', value: 'all' },
  { label: 'Watchlist', value: 'plantowatch' },
  { label: 'Watching', value: 'watching' },
  { label: 'Watched', value: 'completed' },
  { label: 'Dropped', value: 'dropped' },
]

interface Props {
  series: Series[]
  loading: boolean
  onSelect: (s: Series) => void
  duplicates: DuplicateGroup[]
  onShowDuplicates: () => void
  migrationDone: boolean
  onShowMigration: () => void
  allMovies: Movie[]
  onMovieSelect: (m: Movie) => void
  viewMode: ViewMode
  importBanner?: ReactNode
}

function MovieGrid({ movies, loading, onSelect, viewMode }: { movies: Movie[]; loading: boolean; onSelect: (m: Movie) => void; viewMode: string }) {
  if (loading) {
    return (
      <div className={`poster-grid pt-2 ${viewMode === 'big' ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-3 gap-2.5'}`}>
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="aspect-[2/3] rounded-2xl bg-[#111111] animate-pulse" />
        ))}
      </div>
    )
  }
  if (movies.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <Film className="w-8 h-8 text-[#48484A] mb-3" />
        <p className="text-[#8E8E93] text-base font-medium">No films yet</p>
        <p className="text-[#48484A] text-sm mt-1">Search to add films to your watchlist</p>
      </div>
    )
  }
  if (viewMode === 'list') {
    return (
      <div className="space-y-2 pt-2">
        {movies.map(m => {
          const cfg = queueConfig(m)
          const poster = m.posterPath ? `https://image.tmdb.org/t/p/w185${m.posterPath}` : null
          return (
            <button
              key={m.id ?? m.tmdbId}
              onClick={() => onSelect(m)}
              className="w-full flex items-center gap-3 px-3 py-2.5 bg-[#111111] rounded-xl border border-white/7 active:bg-[#1C1C1E] transition-colors text-left"
            >
              <div className="w-[3px] self-stretch rounded-full shrink-0" style={{ backgroundColor: cfg.color }} />
              <div className="w-9 h-[52px] rounded-lg overflow-hidden bg-[#1C1C1E] shrink-0">
                {poster && <img src={poster} alt={m.title} className="w-full h-full object-cover" loading="lazy" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-[#F5F5F7] truncate">{m.title}</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0"
                    style={{ backgroundColor: cfg.color + '25', color: cfg.color }}>
                    {cfg.label}
                  </span>
                  {m.releaseDate && <span className="text-[10px] text-[#48484A]">{formatAirDate(m.releaseDate)}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <LibraryRatings item={m} />
              </div>
            </button>
          )
        })}
      </div>
    )
  }
  return (
    <div className={`poster-grid pt-2 ${viewMode === 'big' ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-3 gap-2.5'}`}>
      {movies.map(m => <PosterCard key={m.id ?? m.tmdbId} item={m} onOpen={() => onSelect(m)} />)}
    </div>
  )
}

export function LibraryTab({
  series, loading, onSelect,
  duplicates, onShowDuplicates,
  migrationDone, onShowMigration,
  allMovies, onMovieSelect,
  viewMode, importBanner,
}: Props) {
  const [filter, setFilter] = useState<SeriesStatus | 'all' | 'watchlist'>('all')
  const [sort, setSort] = useState<SortKey>('title')
  const [mediaMode, setMediaMode] = useState<'tv' | 'movie'>('tv')
  const [movieFilter, setMovieFilter] = useState<MovieStatus | 'all' | 'watching'>('all')
  const [minRating, setMinRating] = useState<number | null>(null)
  const [genreFilter, setGenreFilter] = useState<number | null>(null)
  const [showFilterSheet, setShowFilterSheet] = useState(false)
  const [listId, setListId] = useState<number | null>(null)
  const [listItems, setListItems] = useState<MovieListItem[]>([])

  function sorted(list: Series[]): Series[] {
    return [...list].sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title)
      if (sort === 'added') return b.addedAt.getTime() - a.addedAt.getTime()
      if (sort === 'nextEpisode') {
        const aDate = a.nextEpisodeDate ? new Date(a.nextEpisodeDate).getTime() : Infinity
        const bDate = b.nextEpisodeDate ? new Date(b.nextEpisodeDate).getTime() : Infinity
        return aDate - bDate
      }
      return b.updatedAt.getTime() - a.updatedAt.getTime()
    })
  }

  const filtered = sorted(
    (filter === 'all' ? series : series.filter(s => (s.queue === 'caughtup' ? 'plantowatch' : s.queue ?? s.status) === filter))
      .filter(s => minRating == null || parseFloat(s.imdbRating ?? '0') >= minRating)
      .filter(s => genreFilter == null || s.genreIds?.includes(genreFilter))
  )

  const filteredMovies = [...allMovies]
    .filter(m => movieFilter === 'all' || (m.queue === 'watchlist' ? 'plantowatch' : m.queue ?? m.status) === movieFilter)
    .filter(m => minRating == null || parseFloat(m.imdbRating ?? '0') >= minRating)
    .filter(m => genreFilter == null || m.genreIds?.includes(genreFilter))
    .sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title)
      if (sort === 'added') return b.addedAt.getTime() - a.addedAt.getTime()
      return b.updatedAt.getTime() - a.updatedAt.getTime()
    })

  // Con una lista elegida se ven sus películas, en el orden de la lista. Si ya están
  // en la biblioteca se usan esas (con su estado), si no, una ficha sin guardar.
  const listMovies: Movie[] = listItems.map(it =>
    allMovies.find(m => m.tmdbId === it.tmdbId) ?? {
      tmdbId: it.tmdbId,
      title: it.title,
      status: 'plantowatch',
      posterPath: it.posterPath,
      overview: it.overview,
      releaseDate: it.year ? `${it.year}-01-01` : null,
      runtime: null,
      notes: '',
      imdbRating: null,
      rtRating: null,
      addedAt: new Date(),
      updatedAt: new Date(),
    }
  )

  const activeStatusFilter = mediaMode === 'tv' ? filter !== 'all' : movieFilter !== 'all'
  const activeFilterCount = [activeStatusFilter, minRating != null, genreFilter != null].filter(Boolean).length

  function clearFilters() {
    setFilter('all')
    setMovieFilter('all')
    setMinRating(null)
    setGenreFilter(null)
  }

  return (
    <div className="flex flex-col h-full">
      {/* Sticky header */}
      <div className="shrink-0 bg-black px-4 pb-3 z-10">
        {/* Series / Films tab bar */}
        <div className="flex items-end border-b border-white/6 mb-3 -mx-4 px-4">
          <div className="flex flex-1">
            {([['tv', 'Series', series.length], ['movie', 'Films', allMovies.length]] as const).map(([mode, label, count]) => {
              const isActive = mediaMode === mode
              return (
                <button
                  key={mode}
                  onClick={() => {
                    if (mode !== mediaMode) { setMediaMode(mode); setGenreFilter(null); setListId(null) }
                    if (mode === 'movie' && sort === 'nextEpisode') setSort('title')
                  }}
                  className="flex-1 flex flex-col items-center pb-2.5 pt-1 relative transition-colors"
                >
                  <span className={`text-sm font-semibold transition-colors ${isActive ? 'text-[#F5F5F7]' : 'text-[#48484A]'}`}>
                    {label}
                  </span>
                  <span className={`text-[11px] font-medium transition-colors ${isActive ? 'text-[var(--color-accent)]' : 'text-[#48484A]'}`}>
                    {count}
                  </span>
                  {isActive && (
                    <div className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[2px] w-10 bg-[var(--color-accent)] rounded-full" />
                  )}
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-1.5 pb-2.5">
            {duplicates.length > 0 && (
              <button
                onClick={onShowDuplicates}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-[rgba(var(--accent-rgb),0.08)] text-[var(--color-accent)]/80 border border-[rgba(var(--accent-rgb),0.15)] active:bg-[rgba(var(--accent-rgb),0.15)] transition-colors"
              >
                <GitMerge className="w-3 h-3" />
                {duplicates.length}
              </button>
            )}
            {!migrationDone && series.some(s => s.queue === 'completed') && (
              <button
                onClick={onShowMigration}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-[rgba(var(--accent-rgb),0.1)] text-[var(--color-accent)] border border-[rgba(var(--accent-rgb),0.2)] active:bg-[rgba(var(--accent-rgb),0.18)] transition-colors"
              >
                <Wand2 className="w-3 h-3" />
                Restore
              </button>
            )}
          </div>
        </div>

        {listId == null && <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#48484A]" />
            <select
              aria-label="Sort library" value={sort}
              onChange={e => setSort(e.target.value as SortKey)}
              className="bg-transparent text-xs text-[#8E8E93] outline-none"
            >
              <option value="title" className="bg-[#111111]">A-Z</option>
              <option value="added" className="bg-[#111111]">Added</option>
              <option value="updated" className="bg-[#111111]">Updated</option>
              {mediaMode === 'tv' && (
                <option value="nextEpisode" className="bg-[#111111]">Next episode</option>
              )}
            </select>
          </div>

          <button
            onClick={() => setShowFilterSheet(true)}
            className={`ml-auto relative flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
              activeFilterCount > 0
                ? 'bg-[rgba(var(--accent-rgb),0.08)] border-[rgba(var(--accent-rgb),0.25)] text-[var(--color-accent)]'
                : 'bg-[#1C1C1E] border-white/8 text-[#8E8E93]'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3 shrink-0" />
            <span>Filter</span>
            {activeFilterCount > 0 && (
              <span className="bg-[var(--color-accent)] text-white text-[9px] font-bold min-w-[14px] h-3.5 px-0.5 rounded-full flex items-center justify-center leading-none">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>}

        {/* Listas propias, solo en películas */}
        {mediaMode === 'movie' && (
          <ListChips selected={listId} onSelect={(id, items) => { setListId(id); setListItems(items) }} />
        )}
      </div>

      {/* Grid */}
      <div className="flex-1 overflow-y-auto overscroll-contain pb-6 min-h-0">
        {importBanner && mediaMode === 'movie' && (
          <div className="pt-3">{importBanner}</div>
        )}
        <div className="px-4">
          {genreFilter != null && listId == null && (mediaMode === 'tv' ? series : allMovies).some(item => !item.genreIds) &&
            <p className="text-xs text-[#8E8E93] py-2">Some titles still need genre data. Results may be incomplete.</p>}
          {mediaMode === 'tv' ? (
            <SeriesGrid series={filtered} loading={loading} onSelect={onSelect} viewMode={viewMode} />
          ) : (
            <MovieGrid movies={listId != null ? listMovies : filteredMovies} loading={loading} onSelect={onMovieSelect} viewMode={viewMode} />
          )}
        </div>
      </div>

      {/* Filter sheet */}
      {showFilterSheet && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setShowFilterSheet(false)} />
          <div
            role="dialog" aria-modal="true" aria-label="Library filters" className="fixed left-0 right-0 bottom-0 z-40 bg-[#1C1C1E] rounded-t-2xl shadow-2xl border-t border-white/8 overflow-y-auto"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 16px)', maxHeight: '75vh' }}
          >
            <div className="sticky top-0 bg-[#1C1C1E] flex items-center justify-between px-4 pt-4 pb-3 border-b border-white/6 z-10">
              <span className="text-sm font-semibold text-[#F5F5F7]">Filter</span>
              <div className="flex items-center gap-3">
                {activeFilterCount > 0 && (
                  <button onClick={clearFilters} className="text-xs text-[var(--color-accent)] font-medium">
                    Clear all
                  </button>
                )}
                <button
                  aria-label="Close" onClick={() => setShowFilterSheet(false)}
                  className="w-7 h-7 flex items-center justify-center rounded-full bg-white/8"
                >
                  <X className="w-3.5 h-3.5 text-[#8E8E93]" />
                </button>
              </div>
            </div>

            {/* Status */}
            <div className="px-4 pt-4 pb-4">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide mb-2.5">Status</p>
              <div className="flex flex-wrap gap-2">
                {(mediaMode === 'tv' ? TV_STATUS_FILTERS : MOVIE_STATUS_FILTERS).map(f => {
                  const isActive = mediaMode === 'tv' ? filter === f.value : movieFilter === f.value
                  return (
                    <button
                      key={f.value}
                      onClick={() => mediaMode === 'tv' ? setFilter(f.value as SeriesStatus | 'all') : setMovieFilter(f.value as MovieStatus | 'all')}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                        isActive ? 'bg-[var(--color-accent)] text-white' : 'bg-[#2C2C2E] text-[#8E8E93] active:bg-[#383838]'
                      }`}
                    >
                      {f.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Genre */}
            <div className="px-4 pt-2 pb-4 border-t border-white/6">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide mb-2.5">Genre</p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setGenreFilter(null)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    genreFilter === null ? 'bg-[var(--color-accent)] text-white' : 'bg-[#2C2C2E] text-[#8E8E93] active:bg-[#383838]'
                  }`}
                >
                  Any
                </button>
                {(mediaMode === 'tv' ? TV_GENRES : MOVIE_GENRES).map(g => (
                  <button
                    key={g.id}
                    onClick={() => setGenreFilter(prev => prev === g.id ? null : g.id)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      genreFilter === g.id ? 'bg-[var(--color-accent)] text-white' : 'bg-[#2C2C2E] text-[#8E8E93] active:bg-[#383838]'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Rating */}
            <div className="px-4 pt-2 pb-4 border-t border-white/6">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide mb-2.5">Min rating</p>
              <div className="flex flex-wrap gap-2">
                {RATING_OPTIONS.map(r => (
                  <button
                    key={String(r)}
                    onClick={() => setMinRating(r)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      minRating === r ? 'bg-[var(--color-accent)] text-white' : 'bg-[#2C2C2E] text-[#8E8E93] active:bg-[#383838]'
                    }`}
                  >
                    {r == null ? 'Any' : `${r}+`}
                  </button>
                ))}
              </div>
            </div>

          </div>
        </>
      )}
    </div>
  )
}
