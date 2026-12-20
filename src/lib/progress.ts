import type { Series, TmdbShowDetail, TmdbSeason } from '../types'

// A real pause in the first few seconds is different from an unstarted title.
export function playedPercent(value: number) {
  return value > 0 && value < 1 ? '<1%' : Math.round(value) + '%'
}

export function releasedCount(season: TmdbSeason, last: TmdbShowDetail['last_episode_to_air'], today: string) {
  if (season.season_number <= 0 || !season.air_date || season.air_date > today) return 0
  return last?.season_number === season.season_number ? last.episode_number : season.episode_count
}

export function progressUpdate(detail: TmdbShowDetail, watched: Set<string>, today: string, dates: string[] = []) {
  const next = detail.next_episode_to_air
  const future = [...new Set([...dates, next?.air_date,
    ...detail.seasons.filter(s => s.season_number > 0).map(s => s.air_date)
  ].filter((date): date is string => !!date && date > today))].sort()
  const nextEpisodeDate = future[0] ?? null
  let total = 0
  let missing = false
  for (const season of detail.seasons) {
    const count = releasedCount(season, detail.last_episode_to_air, today)
    total += count
    for (let ep = 1; ep <= count; ep++) {
      if (!watched.has(`${season.season_number}-${ep}`)) missing = true
    }
  }
  const ended = detail.status === 'Ended' || detail.status === 'Canceled' || detail.status === 'Cancelled'
  const status: Series['status'] = missing ? 'watching' :
    total > 0 && ended && !next && !future.length ? 'completed' : 'plantowatch'
  return {
    status,
    nextEpisodeDate,
    nextEpisodeName: next && next.air_date === nextEpisodeDate ? next.name : null,
    futureDates: future.length ? future : null,
  }
}
