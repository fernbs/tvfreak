// Also embedded into the standalone TV add-on by scripts/sync-taste.mjs.
// No browser, storage or network dependencies in the ranking rules.
export type Kind = 'tv' | 'movie'
export type Taste = { kind: Kind; tmdbId: number; signal:'more'|'less'|'seen'; title:string; genreIds:number[] }
export type HistoryRow = { tmdbId:number|null; title:string; genreIds?:number[]; queue?:string; updatedAt?:Date|string }
export type Candidate = {
  id:number; title?:string; name?:string; first_air_date?:string; release_date?:string
  poster_path:string|null; backdrop_path?:string|null; overview?:string; genre_ids?:number[]
  vote_average?:number; vote_count?:number; adult?:boolean
}
export type Source = { path:string; seed?:string }
export type Pool = { items:Candidate[]; seed?:string }
export type PickItem = Candidate & {kind:Kind; name:string; first_air_date:string; overview:string; lane:string; reason:string; score:number}

function variation(id:number, round:number) {
  const n = Math.sin(id * 19.17 + round * 3.71) * 12375.4321
  return n - Math.floor(n)
}

export const filterOptions = {
  mix: {'':'All genres', scifi:'Sci-fi & fantasy', comedy:'Comedy', adventure:'Action & adventure', thriller:'Thriller & mystery', warm:'Feel-good drama'},
  era: {'':'Any year', recent:'Since 2020', '2010s':'2010–2019', classic:'Before 2010'},
  animation: {'':'Any', hide:'Exclude', only:'Only animation'},
  horror: {'':'Exclude', allow:'Allow'},
}
export type PickFilters = Partial<Record<keyof typeof filterOptions,string>>

export function readPickFilters(raw:unknown):PickFilters {
  const clean:PickFilters = {}
  if (!raw || typeof raw!=='object') return clean
  for (const key of Object.keys(filterOptions) as (keyof PickFilters)[]) {
    const value=(raw as PickFilters)[key]
    if (value && typeof value==='string' && Object.hasOwn(filterOptions[key],value)) clean[key]=value
  }
  return clean
}

function genresFor(kind:Kind, mix?:string):number[] {
  switch(mix) {
    case 'scifi': return kind==='tv'?[10765]:[14,878]
    case 'comedy': return [35]
    case 'adventure': return kind==='tv'?[10759]:[12,28]
    case 'thriller': return kind==='tv'?[9648,80]:[9648,53,80]
    case 'warm': return [18]
    default: return []
  }
}

export function sources(kind:Kind, rows:HistoryRow[], taste:Taste[], round:number, filters:PickFilters={}):Source[] {
  const tv = kind === 'tv'
  const lanes = tv ? ['10765','35','10759','9648|80','18,35'] : ['14|878','35','12','28|53','18,10749']
  const genres=genresFor(kind,filters.mix)
  const exclude=tv?[10762,10763,10764,10767,10766,10768]:[10752]
  if (!tv && filters.horror!=='allow') exclude.push(27)
  if (filters.animation==='hide') exclude.push(16)
  const date=tv?'first_air_date':'primary_release_date'
  const choices = [0,1,2,3,4]
  const paths:Source[] = choices.map(i => {
    const deep = (round+i) % 3 !== 0
    let genre=genres.length?genres.join('|'):lanes[i]
    if (filters.mix==='warm') genre=['18,10751','18,35','18','18,10751','18,35'][i]
    // TMDB uses commas for AND, pipes for OR. Select one alternative per animation query.
    if (filters.animation==='only') {
      const alternatives=genre.split('|')
      genre=alternatives[(round+i)%alternatives.length]+',16'
    }
    const params = new URLSearchParams({
      with_genres:genre, without_genres:exclude.join(','), 'vote_count.gte':tv?'35':'70',
      'vote_average.gte':tv?'6.7':'6.3',
      sort_by:deep?'vote_average.desc':'popularity.desc',
      page:String(1 + ((round * 7 + i * 5) % (deep ? 18 : 6))),
    })
    // Keep a first-page source for small catalogs and a changing range of years.
    if (i === 0) params.set('page','1')
    if (i===1 || i===2 || i===4) params.set('vote_count.lte',tv?'1400':'2600')
    if (i===4) params.set('page',String(1+round%8))
    if (filters.era==='recent') params.set(date+'.gte','2020-01-01')
    if (filters.era==='2010s') {
      params.set(date+'.gte','2010-01-01')
      params.set(date+'.lte','2019-12-31')
    }
    if (filters.era==='classic') params.set(date+'.lte','2009-12-31')
    if (genres.length || filters.animation==='only' || filters.era) {
      // Retain broad, high-quality sources even for narrow combinations.
      if (i<2) {
        params.set('page','1')
        params.set('sort_by',i===0?'popularity.desc':'vote_average.desc')
      } else params.set('page',String(2+(round+i)%6))
    } else if (i === 0) params.set(tv?'first_air_date_year':'primary_release_year',
      String(new Date().getFullYear()-round%15))
    return {path:'/discover/'+kind+'?'+params}
  })
  const likes = taste.filter(t=>t.kind===kind && t.signal==='more')
  const history = rows.filter(r=>r.tmdbId && ['watching','completed','caughtup'].includes(r.queue ?? ''))
    .sort((a,b)=>Date.parse(String(b.updatedAt))-Date.parse(String(a.updatedAt)))
  const selected = new Set<number>()
  function add(row?:HistoryRow) {
    if (!row?.tmdbId || selected.has(row.tmdbId)) return
    selected.add(row.tmdbId)
    paths.push({path:'/'+kind+'/'+row.tmdbId+'/recommendations',seed:row.title})
  }
  if(likes.length) add(likes[round % likes.length])
  if(history.length) add(history[round % Math.min(8,history.length)])
  add(history[Math.floor(variation(47,round)*history.length)])
  return paths
}

