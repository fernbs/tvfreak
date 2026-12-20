import { RatingBadges } from './RatingBadges'
import { localDate } from '../lib/utils'
import { useState, useEffect, useRef, useMemo } from 'react'
import { Search, X, Plus, Loader2, Sparkles, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { searchTv, getDiscoverByGenres, getStreamingProviders, posterUrl, IMG_BASE, searchMovie, discoverMovies, getMovieStreamingProviders, getExternalIds, getMovieExternalIds, getRatings } from '../lib/tmdb'
import { addSeries, addMovie } from '../lib/api'
import type { TmdbSearchResult, Series, Movie, WatchProvider } from '../types'
import type { ViewMode } from '../lib/useViewMode'
import { getCountry, getDefaultProviders } from '../lib/settings'
import { formatAirDate } from '../lib/utils'
import { TV_GENRES as GENRES, MOVIE_GENRES } from '../lib/genres'
import { toast } from 'sonner'

function deduped(items: TmdbSearchResult[]): TmdbSearchResult[] {
  const seen = new Set<number>()
  return items.filter(r => {
    if (seen.has(r.id)) return false
    seen.add(r.id)
    return true
  })
}

function ratingKey(mode: 'tv' | 'movie', id: number): string {
  return `${mode}:${id}`
}

interface Props {
  onSeriesAdded: () => void
  allSeries: Series[]
  onSelect: (series: Series) => void
  allMovies: Movie[]
  onMovieAdded: () => void
  onMovieSelect: (movie: Movie) => void
  viewMode: ViewMode
}

export function SearchTab({ onSeriesAdded, allSeries, onSelect, allMovies, onMovieAdded, onMovieSelect, viewMode }: Props) {
  const imdbCache = useRef<Record<string, string>>({})
  const rtCache = useRef<Record<string, string>>({})
  const ratingsFetched = useRef<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [includedGenres, setIncludedGenres] = useState<number[]>([])
  const [excludedGenres, setExcludedGenres] = useState<number[]>([])
  const [sortBy, setSortBy] = useState('vote_average.desc')
  const [yearFilter, setYearFilter] = useState('')
  const [results, setResults] = useState<TmdbSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [addingId, setAddingId] = useState<number | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [availableProviders, setAvailableProviders] = useState<WatchProvider[]>([])
  const [selectedProviders, setSelectedProviders] = useState<number[]>(getDefaultProviders)
  const [hideInLibrary, setHideInLibrary] = useState(false)
  const [newItemIds, setNewItemIds] = useState<Set<number>>(new Set())
  const [mediaMode, setMediaMode] = useState<'tv' | 'movie'>('tv')
  const [showFilterSheet, setShowFilterSheet] = useState(false)
  const [imdbMap, setImdbMap] = useState<Record<number, string>>({})
  const [rtMap, setRtMap] = useState<Record<number, string>>({})
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const handleLoadMoreRef = useRef<() => void>(() => {})

  const genres = mediaMode === 'tv' ? GENRES : MOVIE_GENRES

  function switchMediaMode(mode: 'tv' | 'movie') {
    if (mode === mediaMode) return
    setMediaMode(mode)
    setIncludedGenres([])
    setExcludedGenres([])
    setYearFilter('')
    if (!query.trim()) setResults([])
    setCurrentPage(1)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  const noQuery = !query.trim()
  const noGenreFilter = includedGenres.length === 0 && excludedGenres.length === 0
  const noProviderFilter = selectedProviders.length === 0
  const generation = useRef(0)
  const hasMore = currentPage < totalPages

  const sortedProviders = useMemo(() => {
    const sel = availableProviders.filter(p => selectedProviders.includes(p.provider_id))
    const unsel = availableProviders.filter(p => !selectedProviders.includes(p.provider_id))
    return [...sel, ...unsel]
  }, [availableProviders, selectedProviders])

  useEffect(() => {
    const providerFn = mediaMode === 'tv' ? getStreamingProviders : getMovieStreamingProviders
    let current = true
    providerFn(getCountry()).then(data => { if (current) setAvailableProviders(data) }).catch(() => {})
    return () => { current = false }
  }, [mediaMode])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)

    const hasQuery = query.trim().length > 0
    const current = ++generation.current
    setSearching(true)
    setResults([])
    setTotalPages(0)
    setLoadingMore(false)
    debounceRef.current = setTimeout(async () => {
      setSearching(true)
      setCurrentPage(1)
      scrollRef.current?.scrollTo({ top: 0 })
      const year = yearFilter.length === 4 ? yearFilter : undefined
      try {
        if (mediaMode === 'tv') {
          if (hasQuery) {
            const [p1, p2] = await Promise.all([searchTv(query, 1, year), searchTv(query, 2, year)])
            if (generation.current !== current) return
            setResults(applySort(deduped([...p1.results, ...p2.results])))
            setTotalPages(p1.totalPages)
            setCurrentPage(Math.min(2, p1.totalPages))
          } else {
            const [p1, p2] = await Promise.all([
              getDiscoverByGenres(includedGenres, excludedGenres, 1, sortBy, year, selectedProviders, getCountry()),
              getDiscoverByGenres(includedGenres, excludedGenres, 2, sortBy, year, selectedProviders, getCountry()),
            ])
            if (generation.current !== current) return
            setResults(applySort(deduped([...p1.results, ...p2.results])))
            setTotalPages(p1.totalPages)
            setCurrentPage(Math.min(2, p1.totalPages))
          }
        } else {
          if (hasQuery) {
            const [p1, p2] = await Promise.all([searchMovie(query, 1, year), searchMovie(query, 2, year)])
            if (generation.current !== current) return
            setResults(applySort(deduped([...p1.results, ...p2.results])))
            setTotalPages(p1.totalPages)
            setCurrentPage(Math.min(2, p1.totalPages))
          } else {
            const [p1, p2] = await Promise.all([
              discoverMovies(includedGenres, excludedGenres, 1, sortBy, year, selectedProviders, getCountry()),
              discoverMovies(includedGenres, excludedGenres, 2, sortBy, year, selectedProviders, getCountry()),
            ])
            if (generation.current !== current) return
            setResults(applySort(deduped([...p1.results, ...p2.results])))
            setTotalPages(p1.totalPages)
            setCurrentPage(Math.min(2, p1.totalPages))
          }
        }
      } catch {
        if (generation.current === current) toast.error('Search unavailable. Try again.')
      } finally { if (generation.current === current) setSearching(false) }
    }, hasQuery ? 400 : 200)
    return () => { generation.current++; if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query, includedGenres, excludedGenres, sortBy, yearFilter, selectedProviders, mediaMode])

  function toggleGenre(id: number) {
    if (includedGenres.includes(id)) {
      setIncludedGenres(prev => prev.filter(g => g !== id))
      setExcludedGenres(prev => [...prev, id])
    } else if (excludedGenres.includes(id)) {
      setExcludedGenres(prev => prev.filter(g => g !== id))
    } else {
      setIncludedGenres(prev => [...prev, id])
    }
  }

  function toggleProvider(id: number) {
    setSelectedProviders(prev => prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id])
  }

  async function handleLoadMore() {
    if (loadingMore || searching || !hasMore) return
    const current = generation.current
    setLoadingMore(true)
    try {
      const year = yearFilter.length === 4 ? yearFilter : undefined
      const hasQuery = query.trim().length > 0
      let freshItems: TmdbSearchResult[] = []
      const p1 = currentPage + 1
        const p2 = currentPage + 2
        if (hasQuery) {
          const searchFn = mediaMode === 'tv' ? searchTv : searchMovie
          const fetches = p2 <= totalPages
            ? [searchFn(query, p1, year), searchFn(query, p2, year)]
            : [searchFn(query, p1, year)]
          const pages = await Promise.all(fetches)
          if (current !== generation.current) return
          freshItems = pages.flatMap(p => p.results)
          setResults(prev => applySort(deduped([...prev, ...freshItems])))
          setTotalPages(pages[0].totalPages)
          setCurrentPage(fetches.length === 2 ? p2 : p1)
        } else {
          const discoverFn = mediaMode === 'tv' ? getDiscoverByGenres : discoverMovies
          const fetches = p2 <= totalPages
            ? [discoverFn(includedGenres, excludedGenres, p1, sortBy, year, selectedProviders, getCountry()),
               discoverFn(includedGenres, excludedGenres, p2, sortBy, year, selectedProviders, getCountry())]
            : [discoverFn(includedGenres, excludedGenres, p1, sortBy, year, selectedProviders, getCountry())]
          const pages = await Promise.all(fetches)
          if (current !== generation.current) return
          freshItems = pages.flatMap(p => p.results)
          setResults(prev => applySort(deduped([...prev, ...freshItems])))
          setTotalPages(pages[0].totalPages)
          setCurrentPage(fetches.length === 2 ? p2 : p1)
        }
      if (freshItems.length > 0) setNewItemIds(new Set(freshItems.map(r => r.id)))
    } catch { if (generation.current === current) toast.error('Could not load more titles') }
    finally { if (generation.current === current) setLoadingMore(false) }
  }

  handleLoadMoreRef.current = handleLoadMore

  useEffect(() => {
    if (!hasMore || loadingMore) return
    const sentinel = sentinelRef.current
    const container = scrollRef.current
    if (!sentinel || !container) return
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) handleLoadMoreRef.current() },
      { root: container, rootMargin: '0px 0px 100px 0px', threshold: 0 }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadingMore])

  useEffect(() => {
    if (newItemIds.size === 0) return
    const t = setTimeout(() => setNewItemIds(new Set()), 700)
    return () => clearTimeout(t)
  }, [newItemIds])

  // Populate visible ratings from the same OMDb source used by detail panels.
  useEffect(() => {
    for (const s of allSeries) {
      if (!s.tmdbId) continue
      const key = ratingKey('tv', s.tmdbId)
      if (s.imdbRating) imdbCache.current[key] = s.imdbRating
      if (s.rtRating) rtCache.current[key] = s.rtRating
    }
    for (const m of allMovies) {
      if (!m.tmdbId) continue
      const key = ratingKey('movie', m.tmdbId)
      if (m.imdbRating) imdbCache.current[key] = m.imdbRating
      if (m.rtRating) rtCache.current[key] = m.rtRating
    }
    const nextImdbMap: Record<number, string> = {}
    const nextRtMap: Record<number, string> = {}
    for (const r of results) {
      const key = ratingKey(mediaMode, r.id)
      if (imdbCache.current[key]) nextImdbMap[r.id] = imdbCache.current[key]
      if (rtCache.current[key]) nextRtMap[r.id] = rtCache.current[key]
    }
    setImdbMap(nextImdbMap)
    setRtMap(nextRtMap)
    if (results.length === 0) return
    let cancelled = false
    const getIds = mediaMode === 'tv' ? getExternalIds : getMovieExternalIds
    const toFetch = results.filter(r => !ratingsFetched.current.has(ratingKey(mediaMode, r.id)))
    async function fetchRatings() {
      for (const r of toFetch) {
        if (cancelled) break
        const key = ratingKey(mediaMode, r.id)
        try {
          const ext = await getIds(r.id)
          if (ext.imdb_id && !cancelled) {
            const { imdb, rt } = await getRatings(ext.imdb_id)
            if (imdb && !cancelled) {
              imdbCache.current[key] = imdb
              setImdbMap(prev => ({ ...prev, [r.id]: imdb }))
            }
            if (rt && !cancelled) {
              rtCache.current[key] = rt
              setRtMap(prev => ({ ...prev, [r.id]: rt }))
            }
          }
        } catch { /* ignore */ }
        if (!cancelled) ratingsFetched.current.add(key)
        if (!cancelled) await new Promise(res => setTimeout(res, 150))
      }
    }
    fetchRatings()
    return () => { cancelled = true }
  }, [results, mediaMode, allSeries, allMovies])

  const libraryIds = new Set(
    (mediaMode === 'tv' ? allSeries : allMovies).map(s => s.tmdbId).filter(Boolean) as number[]
  )

  function seriesForPreview(result: TmdbSearchResult): Series {
    const existing = allSeries.find(s => s.tmdbId === result.id)
    if (existing) return existing
    return {
      tmdbId: result.id, genreIds: result.genre_ids,
      title: result.name,
      status: 'plantowatch',
      posterPath: result.poster_path,
      overview: result.overview,
      firstAirDate: result.first_air_date,
      lastAirDate: null,
      numberOfSeasons: result.number_of_seasons ?? null,
      notes: '',
      nextEpisodeDate: null,
      nextEpisodeName: null,
      imdbRating: imdbMap[result.id] ?? null,
      rtRating: rtMap[result.id] ?? null,
      futureDates: null,
      addedAt: new Date(),
      updatedAt: new Date(),
    }
  }

  function movieForPreview(result: TmdbSearchResult): Movie {
    const existing = allMovies.find(m => m.tmdbId === result.id)
    if (existing) return existing
    return {
      tmdbId: result.id, genreIds: result.genre_ids,
      title: result.name,
      status: 'plantowatch',
      posterPath: result.poster_path,
      overview: result.overview,
      releaseDate: result.first_air_date ?? null,
      runtime: null,
      notes: '',
      imdbRating: imdbMap[result.id] ?? null,
      rtRating: rtMap[result.id] ?? null,
      addedAt: new Date(),
      updatedAt: new Date(),
    }
  }

  async function handleAdd(result: TmdbSearchResult) {
    if (libraryIds.has(result.id)) { toast.error('Already in your library'); return }
    setAddingId(result.id)
    try {
      if (mediaMode === 'tv') {
        const todayStr = localDate()
        await addSeries({
          tmdbId: result.id, genreIds: result.genre_ids,
          title: result.name,
          status: !result.first_air_date || result.first_air_date > todayStr ? 'plantowatch' : 'watching',
          posterPath: result.poster_path,
          overview: result.overview,
          firstAirDate: result.first_air_date,
          lastAirDate: null,
          numberOfSeasons: result.number_of_seasons ?? null,
          notes: '',
          nextEpisodeDate: null,
          nextEpisodeName: null,
          imdbRating: imdbMap[result.id] ?? null,
          rtRating: rtMap[result.id] ?? null,
          futureDates: null,
          addedAt: new Date(),
          updatedAt: new Date(),
        })
        toast.success(`"${result.name}" added to Watchlist`)
        onSeriesAdded()
      } else {
        await addMovie({
          tmdbId: result.id, genreIds: result.genre_ids,
          title: result.name,
          status: 'plantowatch',
          posterPath: result.poster_path,
          overview: result.overview,
          releaseDate: result.first_air_date ?? null,
          runtime: null,
          notes: '',
          imdbRating: imdbMap[result.id] ?? null,
          rtRating: rtMap[result.id] ?? null,
          addedAt: new Date(),
          updatedAt: new Date(),
        })
        toast.success(`"${result.name}" added to Watchlist`)
        onMovieAdded()
      }
    } catch { toast.error('Could not add this title. Refresh and retry.') }
    finally { setAddingId(null) }
  }

  function applySort(items: TmdbSearchResult[]): TmdbSearchResult[] {
    return [...items].sort((a, b) => {
      if (sortBy === 'vote_average.desc') return (b.vote_average ?? 0) - (a.vote_average ?? 0)
      if (sortBy === 'popularity.desc') return (b.popularity ?? 0) - (a.popularity ?? 0)
      if (sortBy === 'first_air_date.desc') return (b.first_air_date ?? '').localeCompare(a.first_air_date ?? '')
      if (sortBy === 'first_air_date.asc') return (a.first_air_date ?? '').localeCompare(b.first_air_date ?? '')
      return 0
    })
  }

  const visibleResults = hideInLibrary ? results.filter(r => !libraryIds.has(r.id)) : results
  const isLoading = searching

  let sectionLabel = ''
  const SectionIcon = Sparkles
  if (noQuery && (!noGenreFilter || !noProviderFilter)) {
    const genreParts = [
      ...includedGenres.map(id => genres.find(g => g.id === id)?.label ?? ''),
      ...excludedGenres.map(id => `not ${genres.find(g => g.id === id)?.label ?? ''}`),
    ].filter(Boolean)
    const providerParts = selectedProviders
      .map(id => availableProviders.find(p => p.provider_id === id)?.provider_name ?? '')
      .filter(Boolean)
    let label = 'Top rated'
    if (genreParts.length > 0) label += ' · ' + genreParts.join(', ')
    if (providerParts.length > 0) label += ' on ' + providerParts.join(', ')
    sectionLabel = label
  }

  const activeFilterCount = [
    includedGenres.length > 0 || excludedGenres.length > 0,
    selectedProviders.length > 0,
    yearFilter.length === 4,
    hideInLibrary,
  ].filter(Boolean).length

  function clearFilters() {
    setIncludedGenres([])
    setExcludedGenres([])
    setSelectedProviders([])
    setYearFilter('')
    setHideInLibrary(false)
  }

  function AddButton({ r }: { r: TmdbSearchResult }) {
    const inLib = libraryIds.has(r.id)
    if (inLib) {
      return (
        <div className="absolute top-1.5 right-1.5 w-5 h-5 flex items-center justify-center rounded bg-[var(--color-accent)]/80">
          <span className="text-[9px] text-white font-bold">✓</span>
        </div>
      )
    }
    return (
      <button
        aria-label={`Add ${r.name}`} onClick={e => { e.stopPropagation(); handleAdd(r) }}
        disabled={addingId === r.id}
        className="absolute top-1.5 right-1.5 w-9 h-9 flex items-center justify-center rounded-lg bg-black/80 text-[var(--color-accent)] border border-white/15 active:bg-[rgba(var(--accent-rgb),0.5)] transition-colors disabled:opacity-50"
      >
        {addingId === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
      </button>
    )
  }

  return (
    <div className="flex flex-col h-full bg-black">

      {/* Sticky header — single row */}
      <div className="shrink-0 bg-black z-10">
        <div className="flex items-center gap-2 px-4 pt-2 pb-3">

          {/* TV / Films segment */}
          <div className="flex bg-[#1C1C1E] rounded-lg p-0.5 h-8 shrink-0">
            {(['tv', 'movie'] as const).map(mode => (
              <button
                key={mode}
                onClick={() => switchMediaMode(mode)}
                className={`flex items-center px-3 rounded-[6px] text-[11px] font-semibold transition-colors ${
                  mediaMode === mode ? 'bg-[#2C2C2E] text-[#F5F5F7]' : 'text-[#48484A]'
                }`}
              >
                {mode === 'tv' ? 'TV' : 'Films'}
              </button>
            ))}
          </div>

          {/* Search input */}
          <div className="flex-1 flex items-center bg-[#1C1C1E] rounded-xl border border-white/8 focus-within:border-white/20 transition-colors pl-3 pr-2 gap-2 min-w-0">
            {searching && query.trim() ? (
              <Loader2 className="w-4 h-4 text-[#48484A] shrink-0 animate-spin" />
            ) : (
              <Search className="w-4 h-4 text-[#48484A] shrink-0" />
            )}
            <input aria-label="Search titles"
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={mediaMode === 'tv' ? 'Search TV shows...' : 'Search films...'}
              style={{ fontSize: 15 }}
              className="flex-1 bg-transparent text-[#F5F5F7] placeholder:text-[#48484A] outline-none py-[3px] min-w-0"
            />
            {query && (
              <button aria-label="Clear search" onClick={() => setQuery('')} className="shrink-0 p-1">
                <X className="w-3.5 h-3.5 text-[#48484A]" />
              </button>
            )}
          </div>

          {/* Filters icon button */}
          <button aria-label="Filter search"
            onClick={() => setShowFilterSheet(true)}
            className={`relative shrink-0 w-8 h-8 flex items-center justify-center rounded-xl border transition-colors ${
              activeFilterCount > 0
                ? 'bg-[rgba(var(--accent-rgb),0.12)] border-[rgba(var(--accent-rgb),0.35)] text-[var(--color-accent)]'
                : 'bg-[#1C1C1E] border-white/8 text-[#8E8E93]'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            {activeFilterCount > 0 && (
              <span className="absolute -top-1 -right-1 bg-[var(--color-accent)] text-white text-[9px] font-bold min-w-[14px] h-3.5 px-0.5 rounded-full flex items-center justify-center">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain min-h-0">

        {/* Section label (filter-only browse) */}
        {sectionLabel && (
          <div className="flex items-center gap-2 px-4 pt-3 pb-1">
            <SectionIcon className="w-4.5 h-4.5 text-[var(--color-accent)] shrink-0" />
            <h2 className="text-sm font-bold text-[#F5F5F7] flex-1 truncate">{sectionLabel}</h2>
            {isLoading && <Loader2 className="w-3.5 h-3.5 text-[#48484A] animate-spin shrink-0" />}
          </div>
        )}

        {/* Loading spinner */}
        {isLoading && visibleResults.length === 0 && (
          <div className="flex justify-center py-12">
            <Loader2 className="w-6 h-6 text-[#48484A] animate-spin" />
          </div>
        )}

        {/* No results */}
        {!isLoading && visibleResults.length === 0 && (
          <div className="flex flex-col items-center justify-center h-40 text-center px-6">
            <p className="text-sm text-[#48484A]">{query.trim() ? `No results for “${query}”` : 'No matching titles. Try changing your filters.'}</p>
          </div>
        )}

        {/* List view */}
        {visibleResults.length > 0 && viewMode === 'list' && (
          <div className="pb-6">
            {visibleResults.map(r => {
              const imdbRating = imdbMap[r.id]
              const rtRating = rtMap[r.id]
              return (
                <div
                  key={r.id}
                  className="flex items-center gap-3 px-4 border-b border-white/5"
                  style={newItemIds.has(r.id) ? { animation: 'fadeInUp 0.35s ease both' } : undefined}
                >
                  <button
                    onClick={() => mediaMode === 'tv' ? onSelect(seriesForPreview(r)) : onMovieSelect(movieForPreview(r))}
                    className="flex items-center gap-3 flex-1 min-w-0 py-3 text-left active:opacity-70 transition-opacity"
                  >
                    <div className="w-10 h-[60px] rounded-lg shrink-0 overflow-hidden bg-[#1C1C1E]">
                      {r.poster_path && (
                        <img src={posterUrl(r.poster_path, 'w185') ?? ''} alt={r.name} className="w-full h-full object-cover" loading="lazy" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-[#F5F5F7] leading-snug truncate">{r.name}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <p className="text-xs text-[#48484A]">{r.first_air_date ? (mediaMode === 'movie' ? formatAirDate(r.first_air_date) : r.first_air_date.slice(0, 4)) : 'Unknown year'}</p>
                        <RatingBadges imdb={imdbRating} rt={rtRating} />
                      </div>
                    </div>
                  </button>
                  <AddButton r={r} />
                </div>
              )
            })}
          </div>
        )}

        {/* Grid view */}
        {visibleResults.length > 0 && viewMode !== 'list' && (
          <div className={`poster-grid px-4 pt-2 pb-6 grid gap-2.5 ${viewMode === 'big' ? 'grid-cols-2' : 'grid-cols-3 sm:grid-cols-4'}`}>
            {visibleResults.map(r => {
              const imdbRating = imdbMap[r.id]
              const rtRating = rtMap[r.id]
              return (
                <div className="relative" key={r.id}>
                <button aria-label={r.name}
                  onClick={() => mediaMode === 'tv' ? onSelect(seriesForPreview(r)) : onMovieSelect(movieForPreview(r))}
                  className="w-full relative text-left active:opacity-70 transition-opacity"
                  style={newItemIds.has(r.id) ? { animation: 'fadeInUp 0.35s ease both' } : undefined}
                >
                  <div className="aspect-[2/3] rounded-2xl overflow-hidden bg-[#1C1C1E] relative">
                    {r.poster_path ? (
                      <img src={posterUrl(r.poster_path, 'w342') ?? ''} alt={r.name} className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center p-2">
                        <span className="text-[10px] text-[#48484A] text-center">{r.name}</span>
                      </div>
                    )}
                    <RatingBadges overlay imdb={imdbRating} rt={rtRating} />
                  </div>
                </button>
                <AddButton r={r} />
                </div>
              )
            })}
          </div>
        )}

        {hasMore && <div ref={sentinelRef} className="h-px" />}
        {loadingMore && (
          <div className="flex justify-center py-4">
            <Loader2 className="w-5 h-5 text-[#48484A] animate-spin" />
          </div>
        )}
      </div>

      {/* Unified filter sheet */}
      {showFilterSheet && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setShowFilterSheet(false)} />
          <div
            role="dialog" aria-modal="true" aria-label="Search filters" className="fixed left-0 right-0 bottom-0 z-40 bg-[#1C1C1E] rounded-t-2xl shadow-2xl border-t border-white/8 overflow-y-auto"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 16px)', maxHeight: '85vh' }}
          >
            {/* Header */}
            <div className="sticky top-0 bg-[#1C1C1E] flex items-center justify-between px-4 pt-4 pb-3 border-b border-white/6 z-10">
              <span className="text-sm font-semibold text-[#F5F5F7]">Filters</span>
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

            {/* Sort by */}
            <div className="px-4 pt-4 pb-4">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide mb-2.5">Sort by</p>
              <div className="flex flex-wrap gap-2">
                {([
                  { value: 'vote_average.desc', label: 'Top Rated' },
                  { value: 'popularity.desc', label: 'Popular' },
                  { value: 'first_air_date.desc', label: 'Newest' },
                  { value: 'first_air_date.asc', label: 'Oldest' },
                ] as const).map(o => (
                  <button
                    key={o.value}
                    onClick={() => setSortBy(o.value)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      sortBy === o.value ? 'bg-[var(--color-accent)] text-white' : 'bg-[#2C2C2E] text-[#8E8E93] active:bg-[#383838]'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Genre */}
            <div className="px-4 pt-2 pb-4 border-t border-white/6">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide mb-2.5">Genre</p>
              <div className="flex flex-wrap gap-2">
                {genres.map(g => {
                  const isIncluded = includedGenres.includes(g.id)
                  const isExcluded = excludedGenres.includes(g.id)
                  return (
                    <button
                      key={g.id}
                      onClick={() => toggleGenre(g.id)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors border ${
                        isIncluded
                          ? 'bg-[rgba(var(--accent-rgb),0.12)] border-[rgba(var(--accent-rgb),0.4)] text-[var(--color-accent)]'
                          : isExcluded
                          ? 'bg-[rgba(251,113,133,0.12)] border-[rgba(251,113,133,0.4)] text-[#FB7185]'
                          : 'bg-[#2C2C2E] border-transparent text-[#8E8E93] active:bg-[#383838]'
                      }`}
                    >
                      {isIncluded ? '✓ ' : isExcluded ? '✕ ' : ''}{g.label}
                    </button>
                  )
                })}
              </div>
              <p className="text-[10px] text-[#48484A] mt-2.5">Tap once to include · tap again to exclude · tap again to clear</p>
            </div>

            {/* Year */}
            <div className="px-4 pt-2 pb-4 border-t border-white/6 flex items-center justify-between">
              <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide">Year</p>
              <div className="relative">
                <select
                  value={yearFilter}
                  onChange={e => setYearFilter(e.target.value)}
                  className={`appearance-none bg-[#2C2C2E] border rounded-lg pl-3 pr-7 py-2 text-xs font-medium outline-none transition-colors ${
                    yearFilter ? 'border-[rgba(var(--accent-rgb),0.4)] text-[var(--color-accent)]' : 'border-white/8 text-[#8E8E93]'
                  }`}
                >
                  <option value="" className="bg-[#111111]">Any year</option>
                  {Array.from({ length: new Date().getFullYear() + 3 - 1950 + 1 }, (_, i) => new Date().getFullYear() + 3 - i).map(y => (
                    <option key={y} value={String(y)} className="bg-[#111111]">{y}</option>
                  ))}
                </select>
                <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-[#48484A] pointer-events-none" />
              </div>
            </div>

            {/* New only */}
            <div className="px-4 pt-2 pb-4 border-t border-white/6 flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-[#F5F5F7]">New only</p>
                <p className="text-[11px] text-[#48484A] mt-0.5">Hide titles already in your library</p>
              </div>
              <button
                onClick={() => setHideInLibrary(prev => !prev)}
                className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${hideInLibrary ? 'bg-[var(--color-accent)]' : 'bg-[#2C2C2E]'}`}
              >
                <span className={`absolute top-[3px] w-[22px] h-[22px] rounded-full bg-white shadow transition-all ${hideInLibrary ? 'left-[22px]' : 'left-[3px]'}`} />
              </button>
            </div>

            {/* Platforms */}
            {availableProviders.length > 0 && (
              <div className="px-4 pt-2 pb-4 border-t border-white/6">
                <div className="flex items-center justify-between mb-2.5">
                  <p className="text-[11px] font-semibold text-[#48484A] uppercase tracking-wide">Platforms</p>
                  {selectedProviders.length > 0 && (
                    <button onClick={() => setSelectedProviders([])} className="text-[11px] text-[var(--color-accent)] font-medium">
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {sortedProviders.map(p => {
                    const isSelected = selectedProviders.includes(p.provider_id)
                    return (
                      <button
                        key={p.provider_id}
                        onClick={() => toggleProvider(p.provider_id)}
                        title={p.provider_name}
                        className={`w-9 h-9 rounded-xl overflow-hidden border-2 transition-all active:opacity-70 ${
                          isSelected ? 'border-[var(--color-accent)]' : 'border-transparent opacity-40'
                        }`}
                      >
                        <img src={`${IMG_BASE}/original${p.logo_path}`} alt={p.provider_name} className="w-full h-full object-cover" />
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
