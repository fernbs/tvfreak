import { RatingBadges } from './RatingBadges'
import { useState, useRef, useCallback, useContext, createContext, useEffect, useMemo, type ReactNode } from 'react'
import { BookmarkPlus, Play, Pause, ChevronRight, Film, Heart, RefreshCw, Sparkles, ThumbsDown, Tv, Eye, Shuffle, Compass, WandSparkles, SlidersHorizontal, Check } from 'lucide-react'
import { toast } from 'sonner'
import { addMovie, addSeries, getAllListItems, getTaste, saveTaste } from '../lib/api'
import { fetchPicks, IMG_BASE, posterUrl } from '../lib/tmdb'
import { rankPicks, sources, filterOptions, readPickFilters, type PickFilters, type Taste, type Kind, type PickItem, type Pool, type HistoryRow } from '../lib/recommend'
import type { Movie, Series, TmdbSearchResult } from '../types'
import { LISTS_CHANGED } from './ListChips'

type Profile = {
  tv:HistoryRow[]; movie:HistoryRow[]; taste:Taste[]; ready:boolean
  save:(item:PickItem)=>Promise<void>
  vote:(item:PickItem,signal:Taste['signal']|'clear')=>void; open:(item:PickItem)=>void
}
const Picks = createContext<Profile>(null!)
const storageKey = 'tvfreak:shown:'+import.meta.env.BASE_URL
const recent = new Map<string,number>()
try {
  for (const [key,ts] of JSON.parse(localStorage.getItem(storageKey) ?? '[]')) {
    if (Date.now()-ts < 7*86400000) recent.set(key,ts)
  }
} catch { /* Optional display history */ }

function remember(items:PickItem[]) {
  for (const item of items) {
    const key = item.kind+item.id
    recent.delete(key)
    recent.set(key,Date.now())
  }
  while (recent.size>500) recent.delete(recent.keys().next().value!)
  try { localStorage.setItem(storageKey,JSON.stringify([...recent])) } catch { /* Storage disabled */ }
}

export function asSeries(r:TmdbSearchResult):Series {
  return { tmdbId:r.id,title:r.name,status:'plantowatch',genreIds:r.genre_ids,
    firstAirDate:r.first_air_date || null,posterPath:r.poster_path,overview:r.overview,
    lastAirDate:null,numberOfSeasons:null,notes:'',nextEpisodeDate:null,nextEpisodeName:null,
    imdbRating:null,rtRating:null,futureDates:null,addedAt:new Date(),updatedAt:new Date() }
}
export function asMovie(r:TmdbSearchResult):Movie {
  return { tmdbId:r.id,title:r.name,status:'plantowatch',genreIds:r.genre_ids,
    releaseDate:r.first_air_date || null,posterPath:r.poster_path,overview:r.overview,
    runtime:null,notes:'',imdbRating:null,rtRating:null,addedAt:new Date(),updatedAt:new Date() }
}

