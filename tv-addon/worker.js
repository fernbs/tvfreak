// TVFREAK para Stremio — addon de catálogos
// Worker de Cloudflare (JavaScript, se pega tal cual en el editor del dashboard).
//
// Bindings necesarios en el worker:
//   DB          -> base D1 "tvfreak" (la misma que usa la app)
//   TMDB_TOKEN  -> secreto con el "API Read Access Token" de TMDB (Bearer)
//
// Qué toca de la base de datos:
//   - Los catálogos leen la biblioteca. La sincronización autenticada modifica historial, listas y reproducción.

const POSTER = 'https://image.tmdb.org/t/p/w342'
const TMDB = 'https://api.themoviedb.org/3'
const PAGE = 100
const LANG = 'es-ES'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}

// ── Catálogos de la biblioteca ──────────────────────────────────────────
// Cada uno es una consulta a D1. "kind" es el tipo de TMDB (tv o movie).
const LIBRARY = {
  tvf_watching: {
    type: 'series', name: 'Series en curso', kind: 'tv',
    sql: `SELECT * FROM tv_series_queue WHERE queue='watching' AND tmdbId IS NOT NULL ORDER BY COALESCE(pausedAt,updatedAt) DESC, id ASC`,
  },
  tvf_series_pending: {
    type: 'series', name: 'Series por empezar', kind: 'tv',
    sql: `SELECT * FROM tv_series_queue WHERE queue='watchlist' AND tmdbId IS NOT NULL ORDER BY addedAt DESC, id ASC`,
  },
  tvf_uptodate: {
    type: 'series', name: 'Series al día', kind: 'tv',
    sql: `SELECT * FROM tv_series_queue WHERE queue='caughtup' AND tmdbId IS NOT NULL ORDER BY (nextEpisodeDate IS NULL), nextEpisodeDate ASC, title ASC, id ASC`,
  },
  tvf_completed: {
    type: 'series', name: 'Series terminadas', kind: 'tv',
    sql: `SELECT * FROM tv_series_queue WHERE queue='completed' AND tmdbId IS NOT NULL ORDER BY updatedAt DESC, id ASC`,
  },
  tvf_dropped: {
    type: 'series', name: 'Abandonadas', kind: 'tv',
    sql: `SELECT * FROM series WHERE status = 'dropped' ORDER BY updatedAt DESC`,
  },
  tvf_rewatch: {
    type: 'series', name: 'Para volver a ver', kind: 'tv',
    // Completadas con mejor nota de IMDb, y entre iguales la que viste hace más tiempo
    sql: `SELECT * FROM series WHERE status = 'completed'
          ORDER BY CAST(COALESCE(imdbRating, '0') AS REAL) DESC, updatedAt ASC LIMIT 60`,
  },
  tvf_movies_pending: {
    type: 'movie', name: 'Películas por empezar', kind: 'movie',
    sql: `SELECT * FROM tv_movie_queue WHERE queue='watchlist' AND tmdbId IS NOT NULL ORDER BY addedAt DESC, id ASC`,
  },
  tvf_movies_watching: {
    type: 'movie', name: 'Películas a medias', kind: 'movie',
    sql: `SELECT * FROM tv_movie_queue WHERE queue='watching' AND tmdbId IS NOT NULL ORDER BY pausedAt DESC, id ASC`,
  },
  tvf_movies_completed: {
    type: 'movie', name: 'Películas vistas', kind: 'movie',
    sql: `SELECT * FROM tv_movie_queue WHERE queue='completed' AND tmdbId IS NOT NULL ORDER BY updatedAt DESC, id ASC`,
  },
  tvf_movies_rewatch: {
    type: 'movie', name: 'Para volver a ver', kind: 'movie',
    sql: `SELECT * FROM movies WHERE status = 'completed'
          ORDER BY CAST(COALESCE(imdbRating, '0') AS REAL) DESC, updatedAt ASC LIMIT 60`,
  },
}

// ── Utilidades ──────────────────────────────────────────────────────────
function json(data, maxAge = 300, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}`,
      ...CORS,
    },
  })
}

function parseExtra(raw) {
  const out = {}
  if (!raw) return out
  for (const part of raw.split('&')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    out[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1))
  }
  return out
}

async function tmdb(env, path) {
  const sep = path.includes('?') ? '&' : '?'
  const res = await fetch(`${TMDB}${path}${sep}language=${LANG}`, {
    headers: { Authorization: `Bearer ${env.TMDB_TOKEN}`, Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`TMDB ${res.status} en ${path}`)
  return res.json()
}

async function ensureTable(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS stremio_ids (
       kind TEXT NOT NULL,
       tmdbId INTEGER NOT NULL,
       imdbId TEXT,
       PRIMARY KEY (kind, tmdbId)
     )`
  ).run()
}

// Devuelve un Map tmdbId -> imdbId. Busca primero en la caché de D1 y
// pide a TMDB como mucho "budget" ids que falten (límite de 50 peticiones
// externas por llamada en el plan gratis de Workers).
async function resolveImdb(env, kind, tmdbIds, budget = 35) {
  const ids = [...new Set(tmdbIds.filter(Boolean))]
  const map = new Map()
  if (ids.length === 0) return map

  // D1 admite hasta 100 parámetros por consulta: troceamos
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const q = `SELECT tmdbId, imdbId FROM stremio_ids WHERE kind = ? AND tmdbId IN (${chunk.map(() => '?').join(',')})`
    const { results } = await env.DB.prepare(q).bind(kind, ...chunk).all()
    for (const r of results) map.set(r.tmdbId, r.imdbId) // imdbId puede ser null (TMDB no lo tiene)
  }

  const missing = ids.filter(id => !map.has(id)).slice(0, budget)
  if (missing.length === 0) return map

  const found = await Promise.all(missing.map(async id => {
    try {
      const ext = await tmdb(env, `/${kind}/${id}/external_ids`)
      return [id, ext.imdb_id || null]
    } catch {
      return [id, undefined] // error temporal: no lo guardamos, se reintenta otro día
    }
  }))

  const stmts = []
  for (const [id, imdb] of found) {
    if (imdb === undefined) continue
    map.set(id, imdb)
    stmts.push(env.DB.prepare(
      'INSERT OR REPLACE INTO stremio_ids (kind, tmdbId, imdbId) VALUES (?, ?, ?)'
    ).bind(kind, id, imdb))
  }
  if (stmts.length) await env.DB.batch(stmts)
  return map
}

function shortDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d)) return ''
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })
}

// Fila de D1 -> "meta preview" de Stremio
function rowToMeta(row, type, imdbId) {
  const date = row.firstAirDate || row.releaseDate || ''
  const meta = {
    id: imdbId,
    type,
    name: row.title,
    poster: row.posterPath ? POSTER + row.posterPath : undefined,
    posterShape: 'poster',
    releaseInfo: date.slice(0, 4) || undefined,
    description: row.overview || undefined,
    imdbRating: row.imdbRating || undefined,
  }
  if (row.nextEpisodeDate && new Date(row.nextEpisodeDate) >= new Date(Date.now() - 864e5)) {
    const when = `Próximo capítulo: ${shortDate(row.nextEpisodeDate)}`
    meta.releaseInfo = when
    meta.description = row.overview ? `${when}\n\n${row.overview}` : when
  }
  return meta
}

// Resultado de TMDB -> "meta preview"
function tmdbToMeta(item, type, imdbId) {
  const date = item.first_air_date || item.release_date || ''
  return {
    id: imdbId,
    type,
    name: item.name || item.title,
    poster: item.poster_path ? POSTER + item.poster_path : undefined,
    posterShape: 'poster',
    releaseInfo: date.slice(0, 4) || undefined,
    description: item.overview || undefined,
    // Sin imdbRating: vote_average es la nota de TMDB y Nuvio la pintaría como IMDb.
    // La nota IMDb real la pone Nuvio desde MDBList.
  }
}

// ── Manifest ────────────────────────────────────────────────────────────
async function buildManifest(env) {
  const [s, m] = await Promise.all([
    env.DB.prepare(`SELECT DISTINCT title FROM series WHERE tmdbId IS NOT NULL ORDER BY title`).all(),
    env.DB.prepare(`SELECT DISTINCT title FROM movies WHERE tmdbId IS NOT NULL ORDER BY title`).all(),
  ])
  const seriesTitles = s.results.map(r => r.title)
  const movieTitles = m.results.map(r => r.title).slice(0, 500)

  // Listas propias con alguna película (la tabla no existe hasta que la tele habla con el worker)
  let lists = []
  try {
    lists = (await env.DB.prepare(
      `SELECT l.id, l.name FROM tv_lists l
       WHERE EXISTS (SELECT 1 FROM tv_list_items i WHERE i.listId = l.id) ORDER BY l.rank, l.id`).all()).results
  } catch {}

  const catalogs = [
    ...['tvf_series_pending', 'tvf_movies_pending', 'tvf_watching', 'tvf_movies_watching', 'tvf_uptodate'].map(id => ({
      type: LIBRARY[id].type, id, name: LIBRARY[id].name, extra: [{ name: 'skip' }],
    })),
    ...lists.map(l => ({ type: 'movie', id: `tvf_list_${l.id}`, name: l.name, extra: [{ name: 'skip' }] })),
    { type: 'series', id: 'tvf_recs_series', name: 'Series para descubrir' },
    { type: 'movie', id: 'tvf_recs_movies', name: 'Cine para descubrir' },
    ...['tvf_rewatch', 'tvf_movies_rewatch', 'tvf_completed', 'tvf_movies_completed', 'tvf_dropped'].map(id => ({
      type: LIBRARY[id].type, id, name: LIBRARY[id].name, extra: [{ name: 'skip' }],
    })),
    // Solo en "Descubrir": eliges una serie/película del desplegable y salen las parecidas
    {
      type: 'series', id: 'tvf_similar_series', name: 'Parecidas a…',
      extra: [{ name: 'genre', isRequired: true, options: seriesTitles }],
    },
    {
      type: 'movie', id: 'tvf_similar_movies', name: 'Parecidas a…',
      extra: [{ name: 'genre', isRequired: true, options: movieTitles }],
    },
  ]

  return {
    id: 'com.fernbs.tvfreak',
    version: '1.3.1',
    name: 'TVFREAK',
    description: 'Por empezar reúne lo guardado. Sigue lo que ya empezaste en Seguir viendo. Series al día espera nuevos episodios.',
    resources: ['catalog'],
    types: ['series', 'movie'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs,
    behaviorHints: { configurable: false, configurationRequired: false },
  }
}

// ── Catálogos ───────────────────────────────────────────────────────────
// A foreground TV only needs a change signal. Never return activity dates,
// library ids, titles or progress. The existing triggers update tv_activity
// in the same transaction as the mobile write. MAX(id) uses the primary key
// and distinguishes inserts in the same millisecond, including bulk imports.
async function libraryVersion(env) {
  const state = await env.DB.prepare(`
    SELECT (SELECT MAX(id) FROM series) AS seriesId,
           (SELECT MAX(id) FROM movies) AS movieId,
           (SELECT at FROM tv_activity WHERE key='episodes') AS episodes,
           (SELECT at FROM tv_activity WHERE key='movies') AS movies,
           (SELECT at FROM tv_activity WHERE key='paused_episodes') AS pausedSeries,
           (SELECT at FROM tv_activity WHERE key='paused_movies') AS pausedMovies,
           (SELECT at FROM tv_activity WHERE key='watchlist') AS watchlist,
           (SELECT group_concat(id || ':' || updatedAt) FROM
              (SELECT id, updatedAt FROM tv_lists ORDER BY id)) AS lists
  `).first()
  async function stamp(...values) {
    const bytes = new TextEncoder().encode(JSON.stringify(values))
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return Array.from(hash.slice(0, 12), n => n.toString(16).padStart(2, '0')).join('')
  }
  const stamps = await Promise.all([
    stamp('series', state.seriesId, state.episodes, state.pausedSeries),
    stamp('movies', state.movieId, state.movies, state.pausedMovies),
    stamp('lists', state.lists),
    stamp('queue', state.watchlist),
  ])
  return new Response(stamps.join('.'), {
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'private, no-store' },
  })
}

