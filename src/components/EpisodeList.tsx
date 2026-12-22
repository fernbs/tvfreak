import { SegmentedProgress } from './SegmentedProgress'
import { toast } from 'sonner'
import { releasedCount } from '../lib/progress'
import { localDate } from '../lib/utils'
import { useState, useEffect, useRef } from 'react'
import { ChevronDown, ChevronRight, Lock, Check, Minus, Calendar, Layers3, CircleCheck, CirclePlay } from 'lucide-react'
import { getSeasonEpisodes, posterUrl } from '../lib/tmdb'
import { getWatchedEpisodes, unmarkEpisode, bulkMarkEpisodes, unmarkSeasonEpisodes, SYNC_INTERVAL } from '../lib/api'
import type { Series, TmdbSeason, TmdbEpisode, TmdbShowDetail } from '../types'
import { formatAirDate, isReleased } from '../lib/utils'

interface Props {
  resume: Series
  seriesId: number
  tmdbId: number
  seasons: TmdbSeason[]
  last: TmdbShowDetail['last_episode_to_air']
  onProgress: (watched: Set<string>) => Promise<void>
}

interface SeasonState {
  open: boolean
  episodes: TmdbEpisode[]
  loading: boolean
}

interface EpisodeModal {
  seasonNumber: number
  episodeNumber: number
  previousEpisodes: { seasonNumber: number; episodeNumber: number }[]
}

interface SeasonModal {
  targetSeason: TmdbSeason
  unwatchedPrevious: TmdbSeason[]
}

function Checkbox({
  label,
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
}: {
  label: string
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  onChange?: () => void
}) {
  return (
    <button
      type="button" role="checkbox" aria-label={label} aria-checked={indeterminate ? 'mixed' : checked} disabled={disabled}
      onClick={disabled ? undefined : onChange}
      className={[
        'relative after:absolute after:-inset-2 w-[22px] h-[22px] rounded-md flex items-center justify-center shrink-0 transition-all duration-150 border',
        disabled
          ? 'bg-transparent border-white/6 cursor-not-allowed opacity-40'
          : checked
            ? 'bg-[var(--color-accent)] border-[var(--color-accent)] hover:bg-[var(--color-accent-hover)]'
            : indeterminate
              ? 'bg-[rgba(var(--accent-rgb),0.18)] border-[rgba(var(--accent-rgb),0.45)] hover:border-[rgba(var(--accent-rgb),0.65)]'
              : 'bg-transparent border-white/18 hover:border-white/40 hover:bg-white/4',
      ].join(' ')}
    >
      {checked && <Check className="w-2.5 h-2.5 text-white" strokeWidth={3} />}
      {!checked && indeterminate && <Minus className="w-2.5 h-2.5 text-[var(--color-accent)]" strokeWidth={3} />}
    </button>
  )
}