// TMDB groups television fantasy with science fiction, and has no separate
// horror genre for shows. Check English and Spanish metadata on both surfaces.
export function laneFor(item:Candidate, allowHorror=false) {
  const g = item.genre_ids ?? []
  const has = (...ids:number[])=>ids.some(id=>g.includes(id))
  const plot = [item.title,item.name,item.overview].join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  if (item.adult || has(10752,10768,10762,10763,10764,10767,10766)) return ''
  const horror = has(27) || /\b(horror|terror|terrorifico\w*|terrorize\w*|aterroriza\w*|evil spirits?|espiritus malignos|chilling|escalofriante\w*|gore|slasher|zombies?|undead|demonic|possessed|posesion demoniaca|haunted house|bloodthirsty|terrifying|haunting|pesadilla|nightmarish|sadistic|macabre|satanic|satanic[oa]|survival horror|paranormal)\b/.test(plot)
  if (horror && !allowHorror) return ''
  if (/\b(devastating tragedy|deadly virus|brutalidad|serial killer|asesino en serie|tortur\w*|rape|sexual assault|violacion|abuso sexual|suicid\w*|terminal illness|cancer|holocaust\w*|genocid\w*|violencia domestica|domestic abuse|child abuse|grief|bereavement|devastating loss|duelo|brutal murder|asesinato brutal)\b/.test(plot)) return ''
  if (has(80) && /\b(disappearance|vanished|disappeared|desaparicion|desaparecid\w*|pimp|homicide|homicidio|trafficking|trata de|abduction|true crime)\b/.test(plot)) return ''
  const warm = /\b(heartwarming|uplifting|feel.good|second chance|unlikely friendship|found family|new beginning|reencuentro|segunda oportunidad|entranable|amistad inesperada|volver a empezar)\b/.test(plot)
  if (has(18,80) && /\b(raw (urban )?drama|gritty|desgarrador\w*|imprisoned|ruthless|caged|devastating|desolador\w*|torn apart|destrozad\w*)\b/.test(plot)) return ''
  if (has(18) && /\b(fleeing the war|huye de la guerra|last survivor|ultimo superviviente|murder|asesinato|tragedy|tragedia|tragic|tragic[oa]|death of|muerte de|kidnapped|secuestro|abuse|abuso|addiction|adiccion|trauma|violent|violencia|war.torn|revenge|venganza|brutal|despair|massacre)\b/.test(plot)) return ''
  if (has(18) && !warm && (g[0]===18 && !has(35,10751) || !has(14,878,10765,12,10759,28,35,53,9648,10751))) return ''
  if (horror) return 'Horror'
  if (has(14,10765,878)) return 'Sci-fi & fantasy'
  if (has(18) && (warm || has(10751)) && !has(53,9648,80)) return 'Feel-good drama'
  if (has(35)) return 'Comedy'
  if (has(12,10759)) return 'Adventure'
  if (has(53,9648)) return 'Suspense'
  if (has(28)) return 'Action'
  return warm && has(18) ? 'Feel-good drama' : ''
}

