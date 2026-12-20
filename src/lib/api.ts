import type { Series, WatchedEpisode, Movie, MovieList, MovieListItem } from '../types'

const BASE = (import.meta.env.VITE_WORKER_URL ?? 'http://localhost:8787').replace(/\/$/, '')

export const ACCESS_REQUIRED = 'tvfreak:access-required'
let accessKey = ''
export function setLibraryKey(value: string) { accessKey = value.trim() }

async function request(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const headers = new Headers(init?.headers)
    const key = accessKey
    if (key) headers.set('Authorization', 'Bearer ' + key)
    const res = await fetch(url, { ...init, headers, signal: controller.signal, cache: 'no-store' })
    if (res.status === 401 && key === accessKey) {
      window.dispatchEvent(new CustomEvent(ACCESS_REQUIRED, { detail: Boolean(key) }))
    }
    if (!res.ok) throw new Error(res.status === 409 ? 'Library changed. Refresh and try again.' : `HTTP ${res.status}`)
    return res
  } finally { clearTimeout(timer) }
}

function arrayField(raw: unknown): unknown[] | null {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(value) ? value : null
  } catch { return null }
}

function parseSeries(row: Record<string, unknown>): Series {
  const rawDates = row.futureDates as string | null
  return {
    ...row,
    genreIds: arrayField(row.genreIds)?.filter(Number.isInteger),
    nextEpisodeDate: (row.nextEpisodeDate as string | null) ?? null,
    nextEpisodeName: (row.nextEpisodeName as string | null) ?? null,
    imdbRating: (row.imdbRating as string | null) ?? null,
    rtRating: (row.rtRating as string | null) ?? null,
    futureDates: arrayField(rawDates)?.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) ?? null,
    addedAt: new Date(row.addedAt as string),
    updatedAt: new Date(row.updatedAt as string),
  } as Series
}

function parseWatchedEpisode(row: Record<string, unknown>): WatchedEpisode {
  return {
    ...row,
    watchedAt: new Date(row.watchedAt as string),
  } as WatchedEpisode
}

export async function getAllSeries(): Promise<Series[]> {
  const res = await request(`${BASE}/api/series`)
  const data: Record<string, unknown>[] = await res.json()
  return data.map(parseSeries)
}

export async function getSeriesById(id: number): Promise<Series | undefined> {
  const res = await request(`${BASE}/api/series/${id}`)
  const data: Record<string, unknown> = await res.json()
  return parseSeries(data)
}

export async function addSeries(series: Omit<Series, 'id'>): Promise<number> {
  const body: Record<string, unknown> = {
    ...series,
    addedAt: series.addedAt.toISOString(),
    updatedAt: series.updatedAt.toISOString(),
  }
  if (body.genreIds) body.genreIds = JSON.stringify(body.genreIds)
  if (Array.isArray(body.futureDates)) body.futureDates = JSON.stringify(body.futureDates)
  const res = await request(`${BASE}/api/series`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data: { id: number } = await res.json()
  return data.id
}

export async function getExistingTitles(): Promise<Set<string>> {
  const res = await request(`${BASE}/api/series/titles`)
  const titles: string[] = await res.json()
  return new Set(titles)
}

export async function updateSeries(id: number, changes: Partial<Series>, expectedUpdatedAt?: Date): Promise<Series | undefined> {
  const body: Record<string, unknown> = { ...changes, expectedUpdatedAt: expectedUpdatedAt?.toISOString() }
  if (!expectedUpdatedAt && Object.keys(changes).some(key => !['imdbRating','rtRating','genreIds'].includes(key))) body.updatedAt = new Date().toISOString()
  if (body.addedAt instanceof Date) body.addedAt = (body.addedAt as Date).toISOString()
  if (body.genreIds) body.genreIds = JSON.stringify(body.genreIds)
  if (Array.isArray(body.futureDates)) body.futureDates = JSON.stringify(body.futureDates)
  const res = await request(`${BASE}/api/series/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const { series } = await res.json()
  return series ? parseSeries(series) : undefined
}

export async function deleteSeries(id: number): Promise<void> {
  await request(`${BASE}/api/series/${id}`, { method: 'DELETE' })
}

export async function getWatchedEpisodes(seriesId: number): Promise<WatchedEpisode[]> {
  const res = await request(`${BASE}/api/series/${seriesId}/watched`)
  const data: Record<string, unknown>[] = await res.json()
  return data.map(parseWatchedEpisode)
}

export async function unmarkEpisode(
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number
): Promise<boolean> {
  const res = await request(`${BASE}/api/series/${seriesId}/watched/toggle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seasonNumber, episodeNumber, watched: false }),
  })
  const data: { watched: boolean } = await res.json()
  return data.watched
}