export function PicksProvider({series,movies,openSeries,openMovie,enabled,reload,children}:{
  series:Series[];movies:Movie[];openSeries:(s:Series)=>void;openMovie:(m:Movie)=>void;enabled:boolean;reload:()=>Promise<void>;children:ReactNode
}) {
  const [taste,setTaste]=useState<Taste[]>([])
  const [listed,setListed]=useState<HistoryRow[]>([])
  const [ready,setReady]=useState(false)
  const pending=useRef(new Set<string>())
  useEffect(()=>{
    if(!enabled) return
    let revision=0
    const load=async()=>{
      if(document.hidden) return
      const request=++revision
      const [votes,films]=await Promise.allSettled([getTaste(),getAllListItems()])
      if (request!==revision) return
      if(votes.status==='fulfilled' && !pending.current.size) setTaste(votes.value)
      if(films.status==='fulfilled' && Array.isArray(films.value)) setListed(films.value.map(f=>({title:f.title,tmdbId:f.tmdbId,queue:'watchlist'})))
      setReady(true)
    }
    void load()
    window.addEventListener(LISTS_CHANGED,load)
    document.addEventListener('visibilitychange',load)
    return ()=>{revision++; window.removeEventListener(LISTS_CHANGED,load); document.removeEventListener('visibilitychange',load)}
  },[enabled])
  async function vote(item:PickItem,signal:Taste['signal']|'clear') {
    const key=item.kind+item.id
    if(pending.current.has(key)) return
    pending.current.add(key)
    const entry={kind:item.kind,tmdbId:item.id,title:item.name,genreIds:item.genre_ids ?? []}
    try {
      await saveTaste({...entry,signal})
      setTaste(prev=>[...(signal==='clear'?[]:[{...entry,signal}]),...prev.filter(t=>t.kind+t.tmdbId!==key)])
      if(signal!=='clear') toast.success(({more:'More like this',less:'Fewer like this',seen:'Hidden as already seen'})[signal],
        {description:item.name,action:{label:'Undo',onClick:()=>void vote(item,'clear')}})
    } catch { toast.error('Could not save your preference. Try again.') }
    finally { pending.current.delete(key) }
  }
  async function save(item:PickItem) {
    if(item.kind==='tv') await addSeries({...asSeries(item),status:'watching'})
    else await addMovie(asMovie(item))
    toast.success(item.name+' added to Watchlist')
    await reload()
  }
  const films=useMemo(()=>[...movies,...listed],[movies,listed])
  return <Picks.Provider value={{tv:series,movie:films,taste,ready:enabled && ready,vote,save,
    open:item=>item.kind==='tv'?openSeries(asSeries(item)):openMovie(asMovie(item))}}>
    {children}
  </Picks.Provider>
}

let sequence=Math.floor(Date.now()/600000)
export function useExcluded(kind:Kind) {
  const profile=useContext(Picks)
  return useMemo(()=>new Set([...profile[kind].map(row=>row.tmdbId),
    ...profile.taste.filter(t=>t.kind===kind && t.signal!=='more').map(t=>t.tmdbId)]),
    [profile[kind],profile.taste,kind])
}

export function Related({kind,id,onSelect}:{kind:Kind;id:number;onSelect:(p:PickItem)=>void}) {
  const section=useRef<HTMLElement>(null)
  const rail=useRef<HTMLDivElement>(null)
  const [visible,setVisible]=useState(false)
  const [page,setPage]=useState(1)
  const [pools,setPools]=useState<Pool[][]>([])
  const [error,setError]=useState(false)
  const [more,setMore]=useState(true)
  const [pending,setPending]=useState(false)
  const [retry,setRetry]=useState(0)
  const [round]=useState(()=>++sequence)
  const profile=useContext(Picks)
  const [muted]=useState(()=>new Set([...recent.keys()].filter(k=>k.startsWith(kind)).map(k=>Number(k.slice(kind.length)))))
  const ranked=useMemo(()=>{
    const seen=new Set([id])
    return pools.flatMap(batch=>rankPicks(kind,batch,profile[kind],profile.taste,round,muted))
      .filter(p=>{ if(seen.has(p.id)) return false; seen.add(p.id); return true })
  },[kind,id,pools,profile[kind],profile.taste,round,muted])
  useEffect(()=>{
    const observer=new IntersectionObserver(([entry])=>{
      if(entry.isIntersecting) {setVisible(true);observer.disconnect()}
    },{rootMargin:'180px'})
    observer.observe(section.current!)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(!visible || !profile.ready) return
    const controller=new AbortController()
    setPending(true)
    setError(false)
    const paths=['recommendations','similar'].map(type=>({path:`/${kind}/${id}/${type}?page=${page}`}))
    Promise.allSettled(paths.map(s=>fetchPicks(s,controller.signal))).then(results=>{
      if(controller.signal.aborted) return
      const next=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[])
      setError(!next.length)
      setPending(false)
      if(!next.length) return
      setPools(prev=>[...prev,next])
      setMore(next.some(p=>p.items.length===20) && page<12)
    })
    return ()=>controller.abort()
  },[visible,profile.ready,kind,id,page,retry])
  useEffect(()=>{
    if(!pending && !error && more && pools.length && ranked.length<6 && page<3) setPage(n=>n+1)
  },[pending,error,more,pools,ranked.length,page])
  const [offset,setOffset]=useState(0)
  const start=offset<ranked.length?offset:0
  const cards=ranked.slice(start,start+10)
  useEffect(()=>{
    const observer=new IntersectionObserver(entries=>{
      const shown=entries.filter(e=>e.intersectionRatio>=.5).map(e=>Number(e.target.getAttribute('data-pick')))
      if(shown.length) remember(ranked.filter(p=>shown.includes(p.id)))
    },{threshold:.5})
    rail.current?.querySelectorAll('[data-pick]').forEach(card=>observer.observe(card))
    return ()=>observer.disconnect()
  },[offset,ranked])
  function next() {
    if(error) {setRetry(n=>n+1);return}
    const nextOffset=start+10
    if(nextOffset>=ranked.length && more) {setOffset(nextOffset);setPage(n=>n+1)}
    else setOffset(nextOffset>=ranked.length?0:nextOffset)
    rail.current?.scrollTo(0,0)
  }
  return <section ref={section} className="related">
    {(cards.length>0 || more || error) && <>
      <div className="picks-header">
        <h2><Sparkles size={16}/>More like this</h2>
        {(more || ranked.length>10 || error) &&
          <button className="mix" onClick={next} disabled={pending}>
            <RefreshCw size={15} className={pending?'animate-spin':''}/>{error?'Retry':'More'}
          </button>}
      </div>
      <div className="pick-rail" ref={rail}>
        {cards.map(p=><button key={p.id} data-pick={p.id} onClick={()=>onSelect(p)}>
          <span className="poster-art"><img alt="" src={posterUrl(p.poster_path,'w185')!} loading="lazy"/><RatingBadges overlay kind={p.kind} id={p.id}/></span>
          <strong>{p.name}</strong><small>{p.first_air_date.slice(0,4)} · {p.lane}</small>
        </button>)}
      </div>
    </>}
  </section>
}

