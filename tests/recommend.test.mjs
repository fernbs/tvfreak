import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {laneFor, sources, rankPicks} from '../src/lib/recommend.ts'
import {library} from './fixture.mjs'

const tvWorker = process.env.TVFREAK_TV_WORKER || new URL('../tv-addon/worker.js', import.meta.url)

const card=(id,genres=[35],overview='')=>({
  id, genre_ids:genres, name:'Title '+id,overview, vote_average:7.6,vote_count:172,
  poster_path:'/art.jpg', first_air_date:'2021-01-01',
})
const taste={kind:'tv',tmdbId:2,genreIds:[35],title:'Comedy',signal:'seen'}
const items=Array.from({length:60},(_,i)=>card(i+1,[[35],[10759],[10765],[9648]][i%4]))

test('Recommendations include gentle dramas and filter heavy drama and horror in English and Spanish',()=>{
  assert.equal(laneFor(card(1,[18],'An uplifting story of an unlikely friendship')),'Feel-good drama')
  assert.equal(laneFor(card(1,[18],'Una amistad inesperada les da una segunda oportunidad.')),'Feel-good drama')
  assert.equal(laneFor(card(1,[27,35])), '')
  assert.equal(laneFor(card(1,[10765],'They enter a haunted house')), '')
  assert.equal(laneFor(card(1,[18,35],'Un drama sobre la muerte de su hijo')), '')
  assert.equal(laneFor(card(1,[18],'Two strangers meet')), '')
  assert.equal(laneFor(card(1,[53],'A spy discovers a secret')),'Suspense')
})

test('Known, dismissed, duplicate, future and thinly rated candidates are excluded by media type',()=>{
  const results=rankPicks('tv',[{items:[...items.slice(0,4),card(4),{...card(5),vote_count:3},
    {...card(6),first_air_date:'2099-12-01'}]}],[{tmdbId:1}], [taste,{...taste,signal:'less',tmdbId:3}],12)
  assert.deepEqual(results.map(r=>r.id),[4])
  assert.equal(rankPicks('movie',[{items:[card(2)]}],[],[taste],12).length,1)
})

test('New mixes draw from deeper pages and diversify the first row before recycling prior impressions',()=>{
  const a=rankPicks('tv',[{items}],[],[],1)
  const shown=new Set(a.slice(0,12).map(i=>i.id))
  const b=rankPicks('tv',[{items}],[],[],2,shown)
  assert.ok(b.slice(0,12).every(p=>!shown.has(p.id)))
  assert.ok(new Set(b.slice(0,8).map(i=>i.lane)).size>=3)
  assert.notDeepEqual(sources('movie',[],[],1),sources('movie',[],[],2))
  assert.ok(sources('movie',[],[],1).some(q=>Number(new URLSearchParams(q.path.split('?')[1]).get('page'))>2))
})

test('Explicit feedback still affects a large library and drives a related-title query',()=>{
  const history=items.map((_,i)=>({tmdbId:i+20,queue:'completed',genreIds:[35]}))
  const score=signal=>rankPicks('tv',[{items:[card(3)]}],history,[{...taste,signal}],14)[0].score
  assert.ok(score('more')>score('less'))
  assert.ok(sources('tv',history,[{...taste,signal:'more'}],14).some(s=>s.path==='/tv/2/recommendations'))
  const sameScore=rankPicks('tv',[{items:[card(3),{...card(4),vote_count:99999}]}],[],[],3)
  assert.equal(sameScore[0].id,3)
})

test('Saving, replacing and undoing a preference never fabricates watched episodes',async()=>{
  const {api}=library()
  await api('taste',taste)
  await api('taste',{...taste,signal:'less'})
  await api('taste',{...taste,kind:'movie'})
  assert.equal((await api('taste')).length,2)
  await api('taste',{...taste,signal:'clear'})
  assert.equal((await api('taste'))[0].kind,'movie')
  assert.equal((await api('stats')).totalEpisodes,0)
  await api('taste',{...taste,signal:'wrong'},400)
  await api('taste',{...taste,genreIds:['invalid']},400)
})

test('TV catalog and web ranking agree with shared hidden titles and watched history',
  async t=>{
    const {api,DB}=library()
    const source=readFileSync(tvWorker,'utf8')+'\nexport {rankPicks, recsCatalog, ensureTable}'
    const tv=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
    const rows=[{tmdbId:1,title:'Owned'}]
    const plan=[{items:[...items,card(101,[27])]}]
    assert.deepEqual(tv.rankPicks('tv',plan,rows,[taste],10),rankPicks('tv',plan,rows,[taste],10))
    await api('taste',taste)
    await api('series',{...rows[0],status:'watching',addedAt:'2026-01-01',updatedAt:'2026-01-01'},201)
    await tv.ensureTable({DB})
    t.mock.method(globalThis,'fetch',async url=>{
      if(url.includes('external_ids'))return Response.json({imdb_id:'tt'+url.split('/').at(-2)})
      return Response.json({results:[card(1),card(2),card(3),card(4,[27]),card(5,[18],'Tragedia')]})
    })
    const list=await tv.recsCatalog({DB},'tv','series')
    assert.deepEqual(list.metas.map(m=>m.id),['tt3'])
  })

test('TV catalog rotates its first twelve when the result cache expires, without writing watch history',
  async t=>{
    const {api,DB}=library()
    const source=readFileSync(tvWorker,'utf8')
    const tv=(await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).default
    const cache=new Map()
    const previous=globalThis.caches
    globalThis.caches={default:{
      async match(req){return cache.get(req.url)?.clone()},
      async put(req,res){cache.set(req.url,res)},
    }}
    t.after(()=>{if(previous===undefined)delete globalThis.caches;else globalThis.caches=previous})
    t.mock.method(globalThis,'fetch',async url=>{
      if(url.includes('external_ids'))return Response.json({imdb_id:'tt'+url.split('/').at(-2)})
      return Response.json({results:items})
    })
    const url='https://tv.test/catalog/series/tvf_recs_series.json'
    cache.set(url, Response.json({metas:[{id:'old'}]}, {headers:{'Cache-Control':'public, max-age=43200'}}))
    const fetchRow=async()=>{
      const res=await tv.fetch(new Request(url),{DB},{waitUntil(){}})
      assert.equal(res.status,200)
      assert.equal(res.headers.get('cache-control'),'public, max-age=300')
      return (await res.json()).metas.slice(0,12).map(m=>m.id)
    }
    const a=await fetchRow()
    assert.equal(a.length,12)
    assert.deepEqual(await fetchRow(),a)
    cache.delete(url)
    const b=await fetchRow()
    assert.equal(b.length,12)
    assert.ok(b.every(id=>!a.includes(id)))
    assert.equal((await api('stats')).totalEpisodes,0)
  })
