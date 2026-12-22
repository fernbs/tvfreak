import { test } from 'node:test'
import assert from 'node:assert/strict'
import { library } from './fixture.mjs'

const tvWorker = process.env.TVFREAK_TV_WORKER || new URL('../tv-addon/worker.js', import.meta.url)

import { readFileSync } from 'node:fs'
import worker from '../worker/src/index.ts'
import { progressUpdate } from '../src/lib/progress.ts'
import { localDate, isReleased } from '../src/lib/utils.ts'

const title = { title:'Dark',tmdbId:20,notes:'First',status:'plantowatch',addedAt:'2026-01-01T12:00:00.000Z',updatedAt:'2026-01-01T12:00:00.000Z' }
const first = { seasonNumber:1, episodeNumber:1 }
const second = { seasonNumber:1, episodeNumber:2 }

test('Only aired regular episodes determine status, an upcoming date never hides a backlog',()=>{
  const today = '2026-12-20'
  const detail = {status:'Returning Series',seasons:[0,1,2].map(n=>({season_number:n,episode_count:3,air_date:'2026-12-01'})),
    last_episode_to_air:{season_number:2,episode_number:1},next_episode_to_air:{air_date:'2026-12-27',name:'Finale'}}
  const watched = new Set(['1-1','1-2','1-3','0-1','2-2'])
  assert.equal(progressUpdate(detail,watched,today).status,'watching')
  watched.add('2-1')
  assert.equal(progressUpdate(detail,watched,today).status,'plantowatch')
  const ended = {...detail,next_episode_to_air:null,status:'Ended'}
  assert.equal(progressUpdate(ended,watched,today).status,'completed')
  assert.equal(progressUpdate(ended,watched,today,[today]).nextEpisodeDate,null)
  assert.equal(progressUpdate({...ended,seasons:[]},watched,today).status,'plantowatch')
})

test('Local midnight, unknown dates and invalid dates',()=>{
  assert.equal(localDate(new Date(2026,0,1,0,5)), '2026-01-01')
  assert.equal(isReleased(localDate()),true)
  for (const invalid of [null,undefined,'bad','2024-02-31','2999-12-31']) assert.equal(isReleased(invalid),false)
})

test('Remakes survive, repeated inserts and stale background updates cannot replace a manual edit',async()=>{
  const {api} = library()
  await api('series',title,201)
  await api('series',title,409)
  await api('series',{...title,tmdbId:21},201)
  assert.equal((await api('series')).length,2)
  assert.deepEqual(await api('series/duplicates'),[])
  await api('series/1',{status:'dropped',updatedAt:'2026-12-01'},200,'PATCH')
  await api('series/1',{status:'watching',expectedUpdatedAt:title.updatedAt},409,'PATCH')
  assert.equal((await api('series/1')).status,'dropped')
})

test('Web history removes the matching pause, updates TV activity and survives retries',async()=>{
  const {api,db} = library()
  await api('series',title,201)
  db.exec("INSERT INTO tv_playback(kind,tmdbId,season,episode,progress,pausedAt) VALUES ('episode',20,1,1,32,'2026-01-01'),('episode',20,1,3,44,'2026-01-01')")
  const episodes = [first,first,second]
  assert.equal((await api('series/1/watched/bulk',{episodes})).count,2)
  assert.equal((await api('series/1/watched/bulk',{episodes})).count,0)
  assert.equal(db.prepare('SELECT episode FROM tv_playback').get().episode,3)
  assert.ok(db.prepare("SELECT at FROM tv_activity WHERE key='paused_episodes'").get())
  await api('series/999/watched/bulk',{episodes},404)
  await api('series/1/watched/bulk',{episodes:[{...first,episodeNumber:0}]},400)
  for (let i=0;i<2;i++) await api('series/1/watched/toggle',{...first,watched:false})
  assert.equal((await api('series/1/watched')).length,1)
  await api('series/1/watched/season/1',undefined,200,'DELETE')
  assert.equal((await api('stats')).totalEpisodes,0)
  assert.equal((await api('series/1')).status,'watching')
})