async function libraryCatalog(env, cat, extra) {
  const skip = parseInt(extra.skip || '0', 10) || 0
  const { results } = await env.DB.prepare(cat.sql).all()
  const page = results.slice(skip, skip + PAGE)
  // Aquí no hay más llamadas externas, así que gastamos casi todo el límite de 50
  const ids = await resolveImdb(env, cat.kind, page.map(r => r.tmdbId), 45)
  // A new release or temporary TMDB failure must not hide a saved title.
  const metas = page.map(r => rowToMeta(r, cat.type, ids.get(r.tmdbId) || `tmdb:${r.tmdbId}`))
  return { metas }
}

// BEGIN TVFREAK RANKING
// Also embedded into the standalone TV add-on by scripts/sync-taste.mjs.
// No browser, storage or network dependencies in the ranking rules.

function variation(id, round) {
  const n = Math.sin(id * 19.17 + round * 3.71) * 12375.4321
  return n - Math.floor(n)
}

const filterOptions = {
  mix: {'':'All genres', scifi:'Sci-fi & fantasy', comedy:'Comedy', adventure:'Action & adventure', thriller:'Thriller & mystery', warm:'Feel-good drama'},
  era: {'':'Any year', recent:'Since 2020', '2010s':'2010–2019', classic:'Before 2010'},
  animation: {'':'Any', hide:'Exclude', only:'Only animation'},
  horror: {'':'Exclude', allow:'Allow'},
}

function readPickFilters(raw)             {
  const clean             = {}
  if (!raw || typeof raw!=='object') return clean
  for (const key of Object.keys(filterOptions)) {
    const value=(raw)[key]
    if (value && typeof value==='string' && Object.hasOwn(filterOptions[key],value)) clean[key]=value
  }
  return clean
}

function genresFor(kind, mix)          {
  switch(mix) {
    case 'scifi': return kind==='tv'?[10765]:[14,878]
    case 'comedy': return [35]
    case 'adventure': return kind==='tv'?[10759]:[12,28]
    case 'thriller': return kind==='tv'?[9648,80]:[9648,53,80]
    case 'warm': return [18]
    default: return []
  }
}

function sources(kind, rows, taste, round, filters            ={})          {
  const tv = kind === 'tv'
  const lanes = tv ? ['10765','35','10759','9648|80','18,35'] : ['14|878','35','12','28|53','18,10749']
  const genres=genresFor(kind,filters.mix)
  const exclude=tv?[10762,10763,10764,10767,10766,10768]:[10752]
  if (!tv && filters.horror!=='allow') exclude.push(27)
  if (filters.animation==='hide') exclude.push(16)
  const date=tv?'first_air_date':'primary_release_date'
  const choices = [0,1,2,3,4]
  const paths          = choices.map(i => {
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
  const selected = new Set()
  function add(row) {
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
function laneFor(item, allowHorror=false) {
  const g = item.genre_ids ?? []
  const has = (...ids)=>ids.some(id=>g.includes(id))
  const plot = [item.title,item.name,item.overview].join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  if (item.adult || has(10752,10768,10762,10763,10764,10767,10766)) return ''
  const horror = has(27) || /\b(horror|terror|terrorifico\w*|terrorize\w*|aterroriza\w*|evil spirits?|espiritus malignos|chilling|escalofriante\w*|gore|slasher|zombies?|undead|demonic|possessed|posesion demoniaca|haunted house|bloodthirsty|terrifying|haunting|pesadilla|nightmarish|sadistic|macabre|satanic|satanic[oa]|survival horror|paranormal)\b/.test(plot)
  if (horror && !allowHorror) return ''
  if (/\b(devastating tragedy|deadly virus|brutalidad|serial killer|asesino en serie|tortur\w*|rape|sexual assault|violacion|abuso sexual|suicid\w*|terminal illness|cancer|holocaust\w*|genocid\w*|violencia domestica|domestic abuse|child abuse|grief|bereavement|devastating loss|duelo|brutal murder|asesinato brutal)\b/.test(plot)) return ''
  if (has(80) && /\b(disappearance|vanished|disappeared|desaparicion|desaparecid\w*|pimp|homicide|homicidio|trafficking|trata de|abduction|true crime)\b/.test(plot)) return ''
  const warm = /\b(heartwarming|uplifting|feel.good|second chance|unlikely friendship|found family|new beginning|reencuentro|segunda oportunidad|entranable|amistad inesperada|volver a empezar)\b/.test(plot)
  if (has(18,80) && /\b(raw (urban)?drama|gritty|desgarrador\w*|imprisoned|ruthless|caged|devastating|desolador\w*|torn apart|destrozad\w*)\b/.test(plot)) return ''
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

function rankPicks(kind, pools, rows, taste, round,
  recent             = new Set(), today = new Date().toISOString().slice(0,10), filters            ={})            {
  const genres=genresFor(kind,filters.mix)
  const known = new Set(rows.map(r=>r.tmdbId))
  const normalize=(s)=>s.toLowerCase().trim().replace(/\s+/g,' ')
  const unmatched=new Set(rows.filter(r=>!r.tmdbId && r.title).map(r=>normalize(r.title)))
  const weights = new Map()
  function learn(genres, delta) {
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
  const scores = new Map()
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
  const result            = []
  const counts = new Map()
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
// END TVFREAK RANKING

async function profileFor(env, kind) {
  const view = kind === 'tv' ? 'tv_series_queue' : 'tv_movie_queue'
  const [library, preferences, lists] = await Promise.all([
    env.DB.prepare(`SELECT tmdbId,title,genreIds,queue,updatedAt FROM ${view} WHERE tmdbId IS NOT NULL`).all(),
    env.DB.prepare('SELECT * FROM tv_taste WHERE kind=? ORDER BY updatedAt DESC').bind(kind).all(),
    kind === 'movie' ? env.DB.prepare('SELECT DISTINCT tmdbId,title FROM tv_list_items').all() : {results:[]},
  ])
  const withGenres = row => {
    try {
      const genres = JSON.parse(row.genreIds || '[]')
      return {...row, genreIds:Array.isArray(genres) ? genres : []}
    } catch { return {...row, genreIds:[]} }
  }
  return {rows:[...library.results.map(withGenres),...lists.results], taste:preferences.results.map(withGenres)}
}

async function tvSuggestions(env,kind,seed,recent,filters) {
  const round = Math.floor(Date.now()/600000)
  const {rows,taste} = await profileFor(env,kind)
  const plan = seed ? ['recommendations','similar'].map(path=>({path:`/${kind}/${seed}/${path}`}))
    : sources(kind,rows,taste,round,filters)
  if (seed) rows.push({tmdbId:seed})
  const pools=await Promise.all(plan.map(async source=>({
    seed:source.seed,
    items:await tmdb(env,source.path).then(r=>r.results || []).catch(()=>[]),
  })))
  return rankPicks(kind,pools,rows,taste,round,recent,undefined,filters)
}

async function recsCatalog(env,kind,type,seed,request,filters) {
  // Cool down the last few mixes per edge location. A cache miss is harmless.
  // Never write a browsing history to the user's library on a catalog GET.
  const key=request && new Request(new URL('/rotation/'+kind,request.url))
  const prior=key && await caches.default.match(key).then(r=>r?.json()).catch(()=>null)
  const recent=new Set(Array.isArray(prior)?prior:[])
  const top=(await tvSuggestions(env,kind,seed,recent,filters)).slice(0,26)
  const ids=await resolveImdb(env,kind,top.map(t=>t.id),26)
  const resolved=top.filter(t=>ids.get(t.id))
  if (key && resolved.length) {
    for (const t of resolved.slice(0,12)) { recent.delete(t.id); recent.add(t.id) }
    await caches.default.put(key,json([...recent].slice(-60),86400)).catch(()=>{})
  }
  return {metas:resolved.map(t=>tmdbToMeta(t,type,ids.get(t.id)))}
}

async function similarCatalog(env,kind,type,title) {
  const table = kind === 'tv' ? 'series' : 'movies'
  const row=await env.DB.prepare(`SELECT tmdbId FROM ${table} WHERE title=? AND tmdbId IS NOT NULL LIMIT 1`).bind(title).first()
  return row ? recsCatalog(env,kind,type,row.tmdbId) : {metas:[]}
}

// Caché de Cloudflare para las respuestas que llaman mucho a TMDB
async function cached(request, ctx, maxAge, build) {
  const cache = caches.default
  const key = new Request(new URL(request.url).toString(), { method: 'GET' })
  const hit = await cache.match(key)
  // Un despliegue no purga automáticamente las copias anteriores de 12 horas.
  if (hit && hit.headers.get('Cache-Control') === `public, max-age=${maxAge}`) return hit
  const data = await build()
  if (!data.metas?.length) return json(data,0)
  const res = json(data, maxAge)
  ctx.waitUntil(cache.put(key, res.clone()))
  return res
}

// ── Página de inicio con botón de instalar ──────────────────────────────
function homePage(host) {
  const manifest = `https://${host}/manifest.json`
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>TVFREAK para Stremio</title>
<style>body{font-family:system-ui,sans-serif;background:#0c0d12;color:#eee;max-width:560px;margin:48px auto;padding:0 16px}
a.b{display:inline-block;background:#a6ff38;color:#0c100e;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:600}
code{background:#1E1E1E;padding:2px 6px;border-radius:4px;word-break:break-all}</style></head><body>
<h1>TVFREAK para Stremio</h1>
<p><a class="b" href="stremio://${host}/manifest.json">Instalar en Stremio</a></p>
<p>Si el botón no abre Stremio, copia esta dirección en Stremio &gt; Addons &gt; buscar:</p>
<p><code>${manifest}</code></p></body></html>`
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

// ── Enlace corto a la última versión de tu app (GitHub Releases) ────────
// Elige el APK universal; si no hay, el de 32 bits (armeabi-v7a), que funciona en cualquier tele.
const APP_REPO = 'fernbs/NuvioTV'          // <worker>/app -> tu Nuvio
const SHORTCUT_REPO = 'fernbs/tvfreak-tv'  // <worker>/web -> acceso directo a tu página
// Enlace fijo de GitHub a la última release, sin pasar por la API
// (la API sin token limita las consultas desde las IP compartidas de Cloudflare).
// Si cambias el nombre del APK en el workflow, cámbialo también aquí.
const APK_FILE = {
  [APP_REPO]: 'app-full-universal-release.apk',
  [SHORTCUT_REPO]: 'app-release.apk',
}
async function latestApk(env, repo = APP_REPO) {
  return Response.redirect(`https://github.com/${repo}/releases/latest/download/${APK_FILE[repo]}`, 302)
}

// ── Router ──────────────────────────────────────────────────────────────
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS })

    const url = new URL(request.url)
    const path = url.pathname

    // Enlace corto para instalar la app en la tele con Downloader: <worker>/app
    if (path === '/app') return latestApk(env)
    if (path === '/web') return latestApk(env, SHORTCUT_REPO)

    // Parte para la app de la tele (Nuvio): habla "como Trakt" sobre la base TVFREAK
    if (path.startsWith('/trakt/') || path === '/activate' || path.startsWith('/activate/')) {
      return traktRouter(request, env, ctx, url)
    }

    if (request.method !== 'GET') return json({ error: 'Solo GET' }, 0, 405)

    try {
      if (path === '/' || path === '/configure') return homePage(url.host)

      if (path === '/library-version') return await libraryVersion(env)
      await ensureTable(env)

      if (path === '/manifest.json') return tj(await buildManifest(env))

      // /catalog/{type}/{id}.json  o  /catalog/{type}/{id}/{extra}.json
      const m = path.match(/^\/catalog\/(series|movie)\/([^/]+?)(?:\/([^/]+))?\.json$/)
      if (m) {
        const [, type, id, rawExtra] = m
        const extra = parseExtra(rawExtra)

        if (LIBRARY[id] && LIBRARY[id].type === type) {
          return tj(await libraryCatalog(env, LIBRARY[id], extra))
        }

        const lm = id.match(/^tvf_list_(\d+)$/)
        if (lm && type === 'movie') return tj(await listCatalog(env, parseInt(lm[1], 10), extra))

        const kind = type === 'series' ? 'tv' : 'movie'

        if (id === 'tvf_recs_series' || id === 'tvf_recs_movies') {
          if (extra.skip && extra.skip !== '0') return json({ metas: [] }, 3600)
          return cached(request, ctx, 300, () => recsCatalog(env, kind, type, undefined, request, readPickFilters(extra)))
        }

        if (id === 'tvf_similar_series' || id === 'tvf_similar_movies') {
          if (!extra.genre || (extra.skip && extra.skip !== '0')) return json({ metas: [] }, 3600)
          return cached(request, ctx, 300, () => similarCatalog(env, kind, type, extra.genre))
        }
      }

      return json({ error: 'No encontrado' }, 0, 404)
    } catch (err) {
      // Stremio espera siempre { metas: [...] }; devolvemos vacío y dejamos el error a la vista
      return new Response(JSON.stringify({ metas: [], error: String(err) }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...CORS },
      })
    }
  },
}

// ═══════════════════════════════════════════════════════════════════════
// PARTE 2 — TVFREAK "como Trakt", para tu versión de Nuvio en la tele
// ═══════════════════════════════════════════════════════════════════════
// Nuvio cree que habla con Trakt, pero todo se lee y se guarda en tu D1:
//   - Lo visto (series y películas)     -> tablas de la app: watchedEpisodes, movies
//   - Por dónde vas (Seguir viendo)     -> tabla nueva tv_playback
//   - Inicio de sesión de la tele       -> tablas nuevas tv_devices y tv_tokens
// Las series o películas que veas en la tele y no estén en TVFREAK se añaden solas.
//
// Secreto extra necesario en el worker:
//   ACTIVATION_PIN -> un PIN tuyo. Se pide al vincular la tele en /activate.

const T_EXPIRES = 60 * 60 * 24 * 90 // 90 días, como Trakt
const DEVICE_TTL = 600              // 10 minutos para escribir el código
const WATCHED_AT = 80               // a partir del 80 % cuenta como visto (regla de Trakt)

function tj(data, status = 200, extra = {}) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...CORS, ...extra },
  })
}

function paginate(list, url) {
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1)
  const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '1000', 10) || 1000)
  const pageCount = Math.max(1, Math.ceil(list.length / limit))
  return tj(list.slice((page - 1) * limit, page * limit), 200, {
    'X-Pagination-Page': String(page),
    'X-Pagination-Limit': String(limit),
    'X-Pagination-Page-Count': String(pageCount),
    'X-Pagination-Item-Count': String(list.length),
  })
}