function SpecialsSection({ tmdbId, season }: { tmdbId: number; season: import('../types').TmdbSeason }) {
  const [open, setOpen] = useState(false)
  const [episodes, setEpisodes] = useState<TmdbEpisode[]>([])
  const [loading, setLoading] = useState(false)

  async function toggle() {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (episodes.length === 0) {
      setLoading(true)
      try { setEpisodes(await getSeasonEpisodes(tmdbId, 0)) }
      catch { setOpen(false); toast.error('Could not load specials') }
      finally { setLoading(false) }
    }
  }

  return (
    <div className="mt-2 rounded-xl overflow-hidden border border-white/6 opacity-60">
      <button
        onClick={toggle}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 bg-white/2 hover:bg-white/4 transition-colors text-left"
      >
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium text-[#48484A]">Specials</span>
          <span className="text-xs text-[#48484A]/60 ml-2">{season.episode_count} episode{season.episode_count !== 1 ? 's' : ''}</span>
        </div>
        <div className="shrink-0 text-[#48484A]">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </div>
      </button>
      {open && (
        <div className="bg-black divide-y divide-white/4">
          {loading ? (
            <div className="px-4 py-3 text-xs text-[#48484A]">Loading specials...</div>
          ) : episodes.map(ep => (
            <div key={ep.episode_number} className="flex items-center gap-3 px-3 py-2">
              <span className="text-[11px] font-mono text-[#2C2C2E] shrink-0 tabular-nums w-7">
                S{String(ep.episode_number).padStart(2, '0')}
              </span>
              <span className="flex-1 text-sm text-[#48484A] truncate min-w-0">{ep.name}</span>
              {ep.air_date && (
                <span className="text-xs text-[#2C2C2E] shrink-0">{formatAirDate(ep.air_date)}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function EpisodeList({ resume, seriesId, tmdbId, seasons, last, onProgress }: Props) {
  const [watched, setWatched] = useState<Set<string>>(new Set())
  const [seasonStates, setSeasonStates] = useState<Record<number, SeasonState>>({})
  const [episodeModal, setEpisodeModal] = useState<EpisodeModal | null>(null)
  const [seasonModal, setSeasonModal] = useState<SeasonModal | null>(null)
  const today = localDate()

  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const saving = useRef(false)
  useEffect(() => {
    if (busy) return
    let current = true
    let revision = 0
    let retryTimer: number | undefined
    const load = async () => {
      if (document.hidden || saving.current || !navigator.onLine) return
      window.clearTimeout(retryTimer)
      const request = ++revision
      try {
        const episodes = await getWatchedEpisodes(seriesId)
        if (!current || request !== revision || saving.current) return
        setWatched(new Set(episodes.map(e => `${e.seasonNumber}-${e.episodeNumber}`)))
        setFailed(false)
        setReady(true)
      } catch {
        if (!current || request !== revision) return
        setFailed(true)
        retryTimer = window.setTimeout(load, SYNC_INTERVAL)
      }
    }
    void load()
    document.addEventListener('visibilitychange', load)
    window.addEventListener('online', load)
    return () => {
      current = false
      window.clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('online', load)
    }
  }, [seriesId, resume.updatedAt, retry, busy])

  async function run(action: () => Promise<void>) {
    if (saving.current || !ready) return
    saving.current = true
    setBusy(true)
    try { await action() }
    catch {
      toast.error('Could not confirm your progress. Refreshing history.')
      setReady(false)
      setRetry(n => n + 1)
    } finally { saving.current = false; setBusy(false) }
  }

  async function loadSeason(sn: number) {
    const cached = seasonStates[sn]?.episodes
    if (cached?.length) return cached
    const episodes = await getSeasonEpisodes(tmdbId, sn)
    setSeasonStates(prev => ({ ...prev, [sn]: { open: prev[sn]?.open ?? false, episodes, loading: false } }))
    return episodes
  }

  async function toggleSeasonOpen(season: TmdbSeason) {
    const sn = season.season_number
    const current = seasonStates[sn]
    const open = !current?.open
    const episodes = current?.episodes ?? []
    setSeasonStates(prev => ({ ...prev, [sn]: { open, episodes, loading: open && !episodes.length } }))
    if (open && !episodes.length) {
      try { await loadSeason(sn) }
      catch {
        setSeasonStates(prev => ({ ...prev, [sn]: { open: false, episodes: [], loading: false } }))
        toast.error('Could not load episodes. Open the season to retry.')
      }
    }
  }

  function progress(season: TmdbSeason) {
    const sn = season.season_number
    const episodes = seasonStates[sn]?.episodes
    const numbers = episodes?.length ? episodes.filter(e => isReleased(e.air_date)).map(e => e.episode_number)
      : Array.from({ length: releasedCount(season,last,today) }, (_,i) => i + 1)
    return { numbers, total: numbers.length, count: numbers.filter(n => watched.has(`${sn}-${n}`)).length }
  }

  function previousSeasons(sn: number) {
    return seasons.filter(s => {
      if (s.season_number <= 0 || s.season_number >= sn) return false
      const { count,total } = progress(s)
      return count < total
    })
  }

  async function missing(season: TmdbSeason, before = Infinity) {
    const sn = season.season_number
    const episodes = await loadSeason(sn)
    return episodes.filter(ep => ep.episode_number < before && isReleased(ep.air_date) &&
      !watched.has(`${sn}-${ep.episode_number}`))
      .map(ep => ({ seasonNumber: sn, episodeNumber: ep.episode_number }))
  }

  async function commit(next: Set<string>) {
    setWatched(next)
    await onProgress(next)
  }

  async function mark(items: EpisodeModal['previousEpisodes']) {
    if (!items.length) { toast('No released episodes to mark'); return }
    await bulkMarkEpisodes(seriesId, items)
    const next = new Set(watched)
    for (const ep of items) next.add(`${ep.seasonNumber}-${ep.episodeNumber}`)
    await commit(next)
  }

  async function handleSeasonCheckbox(season: TmdbSeason) {
    const sn = season.season_number
    const { total,count } = progress(season)
    if (total && count === total) {
      if (count > 1 && !confirm(`Unmark all ${count} watched episodes in season ${sn}?`)) return
      await unmarkSeasonEpisodes(seriesId,sn)
      await commit(new Set([...watched].filter(key => !key.startsWith(sn + '-'))))
      return
    }
    const unwatchedPrevious = previousSeasons(sn)
    if (unwatchedPrevious.length) setSeasonModal({ targetSeason: season, unwatchedPrevious })
    else await mark(await missing(season))
  }

  async function confirmSeasonModal(includePrevious: boolean) {
    if (!seasonModal) return
    const {targetSeason,unwatchedPrevious} = seasonModal
    setSeasonModal(null)
    const items = await missing(targetSeason)
    if (includePrevious) for (const season of unwatchedPrevious) items.push(...await missing(season))
    await mark(items)
  }

  async function handleToggleEpisode(season: TmdbSeason, en: number) {
    const sn = season.season_number
    const key = `${sn}-${en}`
    if (watched.has(key)) {
      await unmarkEpisode(seriesId,sn,en)
      const next = new Set(watched)
      next.delete(key)
      await commit(next)
      return
    }
    const previousEpisodes = await missing(season,en)
    for (const earlier of previousSeasons(sn)) previousEpisodes.push(...await missing(earlier))
    if (previousEpisodes.length) setEpisodeModal({ seasonNumber: sn, episodeNumber: en, previousEpisodes })
    else await mark([{ seasonNumber: sn, episodeNumber: en }])
  }

  async function confirmEpisodeModal(includePrevious: boolean) {
    if (!episodeModal) return
    const { seasonNumber, episodeNumber, previousEpisodes } = episodeModal
    setEpisodeModal(null)
    await mark([...(includePrevious ? previousEpisodes : []), { seasonNumber, episodeNumber }])
  }

  if (failed && !ready) return <button className="p-3 text-rose-300" onClick={() => setRetry(n => n+1)}>Couldn’t load your history. Retry</button>
  if (!ready) return <p role="status">Loading watch history…</p>
  const regularSeasons = seasons.filter(s => s.season_number > 0)
  const specialsSeason = seasons.find(s => s.season_number === 0)

  const counts=regularSeasons.map(progress)
  const total=counts.reduce((sum,c)=>sum+c.total,0)
  const finished=counts.reduce((sum,c)=>sum+c.count,0)
  const activeSeason=resume.resumeSeason ?? regularSeasons.find((_,i)=>counts[i].total>counts[i].count)?.season_number

  return (
    <>
      <div className="season-title">
        <h3><Layers3 size={18}/>Seasons</h3>
        <span><CircleCheck size={14}/>{finished} of {total} watched</span>
      </div>
      <div className="season-stack">
        {regularSeasons.map((season,i) => {
          const sn=season.season_number
          const state=seasonStates[sn]
          const future=!season.air_date || season.air_date>today
          const {total:available,count}=counts[i]
          const done=!future && available>0 && count===available
          const active=sn===activeSeason && !future && (!done || !!resume.progress)
          const art=posterUrl(season.poster_path ?? null,'w185')
          const name=season.name || 'Season '+sn
          const pct=available?100*count/available:0
          const paused=resume.resumeSeason===sn && resume.progress
          return (
            <section key={sn} className="season" data-state={future?'future':active?'active':done?'done':'ready'}>
              <div className="season-head">
                <button className="season-info" aria-expanded={!!state?.open} disabled={!season.episode_count || state?.loading}
                  onClick={()=>toggleSeasonOpen(season)}>
                  <span className="season-art">
                    <span>{String(sn).padStart(2,'0')}</span>
                    {art && <img alt="" src={art} loading="lazy" onError={e=>e.currentTarget.hidden=true}/>}
                  </span>
                  <span className="season-copy">
                    <strong>{name}</strong>
                    <span className="season-meta">
                      {future ? <><Calendar size={13}/>{season.air_date?'Premieres '+formatAirDate(season.air_date):'Date to come'}</>
                        : paused ? <><CirclePlay size={14}/>E{resume.resumeEpisode} · {Math.round(resume.progress!)}% played</>
                        : done ? <><CircleCheck size={14}/>{available===season.episode_count?'Complete':'Caught up'}</>
                        : <>{season.air_date?.slice(0,4)} · {available} {available===1?'episode':'episodes'}</>}
                    </span>
                    {!future && available>0 && <span className="season-meter">
                      <SegmentedProgress percent={pct} label={name + ' watched'}
                        steps={counts[i].numbers.map(n => watched.has(sn+'-'+n))} />
                      <span>{count}/{available}</span>
                    </span>}
                  </span>
                  {!!season.episode_count && <ChevronDown size={16} className="season-chevron"/>}
                </button>
                {future ? <Lock size={16} className="season-lock"/> :
                  <Checkbox label={`Season ${sn}`} disabled={busy || !available} checked={done}
                    indeterminate={count>0 && !done} onChange={()=>run(()=>handleSeasonCheckbox(season))}/>}
              </div>
              {state?.open && <div className="episode-rows">
                {state.loading ? <p role="status">Loading episodes…</p> : !state.episodes.length ?
                  <p>No episode details yet</p> : state.episodes.map(ep=>{
                    const n=ep.episode_number
                    const seen=watched.has(sn+'-'+n)
                    const released=!future && isReleased(ep.air_date)
                    const current=paused && resume.resumeEpisode===n
                    return <div key={n} className="episode" data-watched={seen} data-playing={!!current}>
                      <span className="episode-no">E{String(n).padStart(2,'0')}</span>
                      <div>
                        <strong>{ep.name || 'Episode '+n}</strong>
                        <span>
                          {current ? Math.round(resume.progress!)+'% played' :
                            ep.air_date ? (released?'':'Airs ')+formatAirDate(ep.air_date) : 'Date to come'}
                          {!!ep.runtime && <> · {ep.runtime} min</>}
                        </span>
                      </div>
                      {released ? <Checkbox label={`Season ${sn}, episode ${n}`} disabled={busy} checked={seen}
                        onChange={()=>run(()=>handleToggleEpisode(season,n))}/> : <Lock size={15}/>}
                    </div>
                  })}
              </div>}
            </section>
          )
        })}
      </div>

      {specialsSeason && specialsSeason.episode_count > 0 && (
        <SpecialsSection tmdbId={tmdbId} season={specialsSeason} />
      )}

      {/* Episode cascade modal */}
      {episodeModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/65 backdrop-blur-sm" data-dismiss onClick={() => setEpisodeModal(null)} />
          <div className="relative bg-[#1C1C1E] rounded-3xl p-5 max-w-sm w-full border border-white/10 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#F5F5F7] mb-1.5">Mark previous episodes?</h3>
            <p className="text-sm text-[#8E8E93] mb-5 leading-relaxed">
              {episodeModal.previousEpisodes.length} episode{episodeModal.previousEpisodes.length !== 1 ? 's' : ''} before this one {episodeModal.previousEpisodes.length !== 1 ? "aren't" : "isn't"} marked as watched. Mark them too?
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => run(() => confirmEpisodeModal(true))}
                className="flex-1 px-3 py-2.5 bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] text-white text-sm font-medium rounded-2xl transition-colors"
              >
                Mark all
              </button>
              <button
                onClick={() => run(() => confirmEpisodeModal(false))}
                className="flex-1 px-3 py-2.5 bg-white/5 hover:bg-white/8 text-[#8E8E93] text-sm font-medium rounded-2xl transition-colors border border-white/8"
              >
                Just this one
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Season cascade modal */}
      {seasonModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/65 backdrop-blur-sm" data-dismiss onClick={() => setSeasonModal(null)} />
          <div className="relative bg-[#1C1C1E] rounded-3xl p-5 max-w-sm w-full border border-white/10 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#F5F5F7] mb-1.5">Mark previous seasons?</h3>
            <p className="text-sm text-[#8E8E93] mb-3 leading-relaxed">
              Before marking {seasonModal.targetSeason.name || `Season ${seasonModal.targetSeason.season_number}`}, do you want to mark these as watched too?
            </p>
            <div className="mb-4 space-y-1 pl-1">
              {seasonModal.unwatchedPrevious.map(s => (
                <p key={s.season_number} className="text-xs text-[#48484A]">
                  · {s.name || `Season ${s.season_number}`}
                </p>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => run(() => confirmSeasonModal(true))}
                className="flex-1 px-3 py-2.5 bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] text-white text-sm font-medium rounded-2xl transition-colors"
              >
                Mark all
              </button>
              <button
                onClick={() => run(() => confirmSeasonModal(false))}
                className="flex-1 px-3 py-2.5 bg-white/5 hover:bg-white/8 text-[#8E8E93] text-sm font-medium rounded-2xl transition-colors border border-white/8"
              >
                Just this season
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