export function rankPicks(kind:Kind, pools:Pool[], rows:HistoryRow[], taste:Taste[], round:number,
  recent:Set<number> = new Set(), today = new Date().toISOString().slice(0,10), filters:PickFilters={}):PickItem[] {
  const genres=genresFor(kind,filters.mix)
  const known = new Set(rows.map(r=>r.tmdbId))
  const normalize=(s:string)=>s.toLowerCase().trim().replace(/\s+/g,' ')
  const unmatched=new Set(rows.filter(r=>!r.tmdbId && r.title).map(r=>normalize(r.title)))
  const weights = new Map<number,number>()
  function learn(genres:number[]|undefined, delta:number) {
    for (const id of genres ?? []) weights.set(id,(weights.get(id) ?? 0)+delta)
  }
  for(const row of rows) {
    learn(row.genreIds, row.queue==='dropped' ? -.12 : row.queue==='watchlist' ? .025 : .07)
  }
  for(const [id,value] of weights) weights.set(id,Math.tanh(value)*.7)
  for (const pref of taste) {
    if (pref.kind !== kind) continue
    if(pref.signal!=='more') known.add(pref.tmdbId)
    learn(pref.genreIds,pref.signal==='more'?1.5:pref.signal==='less'?-1:0)
  }
  const scores = new Map<number,PickItem>()
  for (const pool of pools) {
    for (const item of pool.items) {
      const date = item.first_air_date || item.release_date || ''
      const name = item.name || item.title
      if (!name || !item.poster_path || !item.id || known.has(item.id) || unmatched.has(normalize(name)) || !date || date>today) continue
      if (filters.era==='recent' && date<'2020' || filters.era==='classic' && date>='2010' ||
          filters.era==='2010s' && (date<'2010' || date>='2020')) continue
      const animated=item.genre_ids?.includes(16)
      if (filters.animation==='hide' && animated || filters.animation==='only' && !animated) continue
      if (genres.length && !genres.some(g=>item.genre_ids?.includes(g))) continue
      const lane = laneFor(item,filters.horror==='allow')
      if (!lane || filters.mix==='warm' && lane!=='Feel-good drama') continue
      const rating = item.vote_average ?? 0
      const votes = item.vote_count ?? 0
      if (rating < (kind==='tv'?6.5:6.1) || votes < 12) continue
      const prev = scores.get(item.id)
      if (prev) {
        if(pool.seed) { prev.reason='More like '+pool.seed; prev.score+=.45 }
        continue
      }
      const familiar = votes > (kind==='tv'?2000:4500)
      const sequel=kind==='movie' && /\b(part|chapter|parte|capitulo|arc)\s+(\d+|[ivx]+|two|three|dos|tres)\b|\s(?:[2-9]|II|III|IV)(?:$|:)/i.test(name)
      const quality = (rating-6.5)*votes/(votes+65) - (familiar?1.12:0) - (sequel?1.6:0)
      const affinity = (item.genre_ids ?? []).reduce((sum,g)=>sum+Math.tanh(weights.get(g) ?? 0),0)
      const favorite = ['Comedy','Adventure','Sci-fi & fantasy'].includes(lane)
      const tone = lane==='Feel-good drama' ? .4 : item.genre_ids?.includes(18) && lane!=='Comedy' ? -.4 : 0
      const score = quality + tone + (favorite?1.05:.45) + .85*Math.tanh(affinity) + (pool.seed?.length ? .55 : 0)
        + variation(item.id,round)*1.28 - (recent.has(item.id)?10:0)
      scores.set(item.id,{...item,kind,name,overview:item.overview ?? '',first_air_date:date,lane,score,
        reason: pool.seed?'More like '+pool.seed : lane})
    }
  }
  // Penalize consecutive similar choices without changing the order as the UI renders.
  const sorted = [...scores.values()].sort((a,b)=>b.score-a.score)
  const result:PickItem[] = []
  const counts = new Map<string,number>()
  while(sorted.length && result.length<80) {
    let best=0, high=-Infinity
    sorted.forEach((item,i)=>{
      const repeatsFormat = item.genre_ids?.includes(16) && result.slice(-3).some(p=>p.genre_ids?.includes(16))
      const adjusted=item.score - (repeatsFormat?1.9:0) - Math.min(2,(counts.get(item.lane) ?? 0)*.35)
        - (result.at(-1)?.lane===item.lane?1.25:0)
      if (adjusted>high) { high=adjusted;best=i }
    })
    const [item]=sorted.splice(best,1)
    result.push(item)
    counts.set(item.lane,(counts.get(item.lane) ?? 0)+1)
  }
  return result
}