test('Merging keeps both histories and notes. Missing targets cannot destroy data',async()=>{
  const {api} = library()
  await api('series',title,201)
  await api('series',{...title,tmdbId:null,notes:'Second'},201)
  await api('series/1/watched/bulk',{episodes:[first]})
  await api('series/2/watched/bulk',{episodes:[first,second]})
  await api('series/resolve-duplicate',{keepId:999,removeId:2},404)
  await api('series/resolve-duplicate',{keepId:2,removeId:2},400)
  assert.equal((await api('stats')).totalEpisodes,3)
  await api('series/resolve-duplicate',{keepId:1,removeId:2})
  assert.equal((await api('series/1')).notes,'First\nSecond')
  assert.equal((await api('series/1/watched')).length,2)
  assert.equal((await api('stats')).totalEpisodes,2)
})

test('Film import deduplicates within a batch. Deleting a list preserves films and ratings',async()=>{
  const {api,db} = library()
  const film = {...title,imdbRating:'7.3',rtRating:'92%'}
  assert.equal((await api('movies/batch',{movies:[film,film]},201)).inserted,1)
  await api('movies',film,409)
  await api('movies',{...film,tmdbId:21,genreIds:'[18]'},201)
  await api('lists',{name:'Winter'},201)
  await api('lists/1/items',film)
  assert.equal((await api('lists?tmdbId=20'))[0].has,1)
  await api('lists/1',undefined,200,'DELETE')
  assert.equal((await api('lists/items')).length,0)
  assert.equal((await api('movies')).length,2)
  db.exec("INSERT INTO tv_playback(kind,tmdbId,progress,pausedAt) VALUES ('movie',20,43,'2026-01-01')")
  await api('movies/1',{status:'completed'},200,'PATCH')
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tv_playback').get().n,0)
  assert.equal((await api('movies/1')).rtRating,'92%')
  assert.equal((await api('movies/2')).genreIds,'[18]')
})

// Optional local integration with the companion repository. No network or device.
test('TV pause, resume, watchlist restoration and web synchronization',
  async()=>{
    const source = readFileSync(tvWorker,'utf8') +
      '\nexport {scrobble, watchlistChange, lastActivities, LIBRARY}'
    const tv = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
    const {api,DB,db} = library()
    await api('movies',{...title,status:'dropped'},201)
    const movie={ids:{tmdb:20}}
    assert.equal((await tv.watchlistChange({DB},{movies:[movie]},true)).added.movies,1)
    assert.equal((await api('movies/1')).status,'plantowatch')
    const saved = await api('library-version')
    await tv.scrobble({DB},'pause',{movie,progress:44})
    const pausedMovie = await api('library-version')
    assert.notEqual(pausedMovie.movies, saved.movies)
    assert.equal(pausedMovie.series, saved.series)
    assert.equal((await api('movies/1')).queue,'watching')
    assert.equal(db.prepare(tv.LIBRARY.tvf_movies_watching.sql).all().length,1)
    await tv.scrobble({DB},'start',{movie,progress:0})
    assert.equal(db.prepare('SELECT progress FROM tv_playback').get().progress,44)
    assert.equal(db.prepare(tv.LIBRARY.tvf_movies_pending.sql).all().length,0)
    await tv.scrobble({DB},'stop',{movie,progress:80})
    assert.equal((await api('movies/1')).status,'completed')
    assert.equal((await api('movies/1')).queue,'completed')
    assert.equal(db.prepare(tv.LIBRARY.tvf_movies_watching.sql).all().length,0)
    assert.ok((await tv.lastActivities({DB})).movies.paused_at.startsWith('20'))
    await api('series',title,201)
    assert.equal(db.prepare(tv.LIBRARY.tvf_uptodate.sql).all().length,0)
    await api('series/1/watched/bulk',{episodes:[first]})
    assert.equal(db.prepare(tv.LIBRARY.tvf_uptodate.sql).all().length,1)
    assert.equal(db.prepare(tv.LIBRARY.tvf_series_pending.sql).all().length,0)
  })

