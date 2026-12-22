interface Env {
  DB: D1Database
  LIBRARY_TOKEN?: string
}

const ALLOWED_SERIES_FIELDS = new Set([
  'genreIds', 'tmdbId', 'title', 'status', 'posterPath', 'overview',
  'firstAirDate', 'lastAirDate', 'numberOfSeasons', 'notes',
  'addedAt', 'updatedAt', 'nextEpisodeDate', 'nextEpisodeName', 'imdbRating', 'futureDates', 'rtRating',
])

const ALLOWED_MOVIE_FIELDS = new Set([
  'genreIds', 'tmdbId', 'title', 'status', 'posterPath', 'overview',
  'releaseDate', 'runtime', 'notes', 'addedAt', 'updatedAt', 'imdbRating', 'rtRating',
])

// Legacy databases received some columns manually, before migration tracking.
const prepared = new WeakMap<D1Database, Promise<void>>()
function ensureSchema(db: D1Database) {
  let pending = prepared.get(db)
  if (!pending) {
    pending = (async () => {
      for (const [table, columns] of [
        ['series', ['nextEpisodeDate', 'nextEpisodeName', 'imdbRating', 'futureDates', 'rtRating']],
        ['movies', ['imdbRating', 'rtRating']],
      ] as const) {
        const { results } = await db.prepare(`PRAGMA table_info(${table})`).all()
        for (const column of columns) {
          if (results.some(r => r.name === column)) continue
          try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`).run() }
          catch (error) { if (!String(error).includes('duplicate column')) throw error }
        }
      }
    })().catch(error => { prepared.delete(db); throw error })
    prepared.set(db, pending)
  }
  return pending
}

function validTitle(body: Record<string, unknown>, movie: boolean) {
  return typeof body.title === 'string' && body.title.trim() &&
    (body.tmdbId == null || (Number.isSafeInteger(body.tmdbId) && Number(body.tmdbId) > 0)) &&
    (body.status == null || ['completed','plantowatch','dropped', ...(movie ? [] : ['watching'])].includes(String(body.status)))
}

function validEpisode(ep: { seasonNumber: number; episodeNumber: number }) {
  return ep && Number.isSafeInteger(ep.seasonNumber) && ep.seasonNumber > 0 &&
    Number.isSafeInteger(ep.episodeNumber) && ep.episodeNumber > 0
}

function corsHeaders(origin: string) {
  const allowed =
    origin === 'https://fernbs.github.io' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      ? origin
      : 'https://fernbs.github.io'
  return {
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  }
}

function json(data: unknown, status = 200, cors: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors },
  })
}

// Match the TV add-on's first three stamps without exposing viewing times.
async function libraryVersion(db: D1Database) {
  const state = await db.prepare(`
    SELECT (SELECT MAX(id) FROM series) AS seriesId,
           (SELECT MAX(id) FROM movies) AS movieId,
           (SELECT at FROM tv_activity WHERE key='episodes') AS episodes,
           (SELECT at FROM tv_activity WHERE key='movies') AS movies,
           (SELECT at FROM tv_activity WHERE key='paused_episodes') AS pausedSeries,
           (SELECT at FROM tv_activity WHERE key='paused_movies') AS pausedMovies,
           (SELECT group_concat(id || ':' || updatedAt) FROM
              (SELECT id, updatedAt FROM tv_lists ORDER BY id)) AS lists
  `).first()
  if (!state) throw new Error('Missing library version')
  async function stamp(...values: unknown[]) {
    const bytes = new TextEncoder().encode(JSON.stringify(values))
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return Array.from(hash.slice(0, 12), n => n.toString(16).padStart(2, '0')).join('')
  }
  const [series, movies, lists] = await Promise.all([
    stamp('series', state.seriesId, state.episodes, state.pausedSeries),
    stamp('movies', state.movieId, state.movies, state.pausedMovies),
    stamp('lists', state.lists),
  ])
  return { series, movies, lists }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method
    const origin = request.headers.get('Origin') ?? ''
    const cors = corsHeaders(origin)

    if (method === 'OPTIONS') {
      return new Response(null, { headers: cors })
    }

    try {
      if (origin && origin !== cors['Access-Control-Allow-Origin']) return json({ error: 'Origin not allowed' }, 403, cors)
      if (env.LIBRARY_TOKEN && request.headers.get('Authorization') !== 'Bearer ' + env.LIBRARY_TOKEN) {
        return json({ error: 'Library access required' }, 401, cors)
      }
      if (path === '/api/library-version' && method === 'GET') {
        return json(await libraryVersion(env.DB), 200, cors)
      }
      await ensureSchema(env.DB)
      if (path === '/api/taste' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT * FROM tv_taste ORDER BY updatedAt DESC').all()
        return json(results.map(row => ({...row, genreIds: JSON.parse(String(row.genreIds))})),200,cors)
      }
      if (path === '/api/taste' && method === 'POST') {
        const body = await request.json() as Record<string, unknown>
        const {kind, tmdbId, signal, title, genreIds} = body
        if ((kind !== 'tv' && kind !== 'movie') || !Number.isSafeInteger(tmdbId) || Number(tmdbId) < 1)
          return json({error:'Invalid title'},400,cors)
        if (signal === 'clear') {
          await env.DB.prepare('DELETE FROM tv_taste WHERE kind=? AND tmdbId=?').bind(kind,tmdbId).run()
        } else {
          if ((signal !== 'more' && signal !== 'less' && signal !== 'seen') ||
            typeof title !== 'string' || !title.trim() || title.length > 500 ||
            !Array.isArray(genreIds) || genreIds.length > 50 || !genreIds.every(Number.isSafeInteger))
            return json({error:'Invalid preference'},400,cors)
          await env.DB.prepare(`INSERT INTO tv_taste(kind,tmdbId,signal,title,genreIds,updatedAt) VALUES (?,?,?,?,?,?)
            ON CONFLICT(kind,tmdbId) DO UPDATE SET signal=excluded.signal, title=excluded.title,
            genreIds=excluded.genreIds, updatedAt=excluded.updatedAt`)
            .bind(kind,tmdbId,signal,title,JSON.stringify(genreIds),new Date().toISOString()).run()
        }
        return json({ok:true},200,cors)
      }
      // GET /api/series
      if (path === '/api/series' && method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT * FROM tv_series_queue ORDER BY title ASC'
        ).all()
        return json(results, 200, cors)
      }

      // GET /api/series/titles
      if (path === '/api/series/titles' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT title FROM series').all()
        const titles = results.map(r => (r.title as string).toLowerCase().trim())
        return json(titles, 200, cors)
      }

      // GET /api/series/duplicates
      if (path === '/api/series/duplicates' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT * FROM series ORDER BY id ASC').all()

        const byTmdbId = new Map<number, typeof results>()
        for (const s of results) {
          if (s.tmdbId) {
            const id = s.tmdbId as number
            if (!byTmdbId.has(id)) byTmdbId.set(id, [])
            byTmdbId.get(id)!.push(s)
          }
        }

        const byTitle = new Map<string, typeof results>()
        for (const s of results) {
          const key = (s.title as string).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
          if (!key) continue
          if (!byTitle.has(key)) byTitle.set(key, [])
          byTitle.get(key)!.push(s)
        }

        const seenKeys = new Set<string>()
        const groups: { series: unknown[]; reason: string }[] = []

        for (const [, items] of byTmdbId) {
          if (items.length < 2) continue
          const key = items.map(i => i.id).sort().join(',')
          if (!seenKeys.has(key)) { seenKeys.add(key); groups.push({ series: items, reason: 'Same TMDB ID' }) }
        }
        for (const [, items] of byTitle) {
          if (items.length < 2 || new Set(items.map(i => i.tmdbId).filter(Boolean)).size > 1) continue
          const key = items.map(i => i.id).sort().join(',')
          if (!seenKeys.has(key)) { seenKeys.add(key); groups.push({ series: items, reason: 'Similar title' }) }
        }

        return json(groups, 200, cors)
      }

      // POST /api/series/resolve-duplicate
      if (path === '/api/series/resolve-duplicate' && method === 'POST') {
        const body = await request.json() as { keepId: number; removeId: number }
        const { keepId, removeId } = body
        if (!Number.isSafeInteger(keepId) || !Number.isSafeInteger(removeId) || keepId === removeId)
          return json({ error: 'Choose two different titles' }, 400, cors)
        const exists = 'EXISTS (SELECT 1 FROM series WHERE id = ?)'
        const results = await env.DB.batch([
          env.DB.prepare(`INSERT OR IGNORE INTO watchedEpisodes (seriesId, seasonNumber, episodeNumber, watchedAt)
            SELECT ?, seasonNumber, episodeNumber, watchedAt FROM watchedEpisodes WHERE seriesId = ? AND ${exists} AND ${exists}`)
            .bind(keepId, removeId, keepId, removeId),
          env.DB.prepare(`UPDATE series SET notes = trim(notes || char(10) || (SELECT notes FROM series WHERE id = ?))
            WHERE id = ? AND (SELECT notes FROM series WHERE id = ?) NOT IN ('',notes)`).bind(removeId,keepId,removeId),
          env.DB.prepare(`DELETE FROM watchedEpisodes WHERE seriesId = ? AND ${exists} AND ${exists}`).bind(removeId, keepId, removeId),
          env.DB.prepare(`DELETE FROM series WHERE id = ? AND ${exists}`).bind(removeId,keepId),
        ])
        if (!results[3].meta.changes) return json({ error: 'Title missing' }, 404, cors)
        return json({ ok: true }, 200, cors)
      }

      // POST /api/series
      if (path === '/api/series' && method === 'POST') {
        const body = await request.json() as Record<string, unknown>
        if (!validTitle(body,false)) return json({ error: 'Invalid title or status' }, 400, cors)
        const result = await env.DB.prepare(
          `INSERT INTO series
             (tmdbId, title, status, posterPath, overview, firstAirDate, lastAirDate, numberOfSeasons, notes, addedAt, updatedAt, nextEpisodeDate, nextEpisodeName, imdbRating, futureDates, rtRating, genreIds)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM series WHERE tmdbId = ?)`
        ).bind(
          body.tmdbId ?? null,
          body.title,
          body.status ?? 'plantowatch',
          body.posterPath ?? null,
          body.overview ?? null,
          body.firstAirDate ?? null,
          body.lastAirDate ?? null,
          body.numberOfSeasons ?? null,
          body.notes ?? '',
          body.addedAt,
          body.updatedAt,
          body.nextEpisodeDate ?? null,
          body.nextEpisodeName ?? null,
          body.imdbRating ?? null,
          body.futureDates ?? null,
          body.rtRating ?? null,
          body.genreIds ?? null, body.tmdbId ?? null,
        ).run()
        if (!result.meta.changes) return json({ error: 'Already in library' }, 409, cors)
        return json({ id: result.meta.last_row_id }, 201, cors)
      }

      // /api/series/:id
      const idMatch = path.match(/^\/api\/series\/(\d+)$/)
      if (idMatch) {
        const id = parseInt(idMatch[1])

        if (method === 'GET') {
          const row = await env.DB.prepare('SELECT * FROM tv_series_queue WHERE id = ?').bind(id).first()
          if (!row) return json({ error: 'Not found' }, 404, cors)
          return json(row, 200, cors)
        }

        if (method === 'PATCH') {
          const body = await request.json() as Record<string, unknown>
          const filtered = Object.fromEntries(
            Object.entries(body).filter(([k]) => ALLOWED_SERIES_FIELDS.has(k))
          )
          if (Object.keys(filtered).length === 0) {
            return json({ error: 'No valid fields' }, 400, cors)
          }
          const fields = Object.keys(filtered).map(k => `${k} = ?`).join(', ')
          if (!validTitle({ title: 'unchanged', ...filtered }, false)) return json({ error: 'Invalid title or status' }, 400, cors)
          const guard = body.expectedUpdatedAt
          const result = await env.DB.prepare(`UPDATE series SET ${fields} WHERE id = ? AND (? IS NULL OR updatedAt = ?)`)
            .bind(...Object.values(filtered), id, guard ?? null, guard ?? null).run()
          if (!result.meta.changes) return json({ error: 'Changed or missing' }, guard ? 409 : 404, cors)
          const series = await env.DB.prepare('SELECT * FROM tv_series_queue WHERE id=?').bind(id).first()
          return json({ ok: true, series }, 200, cors)
        }

        if (method === 'DELETE') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM watchedEpisodes WHERE seriesId = ?').bind(id),
            env.DB.prepare('DELETE FROM series WHERE id = ?').bind(id),
          ])
          return json({ ok: true }, 200, cors)
        }
      }

      // /api/series/:id/watched
      const watchedMatch = path.match(/^\/api\/series\/(\d+)\/watched$/)
      if (watchedMatch && method === 'GET') {
        const id = parseInt(watchedMatch[1])
        const { results } = await env.DB.prepare(
          'SELECT * FROM watchedEpisodes WHERE seriesId = ? ORDER BY seasonNumber, episodeNumber'
        ).bind(id).all()
        return json(results, 200, cors)
      }

      // /api/series/:id/watched/bulk  (mark multiple episodes watched at once)
      const bulkMatch = path.match(/^\/api\/series\/(\d+)\/watched\/bulk$/)
      if (bulkMatch && method === 'POST') {
        const id = parseInt(bulkMatch[1])
        const body = await request.json() as { episodes: { seasonNumber: number; episodeNumber: number }[] }
        if (!Array.isArray(body.episodes) || !body.episodes.every(validEpisode))
          return json({ error: 'Invalid episode' }, 400, cors)
        const result = await env.DB.prepare(`INSERT OR IGNORE INTO watchedEpisodes (seriesId, seasonNumber, episodeNumber, watchedAt)
          SELECT s.id, json_extract(e.value,'$.seasonNumber'), json_extract(e.value,'$.episodeNumber'), ?
          FROM series s, json_each(?) e WHERE s.id = ?`)
          .bind(new Date().toISOString(), JSON.stringify(body.episodes), id).run()
        if (!result.meta.changes && !await env.DB.prepare('SELECT id FROM series WHERE id=?').bind(id).first())
          return json({ error: 'Missing series' }, 404, cors)
        return json({ ok: true, count: result.meta.changes }, 200, cors)
      }

      // /api/series/:id/watched/season/:season  (unmark all in a season)
      const seasonMatch = path.match(/^\/api\/series\/(\d+)\/watched\/season\/(\d+)$/)
      if (seasonMatch && method === 'DELETE') {
        const id = parseInt(seasonMatch[1])
        const season = parseInt(seasonMatch[2])
        await env.DB.prepare(
          'DELETE FROM watchedEpisodes WHERE seriesId = ? AND seasonNumber = ?'
        ).bind(id, season).run()
        return json({ ok: true }, 200, cors)
      }

      // /api/series/:id/watched/toggle
      const toggleMatch = path.match(/^\/api\/series\/(\d+)\/watched\/toggle$/)
      if (toggleMatch && method === 'POST') {
        const id = parseInt(toggleMatch[1])
        const body = await request.json() as { seasonNumber: number; episodeNumber: number }
        if (!validEpisode(body)) return json({ error: 'Invalid episode' }, 400, cors)
        if ('watched' in body && body.watched === false) {
          await env.DB.prepare('DELETE FROM watchedEpisodes WHERE seriesId=? AND seasonNumber=? AND episodeNumber=?')
            .bind(id,body.seasonNumber,body.episodeNumber).run()
          return json({ watched: false }, 200, cors)
        }
        const existing = await env.DB.prepare(
          'SELECT id FROM watchedEpisodes WHERE seriesId = ? AND seasonNumber = ? AND episodeNumber = ?'
        ).bind(id, body.seasonNumber, body.episodeNumber).first()

        if (existing) {
          await env.DB.prepare('DELETE FROM watchedEpisodes WHERE id = ?').bind(existing.id).run()
          return json({ watched: false }, 200, cors)
        }

        await env.DB.prepare(
          'INSERT OR IGNORE INTO watchedEpisodes (seriesId, seasonNumber, episodeNumber, watchedAt) SELECT id, ?, ?, ? FROM series WHERE id=?'
        ).bind(body.seasonNumber, body.episodeNumber, new Date().toISOString(),id).run()
        return json({ watched: true }, 200, cors)
      }

      // GET /api/migrations — returns all migration keys that have run
      if (path === '/api/migrations' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT key FROM migrations').all()
        return json(results.map(r => r.key), 200, cors)
      }

      // POST /api/migrations — marks a migration key as done
      if (path === '/api/migrations' && method === 'POST') {
        const body = await request.json() as { key: string }
        if (!body.key) return json({ error: 'Missing key' }, 400, cors)
        await env.DB.prepare(
          "INSERT OR IGNORE INTO migrations (key, ran_at) VALUES (?, datetime('now'))"
        ).bind(body.key).run()
        return json({ ok: true }, 200, cors)
      }

      // GET /api/stats
      if (path === '/api/stats' && method === 'GET') {
        const [totalResult, activityResult, topResult] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) as count FROM watchedEpisodes').first(),
          env.DB.prepare(
            `SELECT DATE(watchedAt) as date, COUNT(*) as count
             FROM watchedEpisodes
             WHERE watchedAt >= datetime('now', '-365 days')
             GROUP BY DATE(watchedAt)
             ORDER BY date`
          ).all(),
          env.DB.prepare(
            `SELECT w.seriesId, s.title, COUNT(*) as episodeCount
             FROM watchedEpisodes w
             JOIN series s ON w.seriesId = s.id
             GROUP BY w.seriesId
             ORDER BY episodeCount DESC
             LIMIT 5`
          ).all(),
        ])
        return json({
          totalEpisodes: (totalResult?.count as number) ?? 0,
          activityByDate: activityResult.results,
          topSeries: topResult.results,
        }, 200, cors)
      }

      if (path === '/api/movies' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT * FROM tv_movie_queue ORDER BY title ASC').all()
        return json(results, 200, cors)
      }

      if (path === '/api/movies' && method === 'POST') {
        const body = await request.json() as Record<string, unknown>
        if (!validTitle(body,true)) return json({ error: 'Invalid title or status' }, 400, cors)
        const result = await env.DB.prepare(
          `INSERT INTO movies (tmdbId, title, status, posterPath, overview, releaseDate, runtime, notes, imdbRating, rtRating, addedAt, updatedAt, genreIds)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM movies WHERE tmdbId = ?)`
        ).bind(
          body.tmdbId ?? null, body.title, body.status ?? 'plantowatch',
          body.posterPath ?? null, body.overview ?? null, body.releaseDate ?? null,
          body.runtime ?? null, body.notes ?? '', body.imdbRating ?? null, body.rtRating ?? null,
          body.addedAt, body.updatedAt,
          body.genreIds ?? null, body.tmdbId ?? null,
        ).run()
        if (!result.meta.changes) return json({ error: 'Already in library' }, 409, cors)
        return json({ id: result.meta.last_row_id }, 201, cors)
      }

      // POST /api/movies/batch — insert many movies in one D1 batch call, skipping duplicates
      if (path === '/api/movies/batch' && method === 'POST') {
        const body = await request.json() as { movies: Record<string, unknown>[] }
        if (!Array.isArray(body.movies) || body.movies.length === 0) {
          return json({ inserted: 0 }, 200, cors)
        }
        const toInsert = body.movies
        if (!toInsert.every(m => validTitle(m,true))) return json({ error: 'Invalid movie' }, 400, cors)
        const stmts = toInsert.map(m =>
          env.DB.prepare(
            `INSERT INTO movies (tmdbId, title, status, posterPath, overview, releaseDate, runtime, notes, imdbRating, rtRating, addedAt, updatedAt)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM movies WHERE tmdbId=?)`
          ).bind(
            m.tmdbId ?? null, m.title, m.status ?? 'completed',
            m.posterPath ?? null, m.overview ?? null, m.releaseDate ?? null,
            m.runtime ?? null, m.notes ?? '', m.imdbRating ?? null, m.rtRating ?? null,
            m.addedAt, m.updatedAt, m.tmdbId ?? null,
          )
        )
        const results = await env.DB.batch(stmts)
        return json({ inserted: results.reduce((sum,r) => sum + r.meta.changes,0) }, 201, cors)
      }

      const movieIdMatch = path.match(/^\/api\/movies\/(\d+)$/)
      if (movieIdMatch) {
        const id = parseInt(movieIdMatch[1])

        if (method === 'GET') {
          const row = await env.DB.prepare('SELECT * FROM tv_movie_queue WHERE id = ?').bind(id).first()
          if (!row) return json({ error: 'Not found' }, 404, cors)
          return json(row, 200, cors)
        }

        if (method === 'PATCH') {
          const body = await request.json() as Record<string, unknown>
          const filtered = Object.fromEntries(Object.entries(body).filter(([k]) => ALLOWED_MOVIE_FIELDS.has(k)))
          if (Object.keys(filtered).length === 0) return json({ error: 'No valid fields' }, 400, cors)
          const fields = Object.keys(filtered).map(k => `${k} = ?`).join(', ')
          if (!validTitle({ title: 'unchanged', ...filtered }, true)) return json({ error: 'Invalid title or status' }, 400, cors)
          const guard = body.expectedUpdatedAt
          const result = await env.DB.prepare(`UPDATE movies SET ${fields} WHERE id = ? AND (? IS NULL OR updatedAt = ?)`)
            .bind(...Object.values(filtered), id, guard ?? null, guard ?? null).run()
          if (!result.meta.changes) return json({ error: 'Changed or missing' }, guard ? 409 : 404, cors)
          return json({ ok: true }, 200, cors)
        }

        if (method === 'DELETE') {
          await env.DB.prepare('DELETE FROM movies WHERE id = ?').bind(id).run()
          return json({ ok: true }, 200, cors)
        }
      }

      // ── Listas de películas (las mismas que ve la tele) ──
      if (path === '/api/lists' && method === 'GET') {
        // ?tmdbId=… añade "has" (1 si esa película ya está en la lista), para la ficha
        const tmdbId = parseInt(url.searchParams.get('tmdbId') ?? '0') || 0
        const { results } = await env.DB.prepare(
          `SELECT l.id, l.name, l.updatedAt,
                  (SELECT COUNT(*) FROM tv_list_items i WHERE i.listId = l.id) AS itemCount,
                  EXISTS (SELECT 1 FROM tv_list_items i WHERE i.listId = l.id AND i.tmdbId = ?) AS has
           FROM tv_lists l ORDER BY l.rank ASC, l.id ASC`
        ).bind(tmdbId).all()
        return json(results, 200, cors)
      }

      if (path === '/api/lists' && method === 'POST') {
        const body = await request.json() as { name?: string }
        const name = String(body.name ?? '').trim()
        if (!name) return json({ error: 'Name required' }, 400, cors)
        const at = new Date().toISOString()
        const row = await env.DB.prepare(
          `INSERT INTO tv_lists (name, description, privacy, rank, createdAt, updatedAt)
           VALUES (?, NULL, 'private', (SELECT COALESCE(MAX(rank), 0) + 1 FROM tv_lists), ?, ?)
           RETURNING id, name, updatedAt`
        ).bind(name, at, at).first()
        return json({ ...row, itemCount: 0 }, 201, cors)
      }

      // Todas las películas de todas las listas, para las secciones del Inicio
      if (path === '/api/lists/items' && method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT listId, tmdbId, imdbId, title, year, posterPath, overview FROM tv_list_items ORDER BY listId, rank ASC, listedAt ASC'
        ).all()
        return json(results, 200, cors)
      }

      const listIdMatch = path.match(/^\/api\/lists\/(\d+)$/)
      if (listIdMatch) {
        const id = parseInt(listIdMatch[1])
        if (method === 'PATCH') {
          const body = await request.json() as { name?: string }
          const name = String(body.name ?? '').trim()
          if (!name) return json({ error: 'Name required' }, 400, cors)
          await env.DB.prepare('UPDATE tv_lists SET name = ?, updatedAt = ? WHERE id = ?')
            .bind(name, new Date().toISOString(), id).run()
          return json({ ok: true }, 200, cors)
        }
        if (method === 'DELETE') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM tv_list_items WHERE listId = ?').bind(id),
            env.DB.prepare('DELETE FROM tv_lists WHERE id = ?').bind(id),
          ])
          return json({ ok: true }, 200, cors)
        }
      }

      const listItemsMatch = path.match(/^\/api\/lists\/(\d+)\/items$/)
      if (listItemsMatch) {
        const id = parseInt(listItemsMatch[1])
        if (method === 'GET') {
          const { results } = await env.DB.prepare(
            'SELECT tmdbId, imdbId, title, year, posterPath, overview, listedAt FROM tv_list_items WHERE listId = ? ORDER BY rank ASC, listedAt ASC'
          ).bind(id).all()
          return json(results, 200, cors)
        }
        if (method === 'POST') {
          const b = await request.json() as Record<string, unknown>
          const tmdbId = Number(b.tmdbId)
          const title = String(b.title ?? '').trim()
          if (!tmdbId || !title) return json({ error: 'tmdbId and title required' }, 400, cors)
          const at = new Date().toISOString()
          const res = await env.DB.prepare(
            `INSERT OR IGNORE INTO tv_list_items (listId, tmdbId, imdbId, title, year, posterPath, overview, rank, listedAt)
             SELECT ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(rank), 0) + 1 FROM tv_list_items WHERE listId = ?), ?
             WHERE EXISTS (SELECT 1 FROM tv_lists WHERE id = ?)`
          ).bind(id, tmdbId, b.imdbId ?? null, title, b.year ?? null, b.posterPath ?? null, b.overview ?? null, id, at, id).run()
          if (res.meta.changes) await env.DB.prepare('UPDATE tv_lists SET updatedAt = ? WHERE id = ?').bind(at, id).run()
          return json({ added: res.meta.changes }, 200, cors)
        }
      }

      const listItemMatch = path.match(/^\/api\/lists\/(\d+)\/items\/(\d+)$/)
      if (listItemMatch && method === 'DELETE') {
        const id = parseInt(listItemMatch[1])
        const res = await env.DB.prepare('DELETE FROM tv_list_items WHERE listId = ? AND tmdbId = ?')
          .bind(id, parseInt(listItemMatch[2])).run()
        if (res.meta.changes) await env.DB.prepare('UPDATE tv_lists SET updatedAt = ? WHERE id = ?')
          .bind(new Date().toISOString(), id).run()
        return json({ removed: res.meta.changes }, 200, cors)
      }

      return json({ error: 'Not found' }, 404, cors)
    } catch (err) {
      if (err instanceof SyntaxError) return json({ error: 'Invalid JSON' }, 400, cors)
      console.error('Library operation failed', method, path, err)
      return json({ error: 'Library operation failed' }, 500, cors)
    }
  },
}
