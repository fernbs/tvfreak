import { PicksProvider } from './components/Recommendations'
import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react'
import { AnimatePresence } from 'framer-motion'
import { Settings, Grid2X2, Grid3X3, List } from 'lucide-react'
import { useViewMode, type ViewMode } from './lib/useViewMode'
import {
  ACCESS_REQUIRED, setLibraryKey, getAllSeries, getDuplicates, getAllMovies, type DuplicateGroup,
  getLibraryVersion, SYNC_INTERVAL, type LibraryVersion,
} from './lib/api'
import { LISTS_CHANGED } from './components/ListChips'
import { refreshLibrary } from './lib/refresh'
import type { Series, Movie } from './types'
import { BottomNav, PhoneMenu } from './components/BottomNav'
import type { Tab } from './components/BottomNav'
import { HomeTab } from './components/HomeTab'
import { DetailPanel } from './components/DetailPanel'
import { MovieDetailPanel } from './components/MovieDetailPanel'
import { DuplicateModal } from './components/DuplicateModal'
import { MigrationModal, MIGRATION_KEY } from './components/MigrationModal'
import { MovieImportBanner, MovieImportSheet, useMovieImport } from './components/MovieImportSheet'
import { SettingsModal } from './components/SettingsModal'
import { TVFreakIcon } from './components/TVFreakIcon'

const StatsTab = lazy(() => import('./components/StatsTab').then(m => ({ default: m.StatsTab })))
const DiscoverTab = lazy(() => import('./components/DiscoverTab').then(m => ({ default: m.DiscoverTab })))
const SearchTab = lazy(() => import('./components/SearchTab').then(m => ({ default: m.SearchTab })))
const LibraryTab = lazy(() => import('./components/LibraryTab').then(m => ({ default: m.LibraryTab })))
const TAB_TITLES: Record<Tab, string> = {
  home: 'TVFREAK',
  library: 'Library',
  search: 'Search',
  stats: 'Stats',
  discover: 'Discover',
}

const GRID_TABS: Tab[] = ['home', 'search', 'library']