test('Web no-progress titles stay in Watchlist even when the daily job sets watching',async()=>{
  const {api} = library()
  await api('series',{...title,status:'watching'},201)
  assert.equal((await api('series'))[0].queue,'watchlist')
  await api('series/1/watched/bulk',{episodes:[first]})
  assert.equal((await api('series/1')).queue,'watching')
  await api('series/1/watched/toggle',{...first,watched:false})
  assert.equal((await api('series/1')).queue,'watchlist')
})

test('TV routes and web agree through save → pause → resume → catch up → release → finish → unmark',
  async t=>{
    const {api,DB,db} = library()
    const source = readFileSync(tvWorker,'utf8')
    const tv = (await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).default
    const env = { DB, ACTIVATION_PIN: '1234' }
    let aired = 2, ended = false
    t.mock.method(globalThis,'fetch',async url=>{
      if (url.includes('/external_ids')) return Response.json({imdb_id:'tt1234567'})
      assert.ok(url.includes('/tv/20'))
      return Response.json({name:'Test show',status:ended?'Ended':'Returning Series',
        seasons:[{season_number:1,episode_count:3,air_date:'2021-01-01'}],
        last_episode_to_air:{season_number:1,episode_number:aired},
        next_episode_to_air:ended?null:{air_date:'2099-12-01',name:'Next'}})
    })
    let token=''
    async function route(path,body,method=body?'POST':'GET'){
      const res = await tv.fetch(new Request('https://tv.test/'+path,{
        method,headers:{Authorization:'Bearer '+token},
        body:body instanceof URLSearchParams ? body : JSON.stringify(body)
      }),env,{})
      const content = await res.text()
      assert.ok(res.ok, path+' '+content)
      return content.startsWith('<') || !content ? content : JSON.parse(content)
    }
    const pair = await route('trakt/oauth/device/code',{})
    const page = await route('activate',new URLSearchParams({code:pair.user_code,pin:env.ACTIVATION_PIN}))
    assert.ok(page.includes('Tele vinculada') && !page.includes('<form'))
    token = (await route('trakt/oauth/device/token',{code:pair.device_code})).access_token
    const show = {ids:{tmdb:20}}
    const post = (action,number,progress)=>route('trakt/scrobble/'+action,{show,episode:{number,season:1},progress})
    const catalogs = {watchlist:'tvf_series_pending',watching:'tvf_watching',caughtup:'tvf_uptodate',completed:'tvf_completed',dropped:'tvf_dropped'}
    async function verify(queue){
      const matches=[]
      for(const [name,id] of Object.entries(catalogs)){
        const list = await route('catalog/series/'+id+'.json')
        if(list.metas.length) matches.push(name)
      }
      assert.deepEqual(matches,[queue])
      assert.equal((await route('trakt/users/me/watchlist/shows')).length,queue==='watchlist'?1:0)
      assert.equal((await api('series'))[0].queue,queue)
    }
    await route('trakt/sync/watchlist',{shows:[show]})
    await verify('watchlist')
    await route('trakt/sync/watchlist/remove',{shows:[show]})
    await verify('dropped')
    await route('trakt/sync/watchlist',{shows:[show]})
    await verify('watchlist')
    await post('start',1,0)
    await verify('watchlist')
    const beforePause = await api('library-version')
    await post('pause',1,31)
    const afterPause = await api('library-version')
    assert.notEqual(afterPause.series, beforePause.series)
    assert.equal(afterPause.movies, beforePause.movies)
    await verify('watching')
    const paused = await route('trakt/sync/playback/episodes')
    assert.equal(paused[0].progress,31)
    await route('trakt/sync/playback/'+paused[0].id,undefined,'DELETE')
    await verify('watchlist')
    await post('pause',1,53)
    await route('trakt/sync/watchlist/remove',{shows:[show]})
    await verify('watching')
    await post('stop',1,81)
    assert.notEqual((await api('library-version')).series, afterPause.series)
    await verify('watching')
    await post('stop',2,80)
    await verify('caughtup')
    assert.equal((await route('trakt/sync/playback/episodes')).length,0)
    db.exec("UPDATE series SET nextEpisodeDate='2022-01-01'")
    await verify('watching')
    aired=3;ended=true
    await post('stop',3,90)
    await verify('completed')
    await route('trakt/sync/history/remove',{shows:[{...show,seasons:[{number:1,episodes:[{number:3}]}]}]})
    await verify('watching')
    assert.equal((await api('stats')).totalEpisodes,2)
  })

