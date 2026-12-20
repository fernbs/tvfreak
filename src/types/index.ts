export type SeriesStatus = 'completed' | 'watching' | 'dropped' | 'plantowatch'

export interface QueueItem {
  queue?: 'watchlist' | 'watching' | 'caughtup' | 'completed' | 'dropped'
  pausedAt?: string | null
  progress?: number | null
}

export interface Series extends QueueItem {
  resumeSeason?: number | null
  resumeEpisode?: number | null
  id?: number
  tmdbId: number | null
  title: string
  status: SeriesStatus
  posterPath: string | null
  overview: string | null
  firstAirDate: string | null
  lastAirDate: string | null
  numberOfSeasons: number | null
  genreIds?: number[]
  notes: string
  nextEpisodeDate: string | null
  nextEpisodeName: string | null
  imdbRating: string | null
  rtRating: string | null
  futureDates?: string[] | null
  addedAt: Date
  updatedAt: Date
}

export interface WatchedEpisode {
  id?: number
  seriesId: number
  seasonNumber: number
  episodeNumber: number
  watchedAt: Date
}

export interface WatchProvider {
  provider_id: number
  provider_name: string
  logo_path: string
}

export interface TmdbSearchResult {
  id: number
  name: string
  genre_ids?: number[]
  poster_path: string | null
  overview: string
  first_air_date: string
  number_of_seasons?: number
  vote_average?: number
  vote_count?: number
  popularity?: number
}

export interface TmdbSeason {
  poster_path?: string | null
  season_number: number
  name: string
  episode_count: number
  air_date?: string | null
  episodes?: TmdbEpisode[]
}

export interface TmdbEpisode {
  runtime?: number | null
  still_path?: string | null
  episode_number: number
  name: string
  air_date: string
  overview: string
}

export interface TmdbNextEpisode {
  air_date: string
  episode_number: number
  season_number: number
  name: string
}

export interface TmdbCastMember {
  id: number
  name: string
  character: string
  profile_path: string | null
  order: number
}

export interface TmdbCrewMember {
  id: number
  name: string
  job: string
  department: string
  profile_path: string | null
}

export interface TmdbCredits {
  cast: TmdbCastMember[]
  crew: TmdbCrewMember[]
}

export interface TmdbShowDetail {
  backdrop_path?: string | null
  id: number
  name: string
  poster_path: string | null
  overview: string
  first_air_date: string
  last_air_date: string
  number_of_seasons: number
  seasons: TmdbSeason[]
  next_episode_to_air: TmdbNextEpisode | null
  last_episode_to_air: TmdbNextEpisode | null
  vote_average?: number
  status?: string
  genres?: { id: number; name: string }[]
  created_by?: { id: number; name: string; profile_path: string | null }[]
  credits?: TmdbCredits
}

export const STATUS_CONFIG: Record<SeriesStatus, {
  label: string
  color: string
}> = {
  watching:    { label: 'Watching',  color: '#5AC8FA' },
  completed:   { label: 'Completed', color: '#30D158' },
  dropped:     { label: 'Dropped',   color: '#FF375F' },
  plantowatch: { label: 'Pending',   color: '#FFD60A' },
}

export type MovieStatus = 'completed' | 'plantowatch' | 'dropped'

export interface Movie extends QueueItem {
  id?: number
  tmdbId: number | null
  title: string
  status: MovieStatus
  posterPath: string | null
  overview: string | null
  releaseDate: string | null
  runtime: number | null
  genreIds?: number[]
  notes: string
  imdbRating: string | null
  rtRating: string | null
  addedAt: Date
  updatedAt: Date
}

export interface TmdbMovieDetail {
  id: number
  title: string
  poster_path: string | null
  backdrop_path: string | null
  overview: string
  release_date: string
  runtime: number | null
  vote_average?: number
  status?: string
  genres?: { id: number; name: string }[]
  credits?: TmdbCredits
}

export const MOVIE_STATUS_CONFIG: Record<MovieStatus, { label: string; color: string }> = {
  completed:   { label: 'Watched',   color: '#30D158' },
  dropped:     { label: 'Dropped',   color: '#FF375F' },
  plantowatch: { label: 'Watchlist', color: '#FFD60A' },
}

// Listas de películas, compartidas con la tele (tablas tv_lists y tv_list_items)
export interface MovieList {
  id: number
  name: string
  itemCount: number
  has?: number // 1 si la película pedida ya está en la lista
}

export interface MovieListItem {
  tmdbId: number
  imdbId: string | null
  title: string
  year: number | null
  posterPath: string | null
  overview: string | null
}

// The stored status also describes release availability. The shared D1 views
// combine it with playback and history to decide where a title belongs.
export function queueOf(item: Series | Movie) {
  return item.queue ?? (item.status === 'plantowatch' ? 'watchlist' : item.status)
}

export function queueConfig(item: Series | Movie) {
  const queue = queueOf(item)
  if (queue === 'caughtup') return { label: 'Caught up', color: '#A99CFF' }
  if (queue === 'watchlist') return MOVIE_STATUS_CONFIG.plantowatch
  if (queue === 'watching' || 'firstAirDate' in item) return STATUS_CONFIG[queue]
  return MOVIE_STATUS_CONFIG[queue]
}
