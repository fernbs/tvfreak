import { useEffect, useRef, useState } from 'react'
import type { Movie, Series } from '../types'
import { getExternalIds, getMovieExternalIds, getRatings } from '../lib/tmdb'

type Scores = { imdb?: string | null, rt?: string | null }
type Kind = 'movie' | 'tv'
const pending = new Map<string, Promise<Scores>>()
const waiting: (() => void)[] = []
let active = 0

async function load(key: string, kind: Kind, id: number): Promise<Scores> {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (saved?.until > Date.now()) return saved
  } catch { /* Storage is optional. */ }
  if (active >= 3) await new Promise<void>(resolve => waiting.push(resolve))
  else active++
  try {
    const ids = await (kind === 'tv' ? getExternalIds : getMovieExternalIds)(id)
    const { imdb, rt } = ids.imdb_id ? await getRatings(ids.imdb_id) : {}
    const until = Date.now() + (imdb && rt ? 7 : imdb || rt ? 1 : 1/24) * 86400000
    try { localStorage.setItem(key, JSON.stringify({ imdb, rt, until })) } catch { /* Private mode. */ }
    return { imdb, rt }
  } catch {
    return {}
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

export function RatingBadges({ imdb, rt, kind, id, overlay = false }: Scores & {
  kind?: Kind, id?: number, overlay?: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const key = 'tvfreak-score:' + kind + ':' + id
  const [scores, setScores] = useState<Scores & { key: string }>()
  useEffect(() => {
    if (!kind || !id || !ref.current || !import.meta.env.VITE_OMDB_API_KEY) return
    let cancelled = false
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      const request = pending.get(key) ?? load(key, kind, id).finally(() => pending.delete(key))
      pending.set(key, request)
      request.then(result => { if (!cancelled) setScores({ ...result, key }) })
    })
    observer.observe(overlay && ref.current.parentElement ? ref.current.parentElement : ref.current)
    return () => { cancelled = true; observer.disconnect() }
  }, [key, kind, id, overlay])
  if (scores?.key === key) {
    imdb ??= scores.imdb
    rt ??= scores.rt
  }
  if (!imdb && !rt && !id) return null
  return <span ref={ref} className={overlay ? 'rating-pair on-art' : 'rating-pair'}>
    {imdb && <span aria-label={'IMDb ' + imdb}><b>IMDb</b>{imdb}</span>}
    {rt && <span aria-label={'Rotten Tomatoes ' + rt} title="Rotten Tomatoes"><b className="tomato">RT</b>{rt}</span>}
  </span>
}

// Personal lists can contain a title without a library row. Saved rows already
// get their ratings from the background refresh that also persists them in D1.
export function LibraryRatings({ item, overlay }: { item: Movie | Series, overlay?: boolean }) {
  return <RatingBadges overlay={overlay} imdb={item.imdbRating} rt={item.rtRating}
    kind={'firstAirDate' in item ? 'tv' : 'movie'} id={item.id ? undefined : item.tmdbId ?? undefined}/>
}
