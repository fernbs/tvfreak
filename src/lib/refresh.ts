import type { Movie, Series, TmdbShowDetail } from '../types'
import { getWatchedEpisodes, updateSeries, updateMovie } from './api'
import { getTvDetails, getSeasonEpisodes, getMovieDetails, getExternalIds, getMovieExternalIds, getRatings } from './tmdb'
import { localDate } from './utils'
import { progressUpdate } from './progress'

const day = 86400000

async function upcoming(detail: TmdbShowDetail, today: string) {
  const seasons = detail.seasons.filter(s => s.season_number > 0 &&
    (s.season_number === detail.next_episode_to_air?.season_number || (s.air_date && s.air_date > today)))
  const pages = await Promise.all(seasons.map(s => getSeasonEpisodes(detail.id, s.season_number)))
  return pages.flatMap(episodes => episodes.map(ep => ep.air_date))
}

// One queue per library snapshot. A newer user/TV edit wins over a slow metadata response.
export async function refreshLibrary(series: Series[], movies: Movie[], signal: AbortSignal,
  onSeries: (row: Series, changes: Partial<Series>) => void,
  onMovie: (row: Movie, changes: Partial<Movie>) => void,
) {
  const today = localDate()
  const scope = 'tvfreak:metadata:' + import.meta.env.BASE_URL
  const checked: Record<string, number> = {}
  try { Object.assign(checked, JSON.parse(localStorage.getItem(scope) ?? '{}')) } catch { /* cache miss */ }
  const rows = [
    ...series.filter(s => s.status !== 'dropped').sort((a,b) => Number(a.status === 'completed') - Number(b.status === 'completed')),
    ...movies,
    ...series.filter(s => s.status === 'dropped'),
  ]
  for (const row of rows) {
    if (signal.aborted) return
    if (!row.id || !row.tmdbId) continue
    const tv = 'firstAirDate' in row
    const key = (tv ? 'tv' : 'movie') + row.tmdbId
    const last = checked[key] ?? 0
    const checkStatus = tv && row.status !== 'dropped' &&
      (localDate(new Date(last)) !== today || row.updatedAt.getTime() > last ||
       (!!row.nextEpisodeDate && row.nextEpisodeDate <= today && Date.now() - last > 3600000))
    const ratingsKey = 'ratings:' + key
    const checkRatings = import.meta.env.VITE_OMDB_API_KEY && (!row.imdbRating || !row.rtRating || !checked[ratingsKey]) &&
      Date.now() - (checked[ratingsKey] ?? 0) > 7 * day
    if (!checkStatus && !checkRatings && row.genreIds && row.posterPath) continue
    try {
      const patch: Partial<Series & Omit<Movie,'status'>> = {}
      if (checkStatus || !row.genreIds || !row.posterPath) {
        const detail = tv ? await getTvDetails(row.tmdbId) : await getMovieDetails(row.tmdbId)
        if (signal.aborted) return
        if (!detail) throw new Error('Missing metadata')
        if (!row.genreIds && detail.genres) patch.genreIds = detail.genres.map(g => g.id)
        if (!row.posterPath && detail.poster_path) patch.posterPath = detail.poster_path
        if (!row.overview && detail.overview) patch.overview = detail.overview
        if (tv && 'seasons' in detail) {
          if (!row.firstAirDate && detail.first_air_date) patch.firstAirDate = detail.first_air_date
          if (detail.number_of_seasons && row.numberOfSeasons !== detail.number_of_seasons) patch.numberOfSeasons = detail.number_of_seasons
          const revived = detail.next_episode_to_air || ['Returning Series','In Production'].includes(detail.status ?? '') ||
            detail.seasons.some(s => s.season_number > 0 && s.air_date && s.air_date > today)
          if (checkStatus && (row.status !== 'completed' || revived)) {
            const [watched, dates] = await Promise.all([getWatchedEpisodes(row.id), upcoming(detail,today)])
            const progress = progressUpdate(detail,new Set(watched.map(w => `${w.seasonNumber}-${w.episodeNumber}`)),today,dates)
            if (Object.entries(progress).some(([k,v]) => JSON.stringify(v) !== JSON.stringify(row[k as keyof Series] ?? null))) {
              Object.assign(patch, progress)
            }
          }
        }
        if (!tv && 'release_date' in detail && !row.releaseDate && detail.release_date) patch.releaseDate = detail.release_date
      }
      if (checkRatings && !signal.aborted) {
        const ext = await (tv ? getExternalIds : getMovieExternalIds)(row.tmdbId)
        if (ext.imdb_id) {
          const { imdb, rt } = await getRatings(ext.imdb_id)
          if (imdb && imdb !== row.imdbRating) patch.imdbRating = imdb
          if (rt && rt !== row.rtRating) patch.rtRating = rt
        }
      }
      if (signal.aborted) return
      if (Object.keys(patch).length) {
        if (tv) {
          const saved = await updateSeries(row.id,patch,row.updatedAt)
          if (!signal.aborted) onSeries(row,saved ?? patch)
        } else {
          const moviePatch = patch as Partial<Movie>
          await updateMovie(row.id,moviePatch,row.updatedAt)
          if (!signal.aborted) onMovie(row,moviePatch)
        }
      }
      if (checkStatus) checked[key] = Date.now()
      if (checkRatings) checked[ratingsKey] = Date.now()
      localStorage.setItem(scope, JSON.stringify(checked))
    } catch { /* A missing title or concurrent edit is retried on next refresh. */ }
    await new Promise(resolve => setTimeout(resolve,250))
  }
}