test('Mobile version checks respect library access and bypass caches', async () => {
  const {DB} = library()
  const env = {DB, LIBRARY_TOKEN:'test-only'}
  const read = headers => worker.fetch(new Request('https://library.test/api/library-version',{headers}),env)
  assert.equal((await read()).status,401)
  const result = await read({Authorization:'Bearer test-only', Origin:'https://fernbs.github.io'})
  assert.equal(result.status,200)
  assert.match(result.headers.get('Cache-Control'),/no-store/)
  assert.equal(result.headers.get('Access-Control-Allow-Origin'),'https://fernbs.github.io')
})

test('A protected library requires a key for reads and writes and allows preflight',async()=>{
  const {DB,api} = library()
  const env = {DB,LIBRARY_TOKEN:'test-only'}
  const send = (method, headers) => worker.fetch(new Request('https://library.test/api/series/1',{method,headers}),env)
  await api('series',title,201)
  assert.equal((await send('GET')).status,401)
  assert.equal((await send('DELETE',{Authorization:'Bearer wrong'})).status,401)
  assert.equal((await send('OPTIONS')).status,200)
  assert.equal((await send('GET',{Authorization:'Bearer test-only'})).status,200)
})

test('Background release updates return the new queue without an extra refresh',async()=>{
  const {api} = library()
  await api('series',title,201)
  await api('series/1/watched/bulk',{episodes:[first]})
  const row = await api('series/1')
  assert.equal(row.queue,'caughtup')
  const result = await api('series/1',{status:'watching',expectedUpdatedAt:row.updatedAt},200,'PATCH')
  assert.equal(result.series.queue,'watching')
})

test('A foreground TV detects mobile saves, removal and list edits without waiting for cache expiry', async t => {
  const { api, DB } = library()
  const tv = (await import(tvWorker)).default
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /external_ids/)
    if (String(url).includes('/movie/')) return new Response('', { status: 503 })
    return Response.json({imdb_id:'tt7654321'})
  })
  async function read(path) {
    const response = await tv.fetch(new Request('https://tv.test/' + path), {DB}, {})
    assert.equal(response.status, 200)
    assert.match(response.headers.get('Cache-Control'), /no-store/)
    return response
  }
  async function version() {
    const stamp = await (await read('library-version')).text()
    const [series, movies, lists] = stamp.split('.')
    assert.deepEqual(await api('library-version'), {series, movies, lists})
    assert.match(stamp, /^[0-9a-f]{24}(\.[0-9a-f]{24}){3}$/)
    return stamp.split('.')
  }
  const ids = async (type, name) =>
    (await (await read('catalog/' + type + '/' + name + '.json')).json()).metas.map(m => m.id)
  const before = await version()
  assert.deepEqual(await ids('series', 'tvf_series_pending'), [])
  await api('series', {...title, status:'watching'}, 201)
  const series = await version()
  assert.notEqual(series[0], before[0])
  assert.equal(series[1], before[1])
  assert.deepEqual(await ids('series', 'tvf_series_pending'), ['tt7654321'])
  await api('movies', {...title, title:'Movie'}, 201)
  const movies = await version()
  assert.equal(movies[0],series[0])
  assert.notEqual(movies[1],series[1])
  assert.deepEqual(await ids('movie', 'tvf_movies_pending'), ['tmdb:20'])
  assert.deepEqual(await version(),movies)
  await api('movies/1',undefined,200,'DELETE')
  assert.notEqual((await version())[1], movies[1])
  assert.deepEqual(await ids('movie', 'tvf_movies_pending'), [])
  const list = await api('lists',{name:'Weekend'},201)
  await api('lists/'+list.id+'/items',{tmdbId:20,title:'Movie'})
  const saved = await version()
  assert.notEqual(saved[2],movies[2])
  assert.deepEqual(await ids('movie', 'tvf_list_'+list.id),['tmdb:20'])
  assert.deepEqual(await version(),saved)
})