const filterKey = 'tvfreak:filters:'+import.meta.env.BASE_URL
const filterTitles = {mix:'Genre', era:'Release', animation:'Animation', horror:'Horror'}
const groups = Object.keys(filterTitles) as (keyof PickFilters)[]
function savedFilters():PickFilters {
  try { return readPickFilters(JSON.parse(localStorage.getItem(filterKey) ?? '{}')) }
  catch { return {} }
}

function useSelection(kind:Kind,filters:PickFilters) {
  const context=useContext(Picks)
  const rows=context[kind]
  const [round,setRound]=useState(()=>++sequence)
  const [batch,setBatch]=useState<{kind:Kind; filters:PickFilters; picks:PickItem[]}>()
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState(false)
  const latest=useRef(context)
  latest.current=context
  const rotate=useCallback(()=>setRound(++sequence),[])
  const previous=useRef<PickItem[]>([])
  useEffect(()=>{
    if (!context.ready) return
    const controller=new AbortController()
    setLoading(true)
    setError(false)
    const run=async()=>{
      const profile=latest.current
      const plan=sources(kind,profile[kind],profile.taste,round,filters)
      const muted=new Set([...recent.keys()].filter(k=>k.startsWith(kind)).map(k=>Number(k.slice(kind.length))))
      for(const item of previous.current) if(item.kind===kind) muted.add(item.id)
      const pools:Pool[]=[]
      let picks:PickItem[]=[]
      for(let attempt=0;attempt<3;attempt++) {
        const queries=attempt===0 ? plan : sources(kind,profile[kind],[],round+attempt+3,filters).slice(0,4)
        const results=await Promise.allSettled(queries.map(s=>fetchPicks(s,controller.signal)))
        if(controller.signal.aborted) return
        for(const result of results) if(result.status==='fulfilled') pools.push(result.value)
        picks=rankPicks(kind,pools,latest.current[kind],latest.current.taste,round,muted,undefined,filters)
        if(picks.filter(item=>!muted.has(item.id)).length>=12 || !pools.length) break
      }
      if(!pools.length) setError(true)
      else if(picks.length || previous.current[0]?.kind!==kind) setBatch({kind,filters,picks})
      else setError(true)
      setLoading(false)
    }
    void run()
    return ()=>controller.abort()
  },[kind,filters,round,context.ready])
  const picks=useMemo(()=>{
    if(batch?.kind!==kind || batch.filters!==filters || !context.ready) return []
    const blocked=new Set([...rows.map(r=>r.tmdbId),...context.taste.filter(t=>t.kind===kind && t.signal!=='more').map(t=>t.tmdbId)])
    return batch.picks.filter(p=>!blocked.has(p.id)).slice(0,12)
  },[batch,kind,filters,rows,context.taste,context.ready])
  previous.current=picks
  return {picks,rotate,loading:loading||!context.ready,error}
}