export default function App() {
  const [tab, setTab] = useState<Tab>('home')
  const [showSettings, setShowSettings] = useState(false)
  const [homeViewMode, setHomeViewMode] = useViewMode('tvfreak-view-mode-home')
  const [libraryViewMode, setLibraryViewMode] = useViewMode('tvfreak-view-mode-library')
  const [searchViewMode, setSearchViewMode] = useViewMode('tvfreak-view-mode-search')
  const viewModeMap = { home: homeViewMode, library: libraryViewMode, search: searchViewMode } as const
  const setViewModeMap = { home: setHomeViewMode, library: setLibraryViewMode, search: setSearchViewMode } as const
  const viewMode = viewModeMap[tab as keyof typeof viewModeMap] ?? homeViewMode
  const setViewMode = setViewModeMap[tab as keyof typeof setViewModeMap] ?? setHomeViewMode
  const [allSeries, setAllSeries] = useState<Series[]>([])
  const [historyRevision, setHistoryRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [locked, setLocked] = useState<'required' | 'invalid' | null>(null)
  const [workerError, setWorkerError] = useState(false)
  const [movieError, setMovieError] = useState(false)
  const pendingSeries = useRef(0)
  const pendingMovies = useRef(0)
  const refresh = useRef<AbortController | null>(null)
  const [seriesStack, setSeriesStack] = useState<Series[]>([])
  const selected = seriesStack[seriesStack.length - 1] ?? null
  const [allMovies, setAllMovies] = useState<Movie[]>([])
  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null)

  const movieImport = useMovieImport(allMovies.length)

  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([])
  const [showDuplicates, setShowDuplicates] = useState(false)
  const [showMigration, setShowMigration] = useState(false)
  const [migrationDone, setMigrationDone] = useState(() => localStorage.getItem(MIGRATION_KEY) === 'true')

  const loadSeries = useCallback(async (silent = false) => {
    const id = ++pendingSeries.current
    try {
      const data = await getAllSeries()
      if (id !== pendingSeries.current) return
      setAllSeries(data)
      setHistoryRevision(id)
      setWorkerError(false)
      return data
    } catch {
      if (!silent && id === pendingSeries.current) setWorkerError(true)
    }
  }, [])

  const loadMovies = useCallback(async (silent = false) => {
    const id = ++pendingMovies.current
    try {
      const data = await getAllMovies()
      if (id !== pendingMovies.current) return
      setAllMovies(data)
      setMovieError(false)
      return data
    } catch {
      if (!silent && id === pendingMovies.current) setMovieError(true)
    }
  }, [])

  const reload = useCallback(async () => {
    refresh.current?.abort()
    const controller = new AbortController()
    refresh.current = controller
    const [series, movies] = await Promise.all([loadSeries(),loadMovies()])
    if (controller.signal.aborted) return
    setLoading(false)
    if (series) getDuplicates().then(data => {
      if (!controller.signal.aborted) setDuplicates(data)
    }).catch(() => {})
    void refreshLibrary(series ?? [],movies ?? [],controller.signal,
      (row, changes) => setAllSeries(prev => prev.map(item => item === row ? {...item, ...changes} : item)),
      (row, changes) => setAllMovies(prev => prev.map(item => item === row ? {...item, ...changes} : item)),
    )
    return { series, movies }
  }, [loadMovies, loadSeries])

  useEffect(() => {
    if (locked) return
    let active = true
    let busy = false
    let initialized = false
    let applied: Partial<LibraryVersion> = {}
    const lock = (event: Event) => {
      active = false
      pendingSeries.current++
      pendingMovies.current++
      refresh.current?.abort()
      setLocked((event as CustomEvent<boolean>).detail ? 'invalid' : 'required')
    }
    const sync = async (full = false) => {
      if (!active || busy || document.hidden || (!navigator.onLine && initialized)) return
      busy = true
      try {
        // Read the stamp first so a TV write during loading is seen on the next tick.
        const next = await getLibraryVersion().catch(() => null)
        if (!active || document.hidden) return
        if (full || !initialized) {
          const result = await reload()
          if (!active) return
          if (initialized && next?.lists !== applied.lists) window.dispatchEvent(new Event(LISTS_CHANGED))
          applied = {
            series: result?.series && next?.series,
            movies: result?.movies && next?.movies,
            lists: next?.lists,
          }
          initialized = true
          return
        }
        if (!next) return
        if (next.lists !== applied.lists) {
          window.dispatchEvent(new Event(LISTS_CHANGED))
          applied.lists = next.lists
        }
        // Leave failed or superseded reads pending for the next check.
        await Promise.all([
          next.series !== applied.series && loadSeries(true).then(rows => { if (rows) applied.series = next.series }),
          next.movies !== applied.movies && loadMovies(true).then(rows => { if (rows) applied.movies = next.movies }),
        ])
      } finally { busy = false }
    }
    window.addEventListener(ACCESS_REQUIRED,lock)
    const resume = () => { void sync(true) }
    resume()
    const interval = window.setInterval(() => void sync(), SYNC_INTERVAL)
    const restore = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      active = false
      window.clearInterval(interval)
      refresh.current?.abort()
      window.removeEventListener('pageshow', restore)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener(ACCESS_REQUIRED,lock)
      window.removeEventListener('online', resume)
    }
  }, [locked, reload, loadSeries, loadMovies])

  function openSeries(s: Series) { setSeriesStack([s]) }
  function pushSeries(s: Series) { setSeriesStack(prev => [...prev, s]) }
  function popSeries() { setSeriesStack(prev => prev.slice(0, -1)) }
  const currentSeries = selected && (allSeries.find(s => selected.id ? s.id === selected.id : s.tmdbId && s.tmdbId === selected.tmdbId) ?? selected)
  const currentMovie = selectedMovie && (allMovies.find(m => selectedMovie.id ? m.id === selectedMovie.id : m.tmdbId && m.tmdbId === selectedMovie.tmdbId) ?? selectedMovie)

  async function handleDuplicateResolved() {
    await loadSeries()
    const dupes = await getDuplicates()
    setDuplicates(dupes)
  }

  if (locked) return (
    <form className="m-auto w-full max-w-sm p-6 space-y-4" onSubmit={event => {
      event.preventDefault()
      setLibraryKey(String(new FormData(event.currentTarget).get('key')))
      setLocked(null)
      setLoading(true)
    }}>
      <TVFreakIcon size={40} />
      <h1 className="text-xl font-bold">Unlock TVFREAK</h1>
      <label className="block">Library access key
        <input autoFocus required type="password" name="key" className="w-full p-3 mt-2 rounded-xl bg-white/10" />
      </label>
      {locked === 'invalid' && <p role="alert">This key was rejected. Try again.</p>}
      <button className="spotlight-action" type="submit">Unlock library</button>
    </form>
  )

  return (
    <div className="app-shell flex flex-col h-full overflow-hidden">
      <header className="masthead">
        <button className="wordmark" aria-label="TVFREAK home" onClick={() => setTab('home')}>
          <TVFreakIcon size={32} /> <span>TV<span>FREAK</span></span>
        </button>
        {tab !== 'home' && <h1 className="page-name">{TAB_TITLES[tab]}</h1>}
        <div className="flex items-center gap-1.5">
          {GRID_TABS.includes(tab) && (
            <div className="flex items-center gap-0.5 bg-white/5 rounded-lg p-0.5">
              {([['big', Grid2X2], ['small', Grid3X3], ['list', List]] as [ViewMode, typeof Grid2X2][]).map(([mode, Icon]) => (
                <button
                  key={mode} aria-pressed={mode === viewMode}
                  aria-label={mode === 'big' ? 'Large posters' : mode === 'small' ? 'Compact posters' : 'List view'}
                  onClick={() => setViewMode(mode)}
                  className={`view-option rounded-lg transition-colors ${viewMode === mode ? 'bg-[#2C2C2E] text-[#F5F5F7]' : 'text-[#48484A]'}`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              ))}
            </div>
          )}
          <button
            aria-label="Settings" onClick={() => setShowSettings(true)}
            className="w-10 h-10 flex items-center justify-center rounded-xl active:bg-white/5 transition-colors"
          >
            <Settings className="w-[18px] h-[18px] text-[#48484A]" />
          </button>
          <PhoneMenu active={tab} onChange={setTab} />
        </div>
      </header>

      {/* Worker unreachable banner */}
      {(workerError || movieError) && !loading && (
        <div className="shrink-0 flex items-center gap-2 px-4 py-2.5 bg-rose-500/8 border-b border-rose-500/15">
          <div className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
          <p className="text-xs text-rose-400/90 flex-1">Couldn’t refresh {workerError && movieError ? 'your library' : workerError ? 'your series' : 'your films'}.</p>
          <button
            onClick={() => void reload()}
            className="text-xs text-rose-400/60 underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      <PicksProvider reload={async () => { await reload() }} series={allSeries} movies={allMovies} enabled={!loading && !workerError && !movieError}
        openSeries={openSeries} openMovie={setSelectedMovie}>
      {/* Tab content */}
      <main className="flex-1 overflow-hidden min-h-0">
        <Suspense fallback={<p role="status" className="p-5">Loading…</p>}>
        {tab === 'home' && (
          <HomeTab onExplore={() => setTab('discover')} onSearch={() => setTab('search')} series={allSeries} loading={loading} onSelect={openSeries} allMovies={allMovies} onMovieSelect={setSelectedMovie} viewMode={viewMode} />
        )}
        {tab === 'library' && (
          <LibraryTab
            series={allSeries}
            loading={loading}
            onSelect={openSeries}
            duplicates={duplicates}
            onShowDuplicates={() => setShowDuplicates(true)}
            migrationDone={migrationDone}
            onShowMigration={() => setShowMigration(true)}
            allMovies={allMovies}
            onMovieSelect={setSelectedMovie}
            viewMode={viewMode}
            importBanner={movieImport.showBanner && !movieError && !loading && !import.meta.env.BASE_URL.includes('/alfon/') ? (
              <MovieImportBanner onOpen={movieImport.openSheet} count={movieImport.matchCount} />
            ) : null}
          />
        )}
        {tab === 'search' && (
          <SearchTab
            onSeriesAdded={loadSeries}
            allSeries={allSeries}
            onSelect={openSeries}
            allMovies={allMovies}
            onMovieAdded={loadMovies}
            onMovieSelect={setSelectedMovie}
            viewMode={viewMode}
          />
        )}
        {tab === 'stats' && (
          <StatsTab allSeries={allSeries} allMovies={allMovies} historyRevision={historyRevision} />
        )}
        {tab === 'discover' && (
          <DiscoverTab
            allSeries={allSeries}
            allMovies={allMovies}
            onSeriesAdded={loadSeries}
            onMovieAdded={loadMovies}
          />
        )}
        </Suspense>
      </main>

      {/* Bottom navigation */}
      <BottomNav active={tab} onChange={setTab} />

      {/* Overlays */}
      <DetailPanel
        key={'series-' + (currentSeries?.tmdbId ?? currentSeries?.id)}
        series={currentSeries}
        onClose={popSeries}
        onUpdated={loadSeries}
        onSelect={pushSeries}
      />

      <MovieDetailPanel
        key={'movie-' + (currentMovie?.tmdbId ?? currentMovie?.id)}
        movie={currentMovie}
        onClose={() => setSelectedMovie(null)}
        onUpdated={loadMovies}
        onSelect={setSelectedMovie}
      />

      {movieImport.sheetOpen && (
        <MovieImportSheet
          onClose={movieImport.closeSheet}
          onImportDone={() => { movieImport.onImportDone(); loadMovies() }}
        />
      )}

      <AnimatePresence>
        {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
      </AnimatePresence>

      <AnimatePresence>
        {showDuplicates && (
          <DuplicateModal
            groups={duplicates}
            onClose={() => setShowDuplicates(false)}
            onResolved={handleDuplicateResolved}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showMigration && (
          <MigrationModal
            onClose={() => setShowMigration(false)}
            onDone={() => { setMigrationDone(true); void loadSeries() }}
          />
        )}
      </AnimatePresence>
      </PicksProvider>
    </div>
  )
}