const nowIso = () => new Date().toISOString()
const randHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('')
const slugify = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const yearOf = d => (d && /^\d{4}/.test(d) ? parseInt(d.slice(0, 4), 10) : null)
const num = v => (v === null || v === undefined || v === '' ? null : Number.isFinite(+v) ? +v : null)

async function ensureTraktTables(env) {
  // Índices para que last_activities (cada minuto desde la tele) lea 1 fila y no la tabla entera.
  // Sin ellos se agota el límite gratis de lecturas de D1. Aparte, para que un fallo no bloquee la tele.
  try {
    await env.DB.batch([
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_watched_at ON watchedEpisodes(watchedAt)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_movies_status_updated ON movies(status, updatedAt)'),
    ])
  } catch {}
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_devices (
      deviceCode TEXT PRIMARY KEY, userCode TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_tokens (
      accessToken TEXT PRIMARY KEY, refreshToken TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_playback (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, tmdbId INTEGER NOT NULL,
      season INTEGER NOT NULL DEFAULT -1, episode INTEGER NOT NULL DEFAULT -1,
      progress REAL NOT NULL, pausedAt TEXT NOT NULL, UNIQUE (kind, tmdbId, season, episode))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_activity (key TEXT PRIMARY KEY, at TEXT NOT NULL)`),
    // PIN fallidos en /activate, para frenar a quien pruebe PINs a lo bruto
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_pin_fails (at INTEGER NOT NULL)`),
    // Instantánea comprimida de lo visto (ver watchedSnapshot), una sola fila
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_cache (key TEXT PRIMARY KEY, fp TEXT NOT NULL, data BLOB NOT NULL)`),
    // Listas propias de la tele (solo películas), por ejemplo "Navidad"
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_lists (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT,
      privacy TEXT NOT NULL DEFAULT 'private', rank INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tv_list_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, listId INTEGER NOT NULL, tmdbId INTEGER NOT NULL,
      imdbId TEXT, title TEXT NOT NULL, year INTEGER, posterPath TEXT, overview TEXT,
      rank INTEGER NOT NULL DEFAULT 0, listedAt TEXT NOT NULL, UNIQUE (listId, tmdbId))`),
    // Igual que la crea la app, por si aún no existe
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS movies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tmdbId INTEGER, title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'plantowatch', posterPath TEXT, overview TEXT, releaseDate TEXT,
      runtime INTEGER, notes TEXT NOT NULL DEFAULT '', imdbRating TEXT, rtRating TEXT,
      addedAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`),
  ])
}

async function touch(env, ...keys) {
  const at = nowIso()
  await env.DB.batch(keys.map(k =>
    env.DB.prepare('INSERT OR REPLACE INTO tv_activity (key, at) VALUES (?, ?)').bind(k, at)))
}

// ── Ids: en este "Trakt" el id de Trakt es el id de TMDB ─────────────────
async function imdbToTmdb(env, kind, imdb) {
  const hit = await env.DB.prepare('SELECT tmdbId FROM stremio_ids WHERE kind = ? AND imdbId = ? LIMIT 1')
    .bind(kind, imdb).first()
  if (hit) return hit.tmdbId
  const found = await tmdb(env, `/find/${imdb}?external_source=imdb_id`).catch(() => null)
  const list = found ? (kind === 'tv' ? found.tv_results : found.movie_results) : null
  const id = list && list[0] ? list[0].id : null
  if (id) {
    await env.DB.prepare('INSERT OR REPLACE INTO stremio_ids (kind, tmdbId, imdbId) VALUES (?, ?, ?)')
      .bind(kind, id, imdb).run()
  }
  return id
}

async function tmdbIdFrom(env, kind, ids) {
  if (!ids) return null
  if (num(ids.tmdb)) return num(ids.tmdb)
  if (num(ids.trakt)) return num(ids.trakt)
  if (ids.imdb && /^tt\d+$/.test(ids.imdb)) return imdbToTmdb(env, kind, ids.imdb)
  if (ids.slug) {
    const table = kind === 'tv' ? 'series' : 'movies'
    const { results } = await env.DB.prepare(`SELECT tmdbId, title FROM ${table} WHERE tmdbId IS NOT NULL`).all()
    const row = results.find(r => slugify(r.title) === ids.slug)
    if (row) return row.tmdbId
  }
  return null
}

// Id que llega en la ruta: "tt123", "12345" o un slug
async function tmdbIdFromPath(env, kind, raw) {
  const id = decodeURIComponent(raw)
  if (/^tt\d+$/.test(id)) return imdbToTmdb(env, kind, id)
  if (/^\d+$/.test(id)) return parseInt(id, 10)
  return tmdbIdFrom(env, kind, { slug: id })
}

function idsFor(tmdbId, title, imdb) {
  return { trakt: tmdbId, slug: slugify(title) || String(tmdbId), imdb: imdb || null, tmdb: tmdbId }
}

function showDto(row, imdb) {
  return {
    title: row.title,
    year: yearOf(row.firstAirDate),
    ids: idsFor(row.tmdbId, row.title, imdb),
    overview: row.overview || null,
    first_aired: row.firstAirDate || null,
    rating: num(row.imdbRating),
    images: row.posterPath ? { poster: [POSTER + row.posterPath] } : null,
  }
}

function movieDto(row, imdb) {
  return {
    title: row.title,
    year: yearOf(row.releaseDate),
    ids: idsFor(row.tmdbId, row.title, imdb),
    overview: row.overview || null,
    released: row.releaseDate || null,
    runtime: row.runtime || null,
    rating: num(row.imdbRating),
    images: row.posterPath ? { poster: [POSTER + row.posterPath] } : null,
  }
}

// ── Filas de la biblioteca (las crea si la tele ve algo nuevo) ───────────
async function seriesRow(env, tmdbId) {
  return env.DB.prepare('SELECT * FROM series WHERE tmdbId = ? ORDER BY id ASC LIMIT 1').bind(tmdbId).first()
}
async function movieRow(env, tmdbId) {
  return env.DB.prepare('SELECT * FROM movies WHERE tmdbId = ? ORDER BY id ASC LIMIT 1').bind(tmdbId).first()
}

async function ensureSeries(env, tmdbId, status = 'watching') {
  const row = await seriesRow(env, tmdbId)
  if (row) return row
  const d = await tmdb(env, `/tv/${tmdbId}`).catch(() => null)
  if (!d) return null
  const at = nowIso()
  await env.DB.prepare(
    `INSERT INTO series (tmdbId, title, status, posterPath, overview, firstAirDate, lastAirDate, numberOfSeasons, notes, addedAt, updatedAt)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ? WHERE NOT EXISTS (SELECT 1 FROM series WHERE tmdbId=?)`
  ).bind(tmdbId, d.name || d.original_name || `TMDB ${tmdbId}`, status, d.poster_path || null, d.overview || null,
    d.first_air_date || null, d.last_air_date || null, d.number_of_seasons || null, at, at, tmdbId).run()
  return seriesRow(env, tmdbId)
}

async function ensureMovie(env, tmdbId, status = 'plantowatch') {
  const row = await movieRow(env, tmdbId)
  if (row) return row
  const d = await tmdb(env, `/movie/${tmdbId}`).catch(() => null)
  if (!d) return null
  const at = nowIso()
  await env.DB.prepare(
    `INSERT INTO movies (tmdbId, title, status, posterPath, overview, releaseDate, runtime, notes, addedAt, updatedAt)
     SELECT ?, ?, ?, ?, ?, ?, ?, '', ?, ? WHERE NOT EXISTS (SELECT 1 FROM movies WHERE tmdbId=?)`
  ).bind(tmdbId, d.title || d.original_title || `TMDB ${tmdbId}`, status, d.poster_path || null, d.overview || null,
    d.release_date || null, d.runtime || null, at, at, tmdbId).run()
  return movieRow(env, tmdbId)
}

async function markEpisodes(env, series, eps, watchedAt) {
  if (!eps.length) return 0
  const at = watchedAt || nowIso()
  const stmts = [env.DB.prepare(
    `INSERT OR IGNORE INTO watchedEpisodes (seriesId, seasonNumber, episodeNumber, watchedAt)
     SELECT s.id,json_extract(e.value,'$[0]'),json_extract(e.value,'$[1]'),?
     FROM series s,json_each(?) e WHERE s.id=?`
  ).bind(at, JSON.stringify(eps), series.id)]
  stmts.push(env.DB.prepare('UPDATE series SET updatedAt = ? WHERE id = ?').bind(nowIso(), series.id))
  // Ya no está a medias: quitamos su marca de "Seguir viendo"
  stmts.push(env.DB.prepare(`DELETE FROM tv_playback WHERE kind='episode' AND tmdbId=?
    AND (season,episode) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`)
    .bind(series.tmdbId, JSON.stringify(eps)))
  const res = await env.DB.batch(stmts)
  if (eps.some(([s]) => s > 0)) await refreshProgress(env, series)
  await touch(env, 'episodes', 'paused_episodes', 'watchlist')
  return res[0].meta.changes
}

// Recalculate immediately after playback, even when the phone is closed.
async function refreshProgress(env, series) {
  const snapshot = await seriesRow(env,series.tmdbId)
  if (!snapshot || snapshot.status === 'dropped') return
  const d = await tmdb(env, `/tv/${series.tmdbId}`).catch(() => null)
  let status = 'watching'
  let next = snapshot.nextEpisodeDate
  let name = snapshot.nextEpisodeName
  if (d?.seasons) {
    const today = madrid.format(new Date())
    const {results} = await env.DB.prepare(
      'SELECT seasonNumber,episodeNumber FROM watchedEpisodes WHERE seriesId=?'
    ).bind(snapshot.id).all()
    const seen = new Set(results.map(e => e.seasonNumber + '-' + e.episodeNumber))
    const regular = d.seasons.filter(s => s.season_number > 0)
    const future = [d.next_episode_to_air?.air_date, ...regular.map(s => s.air_date)].filter(date => date && date > today).sort()
    next = future[0] || null
    name = next && next === d.next_episode_to_air?.air_date ? d.next_episode_to_air.name : null
    let total = 0, missing = false
    for (const season of regular) {
      if (!season.air_date || season.air_date > today) continue
      const n = season.season_number
      const count = d.last_episode_to_air?.season_number === n ? d.last_episode_to_air.episode_number : season.episode_count
      total += count
      for (let ep = 1; ep <= count; ep++) if (!seen.has(n + '-' + ep)) missing = true
    }
    const ended = ['Ended','Canceled','Cancelled'].includes(d.status)
    if (total && !missing) status = ended && !next && !d.next_episode_to_air ? 'completed' : 'plantowatch'
  } else if (snapshot.status === 'completed') return
  await env.DB.prepare(`UPDATE series SET status=?, nextEpisodeDate=?, nextEpisodeName=?
    WHERE id=? AND updatedAt=? AND status<>'dropped'`)
    .bind(status,next ?? null,name ?? null,snapshot.id,snapshot.updatedAt).run()
}

async function markMovie(env, movie) {
  await env.DB.batch([
    env.DB.prepare("UPDATE movies SET status = 'completed', updatedAt = ? WHERE id = ?").bind(nowIso(), movie.id),
    env.DB.prepare("DELETE FROM tv_playback WHERE kind = 'movie' AND tmdbId = ?").bind(movie.tmdbId),
  ])
  await touch(env, 'movies', 'paused_movies', 'watchlist')
}

// ── Capítulos emitidos de una serie (TMDB, en caché 12 h) ────────────────
async function showEpisodes(env, tmdbId) {
  const key = new Request(`https://tvfreak.cache/eps/${tmdbId}`)
  const hit = await caches.default.match(key)
  if (hit) return hit.json()

  const base = await tmdb(env, `/tv/${tmdbId}`)
  const numbers = (base.seasons || []).map(s => s.season_number)
  const seasons = []
  for (let i = 0; i < numbers.length; i += 20) { // TMDB deja añadir 20 temporadas por llamada
    const chunk = numbers.slice(i, i + 20)
    const d = await tmdb(env, `/tv/${tmdbId}?append_to_response=${chunk.map(n => `season/${n}`).join(',')}`)
    for (const n of chunk) {
      const s = d[`season/${n}`]
      if (!s) continue
      seasons.push({
        number: n,
        episodes: (s.episodes || []).map(e => ({ number: e.episode_number, title: e.name || null, air_date: e.air_date || null })),
      })
    }
  }
  const data = { seasons }
  await caches.default.put(key, new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=43200' },
  }))
  return data
}