export async function bulkMarkEpisodes(
  seriesId: number,
  episodes: { seasonNumber: number; episodeNumber: number }[]
): Promise<void> {
  await request(`${BASE}/api/series/${seriesId}/watched/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episodes }),
  })
}

export async function unmarkSeasonEpisodes(seriesId: number, seasonNumber: number): Promise<void> {
  await request(`${BASE}/api/series/${seriesId}/watched/season/${seasonNumber}`, {
    method: 'DELETE',
  })
}

export async function isDbEmpty(): Promise<boolean> {
  const series = await getAllSeries()
  return series.length === 0
}

export interface DuplicateGroup {
  series: Series[]
  reason: string
}

export async function getDuplicates(): Promise<DuplicateGroup[]> {
  const res = await request(`${BASE}/api/series/duplicates`)
  const data: { series: Record<string, unknown>[]; reason: string }[] = await res.json()
  return data.map(g => ({
    reason: g.reason,
    series: g.series.map(parseSeries),
  }))
}

export interface AppStats {
  totalEpisodes: number
  activityByDate: { date: string; count: number }[]
  topSeries: { seriesId: number; title: string; episodeCount: number }[]
}

export async function getAppStats(): Promise<AppStats> {
  const res = await request(`${BASE}/api/stats`)
  const data = await res.json()
  return {
    totalEpisodes: data.totalEpisodes ?? 0,
    activityByDate: Array.isArray(data.activityByDate) ? data.activityByDate : [],
    topSeries: Array.isArray(data.topSeries) ? data.topSeries : [],
  }
}

export async function resolveDuplicate(keepId: number, removeId: number): Promise<void> {
  await request(`${BASE}/api/series/resolve-duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keepId, removeId }),
  })
}

// ── Movie CRUD ───────────────────────────────────────────────────────────────

function parseMovie(row: Record<string, unknown>): Movie {
  return {
    ...row,
    genreIds: arrayField(row.genreIds)?.filter(Number.isInteger),
    imdbRating: (row.imdbRating as string | null) ?? null,
    rtRating: (row.rtRating as string | null) ?? null,
    addedAt: new Date(row.addedAt as string),
    updatedAt: new Date(row.updatedAt as string),
  } as Movie
}

export async function getAllMovies(): Promise<Movie[]> {
  const res = await request(`${BASE}/api/movies`)
  const data: Record<string, unknown>[] = await res.json()
  return data.map(parseMovie)
}

export async function addMovie(movie: Omit<Movie, 'id'>): Promise<number> {
  const res = await request(`${BASE}/api/movies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...movie,
      genreIds: JSON.stringify(movie.genreIds),
      addedAt: movie.addedAt.toISOString(),
      updatedAt: movie.updatedAt.toISOString(),
    }),
  })
  const data: { id: number } = await res.json()
  return data.id
}

export async function addMoviesBatch(movies: Movie[]): Promise<{ inserted: number }> {
  const res = await request(`${BASE}/api/movies/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      movies: movies.map(m => ({
        ...m,
        addedAt: m.addedAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })),
    }),
  })
  return res.json()
}

export async function updateMovie(id: number, changes: Partial<Movie>, expectedUpdatedAt?: Date): Promise<void> {
  const body: Record<string, unknown> = { ...changes, expectedUpdatedAt: expectedUpdatedAt?.toISOString() }
  if (!expectedUpdatedAt && Object.keys(changes).some(key => !['imdbRating','rtRating','genreIds'].includes(key))) body.updatedAt = new Date().toISOString()
  if (body.addedAt instanceof Date) body.addedAt = (body.addedAt as Date).toISOString()
  if (body.genreIds) body.genreIds = JSON.stringify(body.genreIds)
  await request(`${BASE}/api/movies/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function deleteMovie(id: number): Promise<void> {
  await request(`${BASE}/api/movies/${id}`, { method: 'DELETE' })
}

// ── Listas de películas (las mismas que ve la tele) ──

export async function getLists(tmdbId?: number): Promise<MovieList[]> {
  const res = await request(`${BASE}/api/lists${tmdbId ? `?tmdbId=${tmdbId}` : ''}`)
  return res.json()
}

export async function createList(name: string): Promise<MovieList> {
  const res = await request(`${BASE}/api/lists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
  return res.json()
}

export async function renameList(id: number, name: string): Promise<void> {
  await request(`${BASE}/api/lists/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function deleteList(id: number): Promise<void> {
  await request(`${BASE}/api/lists/${id}`, { method: 'DELETE' })
}

export async function getListItems(id: number): Promise<MovieListItem[]> {
  const res = await request(`${BASE}/api/lists/${id}/items`)
  return res.json()
}

export async function addToList(id: number, item: MovieListItem): Promise<void> {
  await request(`${BASE}/api/lists/${id}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  })
}

export async function removeFromList(id: number, tmdbId: number): Promise<void> {
  await request(`${BASE}/api/lists/${id}/items/${tmdbId}`, { method: 'DELETE' })
}

export async function getAllListItems(): Promise<(MovieListItem & { listId: number })[]> {
  const res = await request(`${BASE}/api/lists/items`)
  return res.json()
}

export async function getTaste(): Promise<import('./recommend').Taste[]> {
  const data = await (await request(`${BASE}/api/taste`)).json()
  return Array.isArray(data) ? data : []
}

export async function saveTaste(entry: Omit<import('./recommend').Taste,'signal'> & { signal: 'more'|'less'|'seen'|'clear' }) {
  await request(`${BASE}/api/taste`, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(entry),
  })
}