export function ForYou({compact=false,onExplore}:{compact?:boolean;onExplore?:()=>void}) {
  const [filters,setFilters]=useState(savedFilters)
  const [draft,setDraft]=useState<PickFilters|null>(null)
  const filterButton=useRef<HTMLButtonElement>(null)
  const activeCount=Object.keys(filters).length
  const [kind,setKind]=useState<Kind>('tv')
  const {picks,rotate,loading,error}=useSelection(kind,filters)
  const {vote,open,save,taste,ready}=useContext(Picks)
  const [saving,setSaving]=useState(false)
  const [stopped,setStopped]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches)
  const lastTouch=useRef(0)
  const [index,setIndex]=useState(0)
  const [paused,setPaused]=useState(false)
  const section=useRef<HTMLElement>(null)
  const rail=useRef<HTMLDivElement>(null)
  const item=picks[index] ?? picks[0]
  const liked=taste.some(t=>t.kind===kind && t.tmdbId===item?.id && t.signal==='more')
  async function add() {
    if(saving || !item) return
    setSaving(true)
    try { await save(item) }
    catch {toast.error('Could not save this title. Try again.')}
    finally {setSaving(false)}
  }
  useEffect(()=>{
    const el=section.current
    if (!el || !item) return
    const active=rail.current?.querySelector<HTMLElement>('[aria-pressed=true]')
    if(active && rail.current) {
      const strip=rail.current
      const pos=active.getBoundingClientRect()
      const frame=strip.getBoundingClientRect()
      if(pos.right>frame.right || pos.left<frame.left) strip.scrollBy({left:pos.left-frame.left-8})
    }
    let visible=false
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting})
    observer.observe(el)
    const observerCards=new IntersectionObserver(entries=>{
      for(const e of entries) if(e.intersectionRatio>=.5 && !document.hidden) {
        const match=picks.find(i=>String(i.id)===e.target.getAttribute('data-pick'))
        if(match) remember([match])
      }
    },{threshold:.5})
    el.querySelectorAll('[data-pick]').forEach(card=>observerCards.observe(card))
    const timer=setInterval(()=>{
      if (!visible || document.hidden || draft || paused || stopped || saving || Date.now()-lastTouch.current<25000 ||
        (el.contains(document.activeElement) && document.activeElement?.matches(':focus-visible')) ||
        document.querySelector('[aria-modal=true]')) return
      if(!compact && index<picks.length-1) setIndex(index+1)
      else if(!loading) { setIndex(0); rotate() }
    },compact?120000:30000)
    return ()=>{clearInterval(timer);observer.disconnect();observerCards.disconnect()}
  },[item,picks,draft,paused,stopped,saving,compact,loading,index,rotate])
  function refresh(){setIndex(0);rotate();rail.current?.scrollTo(0,0)}
  function closeFilters() {
    setDraft(null)
    filterButton.current?.focus({preventScroll:true})
  }
  function applyFilters() {
    const next=readPickFilters(draft)
    try { localStorage.setItem(filterKey,JSON.stringify(next)) }
    catch { toast.info('Filters will only apply during this visit.') }
    setFilters(next)
    closeFilters()
    refresh()
    section.current?.scrollIntoView({block:'nearest'})
  }
  return <section className={'picks'+(compact?' compact':'')} ref={section}
    onPointerDown={()=>{lastTouch.current=Date.now()}} onPointerEnter={e=>{if(e.pointerType==='mouse')setPaused(true)}} onPointerLeave={()=>setPaused(false)}>
    <div className="picks-header">
      <h2><Sparkles size={19}/>For you</h2>
      {<div className="pick-type">{(['tv','movie'] as Kind[]).map(k=>
        <button key={k} aria-pressed={kind===k} onClick={()=>{setKind(k);setIndex(0);rail.current?.scrollTo(0,0)}}>{k==='tv'?'Series':'Films'}</button>)}</div>}
      <button ref={filterButton} className="mix pick-filters-toggle" aria-label="Filter recommendations"
        aria-expanded={!!draft} onClick={()=>setDraft(draft?null:filters)}>
        <SlidersHorizontal size={18}/><span>Filters</span>{activeCount>0 && <b>{activeCount}</b>}
      </button>
      <button className="mix" aria-label="Refresh recommendations" disabled={loading} onClick={refresh}>
        {loading?<RefreshCw size={17} className="animate-spin"/>:<Shuffle size={18}/>}<span>New mix</span>
      </button>
      {compact && <button className="mix" aria-label="Open Discover" onClick={onExplore}><ChevronRight size={19}/></button>}
    </div>
    {draft && <div className="pick-filters" role="group" aria-label="Recommendation filters"
      onKeyDown={e=>{if(e.key==='Escape'||e.key==='BrowserBack'){e.preventDefault();closeFilters()}}}>
      {groups.map(key=><fieldset key={key}>
        <legend>{filterTitles[key]}</legend>
        <div>{Object.entries(filterOptions[key]).map(([value,label])=>{
          const selected=(draft[key] ?? '')===value
          return <button key={value} aria-pressed={selected} onClick={()=>setDraft({...draft,[key]:value})}>
            {selected && <Check size={14}/>}{label}
          </button>
        })}</div>
      </fieldset>)}
      <div className="pick-filter-actions">
        <button onClick={()=>setDraft({})}>Reset filters</button>
        <button onClick={closeFilters}>Cancel</button>
        <button onClick={applyFilters}>Apply</button>
      </div>
    </div>}
    {!item ? <div className="picks-empty" role="status"><Compass size={28}/>{!ready?'Waiting for your library…':loading?'Finding your next favourite…':error?'Couldn’t load recommendations. Try a new mix.':activeCount?'No matches. Try fewer filters or a new mix.':'No new matches in this mix. Try another.'}</div> : <>
      {!compact && <article className="pick-hero" data-pick={item.id}>
        <img key={item.id} alt="" className={item.backdrop_path?'landscape':'portrait'} src={item.backdrop_path?IMG_BASE+'/w1280'+item.backdrop_path:posterUrl(item.poster_path,'w500')!}/>
        <button className="pause-mix" aria-label={stopped?'Resume rotation':'Pause rotation'} onClick={()=>setStopped(!stopped)}>
          {stopped?<Play size={16}/>:<Pause size={16}/>}
        </button>
        <div className="pick-body">
          <div className="pick-reason"><WandSparkles size={15}/>{item.reason}</div>
          <h3>{item.name}</h3>
          <div className="pick-meta">{kind==='movie'?<Film size={14}/>:<Tv size={14}/>} {item.first_air_date.slice(0,4)} <RatingBadges kind={kind} id={item.id}/> {item.reason!==item.lane && <>· {item.lane}</>}</div>
          <p>{item.overview}</p>
          <div className="flex items-center gap-2">
            <button className="spotlight-action" onClick={()=>open(item)}>View details <ChevronRight size={17}/></button>
            <button className="spotlight-action save-pick" disabled={saving} onClick={add}>
              {saving?<RefreshCw className="animate-spin" size={16}/>:<BookmarkPlus size={17}/>} Watchlist
            </button>
          </div>
        </div>
      </article>}
      {!compact && <div className="pick-actions">
        <button aria-pressed={liked} onClick={()=>vote(item,liked?'clear':'more')}><Heart fill={liked?'currentColor':'none'} size={16}/>More like this</button>
        <button onClick={()=>vote(item,'less')}><ThumbsDown size={16}/>Less like this</button>
        <button onClick={()=>vote(item,'seen')}><Eye size={16}/>Seen it</button>
      </div>}
      {error && <p role="status">Couldn’t refresh. Keeping the last selection.</p>}
      <div className="pick-rail" ref={rail}>
        {picks.map((p,i)=><button key={p.id} data-pick={p.id} aria-pressed={compact?undefined:item.id===p.id}
          onClick={()=>{if(compact || item.id===p.id)open(p);else setIndex(i)}}>
          <span className="poster-art"><img alt="" src={posterUrl(p.poster_path)!} loading="lazy"/><RatingBadges overlay kind={p.kind} id={p.id}/></span>
          <strong>{p.name}</strong><small>{p.lane}</small>
        </button>)}
      </div>
    </>}
  </section>
}