const madrid = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' })
const isAired = d => !!d && d <= madrid.format(new Date())

// ── Inicio de sesión de la tele ──────────────────────────────────────────
async function authOk(request, env) {
  const h = request.headers.get('Authorization') || ''
  const token = h.replace(/^Bearer\s+/i, '').trim()
  if (!token) return false
  const row = await env.DB.prepare('SELECT createdAt FROM tv_tokens WHERE accessToken = ?').bind(token).first()
  return !!row && Date.now() / 1000 - row.createdAt < T_EXPIRES
}

async function issueToken(env) {
  const access = randHex(32), refresh = randHex(32), created = Math.floor(Date.now() / 1000)
  await env.DB.prepare('INSERT INTO tv_tokens (accessToken, refreshToken, createdAt) VALUES (?, ?, ?)')
    .bind(access, refresh, created).run()
  return { access_token: access, token_type: 'bearer', expires_in: T_EXPIRES, refresh_token: refresh, scope: 'public', created_at: created }
}

function activatePage(message = '', ok = false, code = '') {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Vincular la tele</title>
<style>*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;background:#0c0d12;color:#f6f5ff;margin:0;padding:10vh 20px}
main{max-width:430px;margin:auto}strong{color:#a6ff38;font-size:20px;letter-spacing:-.7px}h1{font-size:30px;letter-spacing:-1px;margin:20px 0 6px}
p{color:#c3c4d2}label{font-weight:600}input,button{display:block;font:inherit;width:100%;padding:14px;border-radius:12px;border:1px solid #444556;background:#1a1b25;color:#fff;margin:6px 0 20px}
input{letter-spacing:.18em;font-size:20px}input[name=code]{text-transform:uppercase}button{background:#a6ff38;color:#0c100e;border:0;font-weight:700;cursor:pointer}
:focus-visible{outline:3px solid #a6ff38;outline-offset:3px}.m{color:${ok ? '#73e6b5' : '#ff938e'}}</style></head><body>
<main><strong>TVFREAK</strong><h1>${ok ? 'Tele vinculada' : 'Vincula tu tele'}</h1>
${message ? `<p class="m" role="status">${message}</p>` : '<p>Introduce el código de la pantalla y tu PIN. El código caduca en 10 minutos.</p>'}
${ok ? '' : `<form method="post" action="/activate"><label for="c">Código de la tele</label><input id="c" name="code" value="${code}" autocomplete="off" autocapitalize="characters" maxlength="12" required>
<label for="p">Tu PIN</label><input id="p" name="pin" type="password" inputmode="numeric" required${code ? ' autofocus' : ''}><button type="submit">Vincular tele</button></form>`}
</main></body></html>`
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

// /activate/<código> (lo abre el QR de la tele) rellena el código: solo falta el PIN
const PIN_MAX_FAILS = 5        // PIN fallidos permitidos...
const PIN_WINDOW = 3600        // ...por hora, sumando todos los códigos
const cleanCode = s => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)

async function handleActivate(request, env, url) {
  if (request.method !== 'POST') {
    let fromPath = ''
    try { fromPath = decodeURIComponent(url.pathname.slice('/activate/'.length)) } catch {}
    return activatePage('', false, url.pathname.startsWith('/activate/') ? cleanCode(fromPath) : '')
  }
  if (!env.ACTIVATION_PIN) return activatePage('Falta configurar el secreto ACTIVATION_PIN en Cloudflare.')
  const form = await request.formData()
  const code = cleanCode(form.get('code'))
  const pin = String(form.get('pin') || '').trim()
  // Límite global (no por código, porque cualquiera puede pedir códigos nuevos sin parar)
  const now = Math.floor(Date.now() / 1000)
  const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM tv_pin_fails WHERE at > ?').bind(now - PIN_WINDOW).first()
  if ((fails?.n || 0) >= PIN_MAX_FAILS) return activatePage('Demasiados intentos fallidos. Espera una hora y vuelve a probar.')
  if (pin !== String(env.ACTIVATION_PIN)) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO tv_pin_fails (at) VALUES (?)').bind(now),
      env.DB.prepare('DELETE FROM tv_pin_fails WHERE at <= ?').bind(now - PIN_WINDOW),
    ])
    return activatePage('El PIN no es correcto.', false, cleanCode(code))
  }
  const row = await env.DB.prepare('SELECT deviceCode, createdAt, used FROM tv_devices WHERE userCode = ? ORDER BY createdAt DESC LIMIT 1')
    .bind(code).first()
  if (!row || row.used) return activatePage('Ese código no existe o ya se usó. Pide uno nuevo en la tele.')
  if (Date.now() / 1000 - row.createdAt > DEVICE_TTL) return activatePage('El código ha caducado. Pide uno nuevo en la tele.')
  await env.DB.prepare('UPDATE tv_devices SET approved = 1 WHERE deviceCode = ?').bind(row.deviceCode).run()
  return activatePage('Listo. La tele se conectará en unos segundos.', true)
}

// ── Router de la parte "como Trakt" ──────────────────────────────────────
async function traktRouter(request, env, ctx, url) {
  try {
    await ensureTable(env)
    await ensureTraktTables(env)

    if (url.pathname === '/activate' || url.pathname.startsWith('/activate/')) return handleActivate(request, env, url)

    const p = url.pathname.slice('/trakt/'.length).replace(/\/+$/, '')
    const method = request.method
    const body = method === 'POST' || method === 'PUT' ? await request.json().catch(() => ({})) : {}

    // ── OAuth (sin token) ──
    if (p === 'oauth/device/code' && method === 'POST') {
      const deviceCode = randHex(20)
      const userCode = randHex(4).toUpperCase().slice(0, 6)
      await env.DB.prepare('INSERT INTO tv_devices (deviceCode, userCode, createdAt) VALUES (?, ?, ?)')
        .bind(deviceCode, userCode, Math.floor(Date.now() / 1000)).run()
      return tj({ device_code: deviceCode, user_code: userCode, verification_url: `${url.origin}/activate`, expires_in: DEVICE_TTL, interval: 5 })
    }
    if (p === 'oauth/device/token' && method === 'POST') {
      const row = await env.DB.prepare('SELECT * FROM tv_devices WHERE deviceCode = ?').bind(String(body.code || '')).first()
      if (!row) return tj({ error: 'invalid_code' }, 404)
      if (row.used) return tj({ error: 'already_used' }, 409)
      if (Date.now() / 1000 - row.createdAt > DEVICE_TTL) return tj({ error: 'expired' }, 410)
      if (!row.approved) return tj({ error: 'authorization_pending' }, 400)
      await env.DB.prepare('UPDATE tv_devices SET used = 1 WHERE deviceCode = ?').bind(row.deviceCode).run()
      return tj(await issueToken(env))
    }
    if (p === 'oauth/token' && method === 'POST') {
      const old = await env.DB.prepare('SELECT accessToken FROM tv_tokens WHERE refreshToken = ?').bind(String(body.refresh_token || '')).first()
      if (!old) return tj({ error: 'invalid_grant' }, 401)
      await env.DB.prepare('DELETE FROM tv_tokens WHERE accessToken = ?').bind(old.accessToken).run()
      return tj(await issueToken(env))
    }
    if (p === 'oauth/revoke' && method === 'POST') {
      await env.DB.prepare('DELETE FROM tv_tokens WHERE accessToken = ?').bind(String(body.token || '')).run()
      return tj({})
    }

    // ── Sin token: datos públicos ──
    let m
    if ((m = p.match(/^(movies|shows)\/([^/]+)\/related$/)) && method === 'GET') {
      return cachedJson(request, ctx, 300, () => related(env, m[1] === 'shows' ? 'tv' : 'movie', m[2], url))
    }
    if (/^(movies|shows)\/[^/]+\/(seasons\/\d+\/episodes\/\d+\/)?comments(\/[^/]+)?$/.test(p)) return paginate([], url)
    if (p === 'search/list' || p === 'lists/trending' || p === 'lists/popular') return paginate([], url)
    if ((m = p.match(/^lists\/[^/]+\/items\/[^/]+$/))) return paginate([], url)
    if ((m = p.match(/^lists\/[^/]+$/))) return tj({ error: 'not_found' }, 404)
    if ((m = p.match(/^search\/(imdb|tmdb|trakt)\/([^/]+)$/)) && method === 'GET') {
      return tj(await searchById(env, m[1], decodeURIComponent(m[2]), url.searchParams.get('type')))
    }

    // ── A partir de aquí hace falta estar vinculado ──
    if (!(await authOk(request, env))) return tj({ error: 'unauthorized' }, 401)

    if (p === 'users/settings') {
      return tj({ user: { username: 'tvfreak', name: 'TVFREAK', private: true, ids: { slug: 'tvfreak' } }, account: { timezone: 'Europe/Madrid' } })
    }
    if ((m = p.match(/^users\/[^/]+\/stats$/))) return tj(await stats(env))
    if (p === 'sync/last_activities') return tj(await lastActivities(env))

    if ((m = p.match(/^sync\/playback(?:\/(movies|episodes))?$/)) && method === 'GET') {
      return tj(await playbackList(env, m[1]))
    }
    if ((m = p.match(/^sync\/playback\/(\d+)$/)) && method === 'DELETE') {
      const r = await env.DB.prepare('SELECT kind FROM tv_playback WHERE id = ?').bind(parseInt(m[1], 10)).first()
      if (!r) return tj({ error: 'not_found' }, 404)
      await env.DB.prepare('DELETE FROM tv_playback WHERE id = ?').bind(parseInt(m[1], 10)).run()
      await touch(env, r.kind === 'movie' ? 'paused_movies' : 'paused_episodes')
      return tj(null, 204)
    }

    if ((m = p.match(/^scrobble\/(start|pause|stop)$/)) && method === 'POST') return scrobble(env, m[1], body)

    if (p === 'sync/watched/shows' && method === 'GET') return paginate(await watchedShows(env), url)
    if (p === 'sync/watched/movies' && method === 'GET') return paginate(await watchedMovies(env), url)
    if ((m = p.match(/^sync\/watched\/[^/]+$/))) return paginate([], url)

    if (p === 'sync/history/episodes' && method === 'GET') return paginate(await episodeHistory(env, url), url)
    if (p === 'sync/history' && method === 'POST') return tj(await historyAdd(env, body), 201)
    if (p === 'sync/history/remove' && method === 'POST') return tj(await historyRemove(env, body))
    if ((m = p.match(/^sync\/history\/(movies|shows|episodes)\/([^/]+)$/)) && method === 'GET') {
      return paginate(await historyById(env, m[1], m[2]), url)
    }

    if ((m = p.match(/^shows\/([^/]+)\/progress\/watched$/))) return showProgress(env, m[1], url)
    if ((m = p.match(/^shows\/([^/]+)\/seasons$/))) return showSeasons(env, m[1])

    if ((m = p.match(/^users\/hidden\/[^/]+$/))) return paginate([], url)

    if ((m = p.match(/^sync\/watchlist(?:\/(movies|shows|all))?$/)) && method === 'GET') return paginate(await watchlist(env, m[1]), url)
    if ((m = p.match(/^users\/[^/]+\/watchlist\/(movies|shows|all)(?:\/[^/]+)?$/)) && method === 'GET') return paginate(await watchlist(env, m[1]), url)
    if (p === 'sync/watchlist' && method === 'POST') return tj(await watchlistChange(env, body, true), 201)
    if (p === 'sync/watchlist/remove' && method === 'POST') return tj(await watchlistChange(env, body, false))

    // Listas propias (solo películas): "Crear lista" y "Añadir a lista" de Nuvio
    if (/^users\/[^/]+\/lists$/.test(p)) {
      if (method === 'GET') return tj(await listsAll(env))
      if (method === 'POST') return tj(await listCreate(env, body), 201)
    }
    if (/^users\/[^/]+\/lists\/reorder$/.test(p) && method === 'POST') return tj(await listsReorder(env, body))
    if ((m = p.match(/^users\/[^/]+\/lists\/([^/]+)\/items\/([^/]+)(?:\/[^/]+)?$/)) && method === 'GET') {
      return paginate(await listItems(env, m[1], m[2]), url)
    }
    if ((m = p.match(/^users\/[^/]+\/lists\/([^/]+)\/items(\/remove)?$/)) && method === 'POST') {
      const res = await listItemsChange(env, m[1], body, !m[2])
      return res ? tj(res, m[2] ? 200 : 201) : tj({ error: 'not_found' }, 404)
    }
    if ((m = p.match(/^users\/[^/]+\/lists\/([^/]+)$/))) {
      const list = await listFind(env, m[1])
      if (!list) return tj({ error: 'not_found' }, 404)
      if (method === 'GET') return tj(listDto(list))
      if (method === 'PUT') return tj(await listUpdate(env, list, body))
      if (method === 'DELETE') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM tv_list_items WHERE listId = ?').bind(list.id),
          env.DB.prepare('DELETE FROM tv_lists WHERE id = ?').bind(list.id),
        ])
        return tj(null, 204)
      }
    }
    if (/^users\/[^/]+\/lists/.test(p)) return tj({ error: 'not_found', path: p }, 404)

    return tj({ error: 'not_found', path: p }, 404)
  } catch (err) {
    return tj({ error: String(err) }, 500)
  }
}

async function cachedJson(request, ctx, maxAge, build) {
  const key = new Request(new URL(request.url).toString(), { method: 'GET' })
  const hit = await caches.default.match(key)
  if (hit) return hit
  const res = tj(await build(), 200, { 'Cache-Control': `public, max-age=${maxAge}` })
  ctx.waitUntil(caches.default.put(key, res.clone()))
  return res
}

// ── Lecturas ─────────────────────────────────────────────────────────────
// ── Instantánea de lo visto (caché) ──────────────────────────────────────
// Nuvio pide sync/watched/shows (250 por página) y sync/history/episodes (1000 por
// página), y cada página volvía a leer todos los capítulos vistos (unas 13.500 filas).
// Ahora se leen una vez, se guardan comprimidos en D1 (1 fila, 1 lectura) y solo se
// rehacen cuando cambia lo visto: lo marca la huella, que lee 2 filas con índice.
let memSnap = null // dentro de la misma instancia del worker ni siquiera lee esa fila

async function watchedFingerprint(env) {
  const [a, e] = await Promise.all([
    env.DB.prepare("SELECT at FROM tv_activity WHERE key = 'episodes'").first(), // tele, y la web al desmarcar
    env.DB.prepare('SELECT MAX(watchedAt) AS at FROM watchedEpisodes').first(),   // la web al marcar
  ])
  const slot = Math.floor(Date.now() / 216e5) // cada 6 h se rehace igualmente (títulos o pósters cambiados en la web)
  return `${a?.at || ''}|${e?.at || ''}|${slot}`
}

async function gzip(text) {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}
async function gunzip(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(s).text()
}

// Devuelve { series: { tmdbId: {...} }, eps: [[id, tmdbId, temporada, capítulo, fecha], ...] }, de más nuevo a más viejo
async function watchedSnapshot(env) {
  const fp = await watchedFingerprint(env)
  if (memSnap && memSnap.fp === fp) return memSnap.data
  try {
    const row = await env.DB.prepare("SELECT data FROM tv_cache WHERE key = 'watched' AND fp = ?").bind(fp).first()
    if (row) {
      const data = JSON.parse(await gunzip(new Uint8Array(row.data)))
      memSnap = { fp, data }
      return data
    }
  } catch {} // si la caché falla, se calcula como antes

  const { results } = await env.DB.prepare(
    `SELECT w.id AS hid, w.seasonNumber AS s, w.episodeNumber AS e, w.watchedAt AS at,
            x.tmdbId, x.title, x.firstAirDate, x.overview, x.imdbRating, x.posterPath
     FROM watchedEpisodes w JOIN series x ON x.id = w.seriesId
     WHERE x.tmdbId IS NOT NULL ORDER BY w.watchedAt DESC`
  ).all()
  const series = {}, eps = []
  for (const r of results) {
    if (!series[r.tmdbId]) {
      series[r.tmdbId] = { tmdbId: r.tmdbId, title: r.title, firstAirDate: r.firstAirDate,
        overview: r.overview, imdbRating: r.imdbRating, posterPath: r.posterPath, imdb: null }
    }
    eps.push([r.hid, r.tmdbId, r.s, r.e, r.at])
  }
  const ids = await resolveImdb(env, 'tv', Object.keys(series).map(Number), 45)
  let complete = true
  for (const k of Object.keys(series)) {
    if (ids.has(+k)) series[k].imdb = ids.get(+k)
    else complete = false // faltan ids de IMDb por el límite de llamadas: no se guarda, la próxima vez completa más
  }
  const data = { series, eps }
  if (complete) {
    memSnap = { fp, data }
    try {
      const blob = await gzip(JSON.stringify(data))
      if (blob.length < 1.9e6) { // límite de D1: 2 MB por fila
        await env.DB.prepare("INSERT OR REPLACE INTO tv_cache (key, fp, data) VALUES ('watched', ?, ?)").bind(fp, blob).run()
      }
    } catch {}
  }
  return data
}

async function watchedShows(env) {
  const { series, eps } = await watchedSnapshot(env)
  const byShow = new Map()
  for (const [, tmdbId, s, e, at] of eps) {
    let g = byShow.get(tmdbId)
    if (!g) { g = { row: series[tmdbId], eps: new Map(), last: '' }; byShow.set(tmdbId, g) }
    const k = `${s}:${e}`
    const prev = g.eps.get(k)
    if (!prev || at > prev.at) g.eps.set(k, { s, e, at })
    if (at > g.last) g.last = at
  }
  const ids = new Map(Object.values(series).map(x => [x.tmdbId, x.imdb]))
  return [...byShow.values()]
    .sort((a, b) => b.last.localeCompare(a.last))
    .map(g => {
      const seasons = new Map()
      for (const ep of g.eps.values()) {
        if (!seasons.has(ep.s)) seasons.set(ep.s, [])
        seasons.get(ep.s).push({ number: ep.e, plays: 1, last_watched_at: ep.at })
      }
      return {
        plays: g.eps.size,
        last_watched_at: g.last,
        last_updated_at: g.last,
        show: showDto(g.row, ids.get(g.row.tmdbId)),
        seasons: [...seasons.entries()].sort((a, b) => a[0] - b[0])
          .map(([number, episodes]) => ({ number, episodes: episodes.sort((a, b) => a.number - b.number) })),
      }
    })
}

async function watchedMovies(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM movies WHERE status = 'completed' AND tmdbId IS NOT NULL ORDER BY updatedAt DESC"
  ).all()
  const ids = await resolveImdb(env, 'movie', results.map(r => r.tmdbId), 45)
  return results.map(r => ({ plays: 1, last_watched_at: r.updatedAt, last_updated_at: r.updatedAt, movie: movieDto(r, ids.get(r.tmdbId)) }))
}

async function playbackList(env, type) {
  const kinds = type === 'movies' ? ['movie'] : type === 'episodes' ? ['episode'] : ['movie', 'episode']
  const out = []
  for (const kind of kinds) {
    const { results } = await env.DB.prepare('SELECT * FROM tv_playback WHERE kind = ? AND progress > 0 ORDER BY pausedAt DESC').bind(kind).all()
    if (!results.length) continue
    const ids = await resolveImdb(env, kind === 'movie' ? 'movie' : 'tv', results.map(r => r.tmdbId), 45)
    for (const r of results) {
      const row = kind === 'movie' ? await movieRow(env, r.tmdbId) : await seriesRow(env, r.tmdbId)
      if (!row || row.status === 'dropped') continue
      const item = { id: r.id, type: kind, progress: r.progress, paused_at: r.pausedAt }
      if (kind === 'movie') item.movie = movieDto(row, ids.get(r.tmdbId))
      else {
        item.show = showDto(row, ids.get(r.tmdbId))
        item.episode = { season: r.season, number: r.episode, title: null, ids: {} }
      }
      out.push(item)
    }
  }
  return out.sort((a, b) => b.paused_at.localeCompare(a.paused_at))
}

async function episodeHistory(env, url) {
  const start = url.searchParams.get('start_at'), end = url.searchParams.get('end_at')
  // Sale de la instantánea (caché) y el filtro de fechas se hace aquí, sin leer D1 por página
  const { series, eps } = await watchedSnapshot(env)
  return eps
    .filter(([, , , , at]) => (!start || at >= start) && (!end || at <= end))
    .map(([hid, tmdbId, s, e, at]) => ({
      id: hid, watched_at: at, action: 'watch', type: 'episode',
      episode: { season: s, number: e, title: null, ids: {} },
      show: showDto(series[tmdbId], series[tmdbId].imdb),
    }))
}

async function historyById(env, type, rawId) {
  if (type === 'movies') {
    const tmdbId = await tmdbIdFromPath(env, 'movie', rawId)
    const row = tmdbId && await movieRow(env, tmdbId)
    if (!row || row.status !== 'completed') return []
    const ids = await resolveImdb(env, 'movie', [tmdbId], 1)
    return [{ id: 1e9 + row.id, watched_at: row.updatedAt, action: 'watch', type: 'movie', movie: movieDto(row, ids.get(tmdbId)) }]
  }
  const tmdbId = await tmdbIdFromPath(env, 'tv', rawId)
  const row = tmdbId && await seriesRow(env, tmdbId)
  if (!row) return []
  const { results } = await env.DB.prepare(
    `SELECT w.id, w.seasonNumber, w.episodeNumber, w.watchedAt FROM watchedEpisodes w
     JOIN series x ON x.id = w.seriesId WHERE x.tmdbId = ? ORDER BY w.watchedAt DESC`
  ).bind(tmdbId).all()
  const ids = await resolveImdb(env, 'tv', [tmdbId], 1)
  const show = showDto(row, ids.get(tmdbId))
  return results.map(r => ({
    id: r.id, watched_at: r.watchedAt, action: 'watch', type: 'episode', show,
    episode: { season: r.seasonNumber, number: r.episodeNumber, title: null, ids: {} },
  }))
}

async function showProgress(env, rawId, url) {
  const tmdbId = await tmdbIdFromPath(env, 'tv', rawId)
  if (!tmdbId) return tj({ error: 'not_found' }, 404)
  const specials = url.searchParams.get('specials') === 'true'
  const { seasons } = await showEpisodes(env, tmdbId)
  const { results } = await env.DB.prepare(
    `SELECT w.seasonNumber AS s, w.episodeNumber AS e, MAX(w.watchedAt) AS at FROM watchedEpisodes w
     JOIN series x ON x.id = w.seriesId WHERE x.tmdbId = ? GROUP BY w.seasonNumber, w.episodeNumber`
  ).bind(tmdbId).all()
  const watched = new Map(results.map(r => [`${r.s}:${r.e}`, r.at]))
  let aired = 0, completed = 0, lastAt = null
  const out = []
  for (const s of seasons) {
    if (s.number === 0 && !specials) continue
    const eps = s.episodes.filter(e => isAired(e.air_date)).map(e => {
      const at = watched.get(`${s.number}:${e.number}`) || null
      if (at && (!lastAt || at > lastAt)) lastAt = at
      return { number: e.number, completed: !!at, last_watched_at: at }
    })
    if (!eps.length) continue
    const done = eps.filter(e => e.completed).length
    aired += eps.length; completed += done
    out.push({ number: s.number, aired: eps.length, completed: done, episodes: eps })
  }
  return tj({ aired, completed, last_watched_at: lastAt, seasons: out })
}

async function showSeasons(env, rawId) {
  const tmdbId = await tmdbIdFromPath(env, 'tv', rawId)
  if (!tmdbId) return tj({ error: 'not_found' }, 404)
  const { seasons } = await showEpisodes(env, tmdbId)
  return tj(seasons.map(s => ({
    number: s.number,
    ids: {},
    episodes: s.episodes.map(e => ({ season: s.number, number: e.number, title: e.title, ids: {} })),
  })))
}

async function related(env, kind, rawId, url) {
  const tmdbId = await tmdbIdFromPath(env, kind, rawId)
  if (!tmdbId) return []
  const limit = Math.min(20, parseInt(url.searchParams.get('limit') || '20', 10) || 20)
  const items = (await tvSuggestions(env,kind,tmdbId)).slice(0,limit)
  const ids = await resolveImdb(env, kind, items.map(i => i.id), 20)
  return items.map(i => {
    const title = i.name || i.title
    const date = i.first_air_date || i.release_date || null
    const dto = {
      title, year: yearOf(date), ids: idsFor(i.id, title, ids.get(i.id)), overview: i.overview || null,
      rating: i.vote_average || null,
      images: { poster: [POSTER + i.poster_path], fanart: i.backdrop_path ? ['https://image.tmdb.org/t/p/w1280' + i.backdrop_path] : [] },
    }
    if (kind === 'tv') dto.first_aired = date; else dto.released = date
    return dto
  })
}

async function searchById(env, idType, id, type) {
  const kinds = type === 'movie' ? ['movie'] : type === 'show' ? ['tv'] : ['tv', 'movie']
  const out = []
  for (const kind of kinds) {
    const tmdbId = idType === 'imdb' ? await imdbToTmdb(env, kind, id) : num(id)
    if (!tmdbId) continue
    const row = kind === 'tv' ? await seriesRow(env, tmdbId) : await movieRow(env, tmdbId)
    const imdb = idType === 'imdb' ? id : (await resolveImdb(env, kind, [tmdbId], 1)).get(tmdbId)
    let title = row?.title, date = row ? (row.firstAirDate || row.releaseDate) : null
    if (!row) {
      const d = await tmdb(env, `/${kind}/${tmdbId}`).catch(() => null)
      if (!d) continue
      title = d.name || d.title; date = d.first_air_date || d.release_date
    }
    const dto = { title, year: yearOf(date), ids: idsFor(tmdbId, title, imdb) }
    out.push(kind === 'tv' ? { type: 'show', score: 1000, show: dto } : { type: 'movie', score: 1000, movie: dto })
  }
  return out
}

async function stats(env) {
  const [eps, shows, movies] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM watchedEpisodes').first(),
    env.DB.prepare('SELECT COUNT(DISTINCT seriesId) AS n FROM watchedEpisodes').first(),
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(runtime), 0) AS m FROM movies WHERE status = 'completed'").first(),
  ])
  return {
    movies: { watched: movies?.n || 0, minutes: movies?.m || 0 },
    shows: { watched: shows?.n || 0 },
    episodes: { watched: eps?.n || 0, minutes: (eps?.n || 0) * 45 },
  }
}

async function lastActivities(env) {
  const { results } = await env.DB.prepare('SELECT key, at FROM tv_activity').all()
  const act = Object.fromEntries(results.map(r => [r.key, r.at]))
  const [e, mv] = await Promise.all([
    env.DB.prepare('SELECT MAX(watchedAt) AS at FROM watchedEpisodes').first(),
    env.DB.prepare("SELECT MAX(updatedAt) AS at FROM movies WHERE status = 'completed'").first(),
  ])
  const zero = '1970-01-01T00:00:00.000Z'
  const max = (...v) => v.filter(Boolean).sort().pop() || zero
  const ew = max(act.episodes, e?.at), mw = max(act.movies, mv?.at)
  const ep = max(act.paused_episodes), mp = max(act.paused_movies), wl = max(act.watchlist)
  return {
    all: max(ew, mw, ep, mp, wl),
    movies: { watched_at: mw, paused_at: mp, watchlisted_at: wl },
    episodes: { watched_at: ew, paused_at: ep, watchlisted_at: wl },
    shows: { watchlisted_at: wl },
  }
}

async function watchlist(env, type) {
  const out = []
  if (type !== 'shows') {
    const { results } = await env.DB.prepare(
      LIBRARY.tvf_movies_pending.sql).all()
    const ids = await resolveImdb(env, 'movie', results.map(r => r.tmdbId), 40)
    results.forEach(r => out.push({ id: 1e9 + r.id, listed_at: r.addedAt, type: 'movie', movie: movieDto(r, ids.get(r.tmdbId)) }))
  }
  if (type !== 'movies') {
    // Series apuntadas que aún no has empezado
    const { results } = await env.DB.prepare(
      LIBRARY.tvf_series_pending.sql).all()
    const ids = await resolveImdb(env, 'tv', results.map(r => r.tmdbId), 40)
    results.forEach(r => out.push({ id: r.id, listed_at: r.addedAt, type: 'show', show: showDto(r, ids.get(r.tmdbId)) }))
  }
  return out.sort((a, b) => String(b.listed_at).localeCompare(String(a.listed_at))).map((x, i) => ({ rank: i + 1, ...x }))
}

// ── Escrituras ───────────────────────────────────────────────────────────
async function scrobble(env, action, body) {
  const progress = Math.max(0, Math.min(100, Number(body.progress) || 0))
  const at = nowIso()
  if (body.movie) {
    const tmdbId = await tmdbIdFrom(env, 'movie', body.movie.ids)
    const movie = tmdbId && await ensureMovie(env, tmdbId)
    if (!movie) return tj({ error: 'not_found' }, 404)
    if (action === 'stop' && progress >= WATCHED_AT) {
      await markMovie(env, movie)
      return tj({ id: 0, action: 'scrobble', progress, movie: { title: movie.title, ids: idsFor(tmdbId, movie.title) } }, 201)
    }
    // A start event often arrives at 0 before the player seeks to the saved position.
    if (!progress) return tj({ id: 0, action, progress }, 201)
    await env.DB.prepare(
      `INSERT INTO tv_playback (kind, tmdbId, season, episode, progress, pausedAt) VALUES ('movie', ?, -1, -1, ?, ?)
       ON CONFLICT (kind, tmdbId, season, episode) DO UPDATE SET progress = excluded.progress, pausedAt = excluded.pausedAt`
    ).bind(tmdbId, progress, at).run()
    await touch(env, 'paused_movies', 'watchlist')
    return tj({ id: 0, action: action === 'start' ? 'start' : 'pause', progress, movie: { title: movie.title, ids: idsFor(tmdbId, movie.title) } }, 201)
  }
  if (body.show && body.episode) {
    const tmdbId = await tmdbIdFrom(env, 'tv', body.show.ids)
    const series = tmdbId && await ensureSeries(env, tmdbId)
    const s = num(body.episode.season), e = num(body.episode.number)
    if (!series || s === null || e === null) return tj({ error: 'not_found' }, 404)
    const ep = { season: s, number: e, title: body.episode.title || null, ids: {} }
    if (action === 'stop' && progress >= WATCHED_AT) {
      await markEpisodes(env, series, [[s, e]])
      return tj({ id: 0, action: 'scrobble', progress, show: { title: series.title, ids: idsFor(tmdbId, series.title) }, episode: ep }, 201)
    }
    // A start event often arrives at 0 before the player seeks to the saved position.
    if (!progress) return tj({ id: 0, action, progress }, 201)
    await env.DB.prepare(
      `INSERT INTO tv_playback (kind, tmdbId, season, episode, progress, pausedAt) VALUES ('episode', ?, ?, ?, ?, ?)
       ON CONFLICT (kind, tmdbId, season, episode) DO UPDATE SET progress = excluded.progress, pausedAt = excluded.pausedAt`
    ).bind(tmdbId, s, e, progress, at).run()
    await touch(env, 'paused_episodes', 'watchlist')
    return tj({ id: 0, action: action === 'start' ? 'start' : 'pause', progress, show: { title: series.title, ids: idsFor(tmdbId, series.title) }, episode: ep }, 201)
  }
  return tj({ error: 'bad_request' }, 400)
}

async function historyAdd(env, body) {
  const added = { movies: 0, episodes: 0, shows: 0, seasons: 0 }
  const notFound = { movies: [], shows: [], seasons: [], episodes: [] }

  for (const m of body.movies || []) {
    const tmdbId = await tmdbIdFrom(env, 'movie', m.ids)
    const movie = tmdbId && await ensureMovie(env, tmdbId)
    if (!movie) { notFound.movies.push({ ids: m.ids }); continue }
    await markMovie(env, movie); added.movies++
  }

  for (const sh of body.shows || []) {
    const tmdbId = await tmdbIdFrom(env, 'tv', sh.ids)
    const series = tmdbId && await ensureSeries(env, tmdbId)
    if (!series) { notFound.shows.push({ ids: sh.ids }); continue }
    let eps = []
    if (sh.seasons && sh.seasons.length) {
      for (const season of sh.seasons) {
        if (season.episodes && season.episodes.length) {
          season.episodes.forEach(e => num(e.number) !== null && eps.push([num(season.number), num(e.number)]))
        } else {
          // Temporada entera: todos sus capítulos ya emitidos
          const { seasons } = await showEpisodes(env, tmdbId)
          const full = seasons.find(x => x.number === num(season.number))
          if (full) full.episodes.filter(e => isAired(e.air_date)).forEach(e => eps.push([full.number, e.number]))
          added.seasons++
        }
      }
    } else {
      // Serie entera
      const { seasons } = await showEpisodes(env, tmdbId)
      seasons.filter(s => s.number > 0).forEach(s => s.episodes.filter(e => isAired(e.air_date)).forEach(e => eps.push([s.number, e.number])))
      added.shows++
    }
    added.episodes += await markEpisodes(env, series, eps, sh.watched_at || null)
  }

  // Temporadas o capítulos sueltos sin serie: no podemos ubicarlos
  for (const s of body.seasons || []) notFound.seasons.push(s)
  for (const e of body.episodes || []) notFound.episodes.push(e)
  return { added, not_found: notFound }
}

async function historyRemove(env, body) {
  const deleted = { movies: 0, episodes: 0, shows: 0, seasons: 0 }
  const notFound = { movies: [], shows: [], seasons: [], episodes: [], ids: [] }

  for (const m of body.movies || []) {
    const tmdbId = await tmdbIdFrom(env, 'movie', m.ids)
    const movie = tmdbId && await movieRow(env, tmdbId)
    if (!movie || movie.status !== 'completed') { notFound.movies.push({ ids: m.ids }); continue }
    await env.DB.prepare("UPDATE movies SET status = 'plantowatch', updatedAt = ? WHERE id = ?").bind(nowIso(), movie.id).run()
    deleted.movies++
  }

  for (const sh of body.shows || []) {
    const tmdbId = await tmdbIdFrom(env, 'tv', sh.ids)
    const series = tmdbId && await seriesRow(env, tmdbId)
    if (!series) { notFound.shows.push({ ids: sh.ids }); continue }
    const stmts = []
    if (sh.seasons && sh.seasons.length) {
      for (const season of sh.seasons) {
        if (season.episodes && season.episodes.length) {
          for (const e of season.episodes) {
            stmts.push(env.DB.prepare('DELETE FROM watchedEpisodes WHERE seriesId IN (SELECT id FROM series WHERE tmdbId = ?) AND seasonNumber = ? AND episodeNumber = ?')
              .bind(tmdbId, num(season.number), num(e.number)))
          }
        } else {
          stmts.push(env.DB.prepare('DELETE FROM watchedEpisodes WHERE seriesId IN (SELECT id FROM series WHERE tmdbId = ?) AND seasonNumber = ?')
            .bind(tmdbId, num(season.number)))
          deleted.seasons++
        }
      }
    } else {
      stmts.push(env.DB.prepare('DELETE FROM watchedEpisodes WHERE seriesId IN (SELECT id FROM series WHERE tmdbId = ?)').bind(tmdbId))
      deleted.shows++
    }
    const res = await env.DB.batch(stmts)
    deleted.episodes += res.reduce((n, r) => n + (r.meta?.changes || 0), 0)
  }

  for (const id of body.ids || []) {
    const n = num(id)
    if (n === null) continue
    if (n >= 1e9) {
      const r = await env.DB.prepare("UPDATE movies SET status = 'plantowatch', updatedAt = ? WHERE id = ? AND status = 'completed'").bind(nowIso(), n - 1e9).run()
      if (r.meta?.changes) deleted.movies++; else notFound.ids.push(n)
    } else {
      const r = await env.DB.prepare('DELETE FROM watchedEpisodes WHERE id = ?').bind(n).run()
      if (r.meta?.changes) deleted.episodes++; else notFound.ids.push(n)
    }
  }

  await touch(env, 'episodes', 'movies', 'watchlist')
  return { deleted, not_found: notFound }
}

async function watchlistChange(env, body, add) {
  const done = { movies: 0, shows: 0, seasons: 0, episodes: 0 }
  const existing = { ...done }
  const notFound = { movies: [], shows: [], seasons: [], episodes: [] }
  for (const [type,kind,table,view,ensure] of [
    ['movies','movie','movies','tv_movie_queue',ensureMovie],
    ['shows','tv','series','tv_series_queue',ensureSeries],
  ]) {
    for (const item of body[type] || []) {
      const tmdbId = await tmdbIdFrom(env,kind,item.ids)
      if (!tmdbId) { notFound[type].push({ids:item.ids}); continue }
      const row = await env.DB.prepare(`SELECT id,queue FROM ${view} WHERE tmdbId=? ORDER BY id LIMIT 1`).bind(tmdbId).first()
      if (add && !row) {
        if (await ensure(env,tmdbId,'plantowatch')) done[type]++
        else notFound[type].push({ids:item.ids})
      } else if (add && row.queue === 'watchlist') {
        existing[type]++
      } else if (row && row.queue === (add ? 'dropped' : 'watchlist')) {
        // An old Watchlist action must never discard a newer playback or history.
        const result = await env.DB.prepare(`UPDATE ${table} SET status=?,updatedAt=? WHERE id=?
          AND EXISTS (SELECT 1 FROM ${view} WHERE id=? AND queue=?)`)
          .bind(add ? 'plantowatch':'dropped',nowIso(),row.id,row.id,row.queue).run()
        if (result.meta.changes) done[type]++
        else notFound[type].push({ids:item.ids})
      } else notFound[type].push({ids:item.ids})
    }
  }
  await touch(env, 'watchlist')
  return add ? { added: done, existing, not_found: notFound } : { deleted: done, not_found: notFound }
}

// ── Listas propias (solo películas) ──────────────────────────────────────
// Listas temporales de la tele, por ejemplo "Navidad". No tocan la biblioteca
// (tabla movies): solo guardan la película en la lista. Cada lista con algo
// dentro sale como fila del addon (tvf_list_<id>).
function listDto(l) {
  return {
    name: l.name,
    description: l.description || null,
    privacy: l.privacy || 'private',
    share_link: null,
    type: 'personal',
    display_numbers: false,
    allow_comments: false,
    sort_by: 'rank',
    sort_how: 'asc',
    item_count: l.itemCount || 0,
    comment_count: 0,
    likes: 0,
    created_at: l.createdAt,
    updated_at: l.updatedAt,
    ids: { trakt: l.id, slug: slugify(l.name) || String(l.id) },
    user: { username: 'tvfreak', name: 'TVFREAK', private: true, ids: { slug: 'tvfreak' } },
  }
}

const LIST_SQL = `SELECT l.*, (SELECT COUNT(*) FROM tv_list_items i WHERE i.listId = l.id) AS itemCount FROM tv_lists l`

async function listsAll(env) {
  const { results } = await env.DB.prepare(`${LIST_SQL} ORDER BY l.rank, l.id`).all()
  return results.map(listDto)
}

// La lista llega en la ruta por id ("3") o por slug ("navidad")
async function listFind(env, raw) {
  const id = decodeURIComponent(raw)
  if (/^\d+$/.test(id)) return env.DB.prepare(`${LIST_SQL} WHERE l.id = ?`).bind(parseInt(id, 10)).first()
  const { results } = await env.DB.prepare(LIST_SQL).all()
  return results.find(l => (slugify(l.name) || String(l.id)) === id) || null
}

async function listCreate(env, body) {
  const at = nowIso()
  const name = String(body.name || '').trim() || 'Mi lista'
  const row = await env.DB.prepare(
    `INSERT INTO tv_lists (name, description, privacy, rank, createdAt, updatedAt)
     VALUES (?, ?, ?, (SELECT COALESCE(MAX(rank), 0) + 1 FROM tv_lists), ?, ?) RETURNING *`
  ).bind(name, body.description || null, body.privacy || 'private', at, at).first()
  return listDto({ ...row, itemCount: 0 })
}

async function listUpdate(env, list, body) {
  const name = String(body.name ?? list.name).trim() || list.name
  const description = body.description !== undefined ? body.description : list.description
  const privacy = body.privacy || list.privacy
  const at = nowIso()
  await env.DB.prepare('UPDATE tv_lists SET name = ?, description = ?, privacy = ?, updatedAt = ? WHERE id = ?')
    .bind(name, description, privacy, at, list.id).run()
  return listDto({ ...list, name, description, privacy, updatedAt: at })
}

async function listsReorder(env, body) {
  const ids = (body.rank || []).map(num).filter(Boolean)
  if (!ids.length) return { updated: 0, skipped_ids: [] }
  const res = await env.DB.batch(ids.map((id, i) =>
    env.DB.prepare('UPDATE tv_lists SET rank = ? WHERE id = ?').bind(i + 1, id)))
  const skipped = ids.filter((_, i) => !res[i].meta?.changes)
  return { updated: ids.length - skipped.length, skipped_ids: skipped }
}

async function listItems(env, raw, type) {
  if (!/^(movie|movies|all)$/.test(type)) return [] // solo películas
  const list = await listFind(env, raw)
  if (!list) return []
  const { results } = await env.DB.prepare('SELECT * FROM tv_list_items WHERE listId = ? ORDER BY rank, id')
    .bind(list.id).all()
  return results.map((r, i) => ({
    rank: i + 1,
    id: r.id,
    listed_at: r.listedAt,
    notes: null,
    type: 'movie',
    movie: {
      title: r.title,
      year: r.year,
      ids: idsFor(r.tmdbId, r.title, r.imdbId),
      overview: r.overview || null,
      images: r.posterPath ? { poster: [POSTER + r.posterPath] } : null,
    },
  }))
}

async function listItemsChange(env, raw, body, add) {
  const list = await listFind(env, raw)
  if (!list) return null
  const zero = () => ({ movies: 0, shows: 0, seasons: 0, episodes: 0, people: 0 })
  const done = zero(), existing = zero()
  // Las series no se admiten: Nuvio ve 0 añadidas y enseña su aviso de error
  const notFound = { movies: [], shows: body.shows || [], seasons: body.seasons || [], episodes: body.episodes || [], people: [] }
  const at = nowIso()
  let rank = (await env.DB.prepare('SELECT COALESCE(MAX(rank), 0) AS r FROM tv_list_items WHERE listId = ?')
    .bind(list.id).first()).r

  for (const m of body.movies || []) {
    const tmdbId = await tmdbIdFrom(env, 'movie', m.ids)
    if (!tmdbId) { notFound.movies.push({ ids: m.ids }); continue }
    if (!add) {
      const r = await env.DB.prepare('DELETE FROM tv_list_items WHERE listId = ? AND tmdbId = ?').bind(list.id, tmdbId).run()
      if (r.meta?.changes) done.movies++
      continue
    }
    const had = await env.DB.prepare('SELECT 1 FROM tv_list_items WHERE listId = ? AND tmdbId = ?').bind(list.id, tmdbId).first()
    if (had) { existing.movies++; continue }
    // Una sola llamada a TMDB al añadir: así la fila del Inicio no llama a TMDB nunca
    const d = await tmdb(env, `/movie/${tmdbId}`).catch(() => null)
    if (!d) { notFound.movies.push({ ids: m.ids }); continue }
    const imdb = d.imdb_id || (m.ids && /^tt\d+$/.test(m.ids.imdb || '') ? m.ids.imdb : null)
    rank++
    await env.DB.prepare(
      `INSERT OR IGNORE INTO tv_list_items (listId, tmdbId, imdbId, title, year, posterPath, overview, rank, listedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(list.id, tmdbId, imdb, d.title || d.original_title || `TMDB ${tmdbId}`, yearOf(d.release_date),
      d.poster_path || null, d.overview || null, rank, at).run()
    done.movies++
  }

  await env.DB.prepare('UPDATE tv_lists SET updatedAt = ? WHERE id = ?').bind(at, list.id).run()
  const count = (await env.DB.prepare('SELECT COUNT(*) AS n FROM tv_list_items WHERE listId = ?').bind(list.id).first()).n
  const summary = { updated_at: at, item_count: count }
  return add ? { added: done, existing, not_found: notFound, list: summary }
             : { deleted: done, not_found: notFound, list: summary }
}

// Fila del addon de una lista: solo lee D1, sin llamadas a TMDB
async function listCatalog(env, listId, extra) {
  const skip = parseInt(extra.skip || '0', 10) || 0
  let results = []
  try {
    results = (await env.DB.prepare('SELECT * FROM tv_list_items WHERE listId = ? ORDER BY rank, id')
      .bind(listId).all()).results
  } catch {} // la tabla aún no existe si la tele nunca ha hablado con el worker
  const metas = results.slice(skip, skip + PAGE).map(r => ({
    id: r.imdbId || `tmdb:${r.tmdbId}`,
    type: 'movie',
    name: r.title,
    poster: r.posterPath ? POSTER + r.posterPath : undefined,
    posterShape: 'poster',
    releaseInfo: r.year ? String(r.year) : undefined,
    description: r.overview || undefined,
  }))
  return { metas }
}
