// Run from app with Playwright and local Chrome. All Worker requests are
// handled in memory. All catalog artwork and third-party APIs are intercepted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { library } from './fixture.mjs'
import worker from '../worker/src/index.ts'

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { api, DB, db } = library()
const show = {
  id:999123,genres:[],status:'Returning Series',
  seasons:[{name:'Season 1',season_number:1,episode_count:1,air_date:'2022-01-01'}],
  last_episode_to_air:{season_number:1,episode_number:1},next_episode_to_air:null,
}
// Exercise the TV writer against the same SQLite fixture. Stub TMDB inside its module.
const tvSource = readFileSync(new URL('../tv-addon/worker.js',import.meta.url),'utf8') +
  `\nconst fetch = async () => Response.json(${JSON.stringify(show)})\nexport { scrobble }`
const { scrobble } = await import('data:text/javascript;base64,'+Buffer.from(tvSource).toString('base64'))
const stamp = new Date().toISOString()
await api('series', { title:'Test series', tmdbId:999123, status:'watching',
  firstAirDate:'2020-01-01', updatedAt:stamp, addedAt:stamp, notes:'' }, 201)
const server = await createServer({
  base:'/', envDir:false,
  define:{ 'import.meta.env.VITE_OMDB_API_KEY': JSON.stringify('demo'), 'import.meta.env.VITE_WORKER_URL': JSON.stringify('https://library.test') },
  server:{ host:'127.0.0.1', port:0 },
})
let browser, safari
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'chrome',headless:true})
  const page = await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  let fail = true
  const intercept = async route => {
    const req = route.request()
    const {hostname,pathname} = new URL(req.url())
    if (req.url().startsWith(origin)) return route.continue()
    if (hostname === 'library.test') {
      if (fail && pathname.endsWith('/bulk')) return route.fulfill({status:500,json:{error:'test'}})
      const request = new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData() ?? undefined})
      const res = await worker.fetch(request,{ DB, LIBRARY_TOKEN:'test-only' })
      return route.fulfill({status:res.status,body:await res.text(),headers:Object.fromEntries(res.headers)})
    }
    if (pathname.endsWith('/movie/999123/external_ids')) return route.fulfill({json:{imdb_id:'tt999124'}})
    if (hostname==='www.omdbapi.com' && req.url().includes('tt999124')) {
      return route.fulfill({json:{Response:'True',imdbRating:'7.6',Ratings:[{Source:'Rotten Tomatoes',Value:'91%'}]}})
    }
    if (pathname.endsWith('/external_ids')) return route.fulfill({json:{imdb_id:'tt'+pathname.split('/').at(-2)}})
    if (hostname==='www.omdbapi.com' && req.url().includes('tt999123')) {
      return route.fulfill({json:{Response:'True',imdbRating:'7.9',Ratings:[]}})
    }
    if (hostname==='www.omdbapi.com') return route.fulfill({json:{
      Response:'True',imdbRating:'8.2',Ratings:[{Source:'Rotten Tomatoes',Value:'94%'}]
    }})
    if (pathname.includes('/discover/')) return route.fulfill({json:{
      results:Array.from({length:44},(_,i)=>({id:i+1,name:'Pick '+i,poster_path:'/sample',
        first_air_date:'2021-01-01',vote_count:325,vote_average:7.8,genre_ids:[i%2?10765:35]})),
    }})
    if (pathname.endsWith('/tv/999123')) return route.fulfill({json:show})
    if (pathname.endsWith('/season/1')) return route.fulfill({json:{
      episodes:[{episode_number:1,air_date:'2022-01-02',name:'Episode 1'}],
    }})
    return route.fulfill({json:{results:[]}})
  }
  await page.route('**/*',intercept)
  await page.clock.install()
  await page.goto(origin+'?tv=1')
  const unlock = async key => {
    await page.locator('input[type=password]').fill(key)
    await page.getByText('Unlock library').click()
  }
  await unlock('wrong')
  await page.getByText(/key was rejected/).waitFor()
  await unlock('test-only')
  await page.getByText('Open watchlist').click()
  const poster = page.locator('main').getByRole('button',{name:/Test series/}).first()
  await poster.getByLabel('IMDb 7.9').waitFor()
  assert.equal(await poster.locator('.tomato').count(),0)
  await poster.focus()
  await page.keyboard.press('Enter')
  const check = page.getByRole('checkbox',{name:/Season 1/i})
  const meter=page.locator('.season-meter [role=progressbar]').first()
  assert.equal(await meter.getAttribute('aria-valuenow'),'0')
  await check.click()
  await page.getByText(/Could not confirm your progress/).waitFor()
  assert.equal((await api('series/1')).queue,'watchlist')
  fail = false
  await check.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Caught up',{exact:true}).waitFor()
  assert.equal((await api('series/1')).queue,'caughtup')
  assert.equal(await poster.count(),0)
  await check.click()
  await dialog.getByText('Watchlist',{exact:true}).waitFor()
  assert.equal((await api('series/1')).queue,'watchlist')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await poster.focus()
  await page.keyboard.press('Enter')
  await dialog.getByLabel('Close',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>document.activeElement?.classList.contains('poster-card'))
  await page.keyboard.press('ArrowUp')
  assert.ok(await page.locator('.home-switch :focus').count())
  assert.equal(await page.getByText('Could not refresh film lists').count(),0)
  await page.locator('nav').getByText('Discover').click()
  const hero=page.locator('.pick-hero h3')
  await hero.waitFor()
  const ratings=page.locator('.pick-rail .rating-pair').first()
  await ratings.scrollIntoViewIfNeeded()
  await ratings.getByLabel('IMDb 8.2').waitFor()
  await ratings.getByLabel('Rotten Tomatoes 94%').waitFor()
  assert.equal(await ratings.getByText('7.8').count(),0)
  await page.mouse.move(0,0)
  await page.waitForTimeout(300)
  const original=await hero.innerText()
  await page.clock.fastForward(31000)
  await page.waitForFunction(title=>document.querySelector('.pick-hero h3').textContent!==title,original)
  await page.getByLabel('Pause rotation').click()
  await page.mouse.move(0,0)
  const paused=await hero.innerText()
  await page.clock.fastForward(32000)
  assert.equal(await hero.innerText(),paused)
  await page.getByText('Seen it').click()
  await page.waitForFunction(title=>document.querySelector('.pick-hero h3').textContent!==title,paused)
  assert.equal((await api('taste'))[0].title,paused)
  await page.getByText('More like this',{exact:true}).first().click()
  await page.locator('.pick-actions [aria-pressed=true]').waitFor()
  const saved=await hero.innerText()
  await page.locator('.save-pick').click()
  await page.waitForFunction(title=>document.querySelector('.pick-hero h3').textContent!==title,saved)
  assert.ok((await api('series')).some(s=>s.title===saved && s.queue==='watchlist'))
  const before=await page.locator('.pick-rail strong').allTextContents()
  await page.getByLabel('Refresh recommendations').click()
  await page.waitForFunction(title=>document.querySelector('.pick-hero h3').textContent!==title,before[0])
  const after=await page.locator('.pick-rail strong').allTextContents()
  assert.ok(after.every(s=>!before.includes(s) && s!==paused && s!==saved))
  const filterButton=page.getByLabel('Filter recommendations')
  const panel=page.getByRole('group',{name:'Recommendation filters'})
  const choose=name=>panel.getByRole('button',{name,exact:true}).click()
  await filterButton.click()
  await choose('Comedy')
  await choose('Since 2020')
  await choose('Apply')
  await hero.waitFor()
  const labels=await page.locator('.picks .pick-rail small').allTextContents()
  assert.ok(labels.length>0 && labels.every(label=>label==='Comedy'))
  await filterButton.click()
  await choose('Before 2010')
  await choose('Apply')
  await page.getByText(/No matches. Try fewer filters/).waitFor()
  await filterButton.click()
  await choose('Since 2020')
  await choose('Apply')
  await hero.waitFor()
  const accent=()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--color-accent'))
  assert.equal(await accent(),'#A6FF38')
  await page.getByRole('button',{name:'Settings'}).click()
  await page.getByRole('button',{name:'Lavender'}).click()
  assert.equal(await accent(),'#B4A9FF')
  await page.reload()
  await unlock('test-only')
  await page.getByRole('button',{name:'Settings'}).waitFor()
  assert.equal(await accent(),'#B4A9FF')
  await page.getByRole('button',{name:'Settings'}).click()
  await page.getByRole('button',{name:'Reset',exact:true}).click()
  assert.equal(await accent(),'#A6FF38')
  // Paused films and episodes can share an ID but have distinct progress.
  await api('movies',{title:'Paused film', tmdbId:999123, status:'plantowatch', notes:'',
    updatedAt:stamp, addedAt:stamp, imdbRating:'7.6', rtRating:'91%'},201)
  db.exec("INSERT INTO tv_playback(kind,tmdbId,season,episode,progress,pausedAt) VALUES ('episode',999123,1,1,41,'2026-03-04'),('movie',999123,-1,-1,62,'2026-03-03')")
  db.exec("UPDATE series SET status='completed' WHERE tmdbId=999123")
  assert.equal((await api('series/1')).queue, 'watching')
  await page.reload()
  await unlock('test-only')
  const banner = page.locator('.spotlight')
  await page.locator('.poster-card').filter({ hasText:'Test series' }).waitFor()
  assert.equal(await banner.locator('.watch-progress>span').count(),1)
  await filterButton.click()
  for (const value of ['Comedy','Since 2020']) {
    assert.equal(await panel.getByRole('button',{name:value,exact:true}).getAttribute('aria-pressed'),'true')
  }
  await choose('Reset filters')
  await choose('Apply')
  assert.equal(await filterButton.locator('b').count(),0)
  await banner.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await banner.locator('strong').innerText(),'Paused film')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await banner.locator('strong').innerText(),'Test series')
  assert.ok(await banner.evaluate(el => document.activeElement === el))

  if (process.env.TEST_WEBKIT) safari = await webkit.launch({headless:true})
  const phone = await (safari ?? browser).newPage({viewport:{width:390,height:844},hasTouch:true,
    isMobile:true,locale:'es-ES',serviceWorkers:'block',userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'})
  phone.on('pageerror', e => errors.push(e.message))
  phone.setDefaultTimeout(7500)
  await phone.route('**/*',intercept)
  await phone.goto(origin)
  await phone.locator('input[type=password]').fill('test-only')
  await phone.getByText('Unlock library').click()
  const resume = phone.locator('.spotlight')
  await resume.getByText('Seguir viendo').waitFor()
  const progress = resume.getByRole('progressbar')
  assert.equal(await progress.getAttribute('aria-valuenow'),'41')
  assert.equal(await resume.locator('.watch-progress>span').count(),20)
  assert.equal(await phone.locator('.primary-nav').isVisible(),false)
  for (const [width,height] of [[320,568],[375,812],[430,932],[844,390],[390,844]]) {
    await phone.setViewportSize({width,height})
    await phone.waitForFunction(w => Math.abs(innerWidth - w) < 1, width)
    const geometry = await phone.evaluate(() => {
      const rect = sel => document.querySelector(sel).getBoundingClientRect()
      return [Math.abs(rect('.home-switch button:first-child').left - rect('.spotlight').left) < 1,
        rect('.home-switch button:nth-child(2)').left - rect('.home-switch button:first-child').right <= 25,
        rect('.home-switch button:last-child').right <= innerWidth,
        rect('.picks-header button:last-child').right <= innerWidth,rect('.wordmark').top >= 21,rect('.phone-menu-trigger').right <= innerWidth,
        Math.abs(rect('main').bottom - innerHeight) <= 1,rect('.spotlight-action').right < rect('.resume-controls').left,
        rect('.watch-progress').bottom < rect('.spotlight').bottom-10]
    })
    assert.deepEqual(geometry,Array(9).fill(true),'Phone layout '+width+' '+JSON.stringify(geometry))
  }
  await phone.getByLabel('Next title').click()
  await resume.getByText('Paused film').waitFor()
  assert.equal(await progress.getAttribute('aria-valuenow'),'62')
  await resume.getByLabel('IMDb 7.6').waitFor()
  await resume.getByLabel('Rotten Tomatoes 91%').waitFor()
  await phone.getByLabel('Next title').click()
  await resume.getByText('Test series').waitFor()
  const slideBox = await resume.boundingBox()
  await phone.mouse.move(slideBox.x + 180,slideBox.y + 45)
  await phone.mouse.down()
  await phone.mouse.move(slideBox.x + 60,slideBox.y + 45,{steps:5})
  await phone.mouse.up()
  await resume.getByText('Paused film').waitFor()
  assert.equal(await phone.getByRole('dialog').count(),0)
  await phone.getByLabel('Previous title').click()
  await resume.getByText('Test series').waitFor()
  await phone.getByLabel('Previous title').click()
  await resume.click()
  await phone.getByRole('dialog').getByText('Paused film',{exact:true}).first().waitFor()
  await phone.keyboard.press('Escape')
  const menu = phone.getByRole('button',{name:'Menu',exact:true})
  await menu.click()
  await phone.getByRole('dialog').getByText('Library',{exact:true}).click()
  await phone.locator('.page-name').getByText('Library').waitFor()
  await menu.click()
  await phone.keyboard.press('Escape')
  await phone.locator('#phone-menu').waitFor({state:'hidden'})
  await menu.click()
  await phone.getByRole('dialog').getByText('Home',{exact:true}).click()
  await phone.getByText('Watchlist',{exact:true}).first().click()
  assert.equal(await resume.count(),0)
  await phone.getByText('Watching now',{exact:true}).first().click()
  await resume.getByText('Test series').waitFor()
  // Keep the phone open while a separate client changes the shared database.
  const reads = []
  phone.on('request', req => {
    if (req.method()==='GET') reads.push(new URL(req.url()).pathname)
  })
  const tick = () => phone.waitForResponse(r => r.url().endsWith('/api/library-version') && r.request().method()==='GET')
  // Let the first tick reconcile status changes from the initial metadata refresh.
  await tick()
  await tick()
  reads.length = 0
  const start = Date.now()
  await tick()
  const elapsed = Date.now()-start
  assert.ok(elapsed > 2300 && elapsed < 4000, 'poll interval '+elapsed)
  assert.deepEqual(reads.filter(p => /^\/api\/(series|movies|lists)$/.test(p)), [])
  await phone.route('**/api/series',route => route.abort(),{times:1})
  const episode = {show:{ids:{tmdb:999123}},episode:{season:1,number:1}}
  await scrobble({DB},'pause',{...episode,progress:67})
  await resume.locator('[role=progressbar][aria-valuenow="67"]').waitFor()
  assert.equal(reads.filter(p=>p==='/api/series').length,2)
  assert.ok(!reads.includes('/api/movies'))
  await resume.click()
  const season = phone.locator('.season-info').first()
  await season.click()
  await phone.locator('.episode').getByText(/67% played/).waitFor()
  await scrobble({DB},'stop',{...episode,progress:95})
  assert.equal((await api('series/1')).queue,'caughtup')
  await phone.locator('.episode[data-watched=true]').waitFor()
  assert.equal(await season.getAttribute('aria-expanded'),'true')
  assert.equal(await phone.locator('.season-meter [role=progressbar]').first().getAttribute('aria-valuenow'),'100')
  await phone.keyboard.press('Escape')
  await resume.getByText('Paused film').waitFor()
  await scrobble({DB},'pause',{movie:{ids:{tmdb:999123}},progress:72})
  await resume.locator('[role=progressbar][aria-valuenow="72"]').waitFor()
  await phone.context().setOffline(true)
  await phone.waitForFunction(() => !navigator.onLine)
  reads.length = 0
  await scrobble({DB},'pause',{movie:{ids:{tmdb:999123}},progress:75})
  await phone.waitForTimeout(3300)
  assert.ok(!reads.includes('/api/library-version'))
  await phone.context().setOffline(false)
  await resume.locator('[role=progressbar][aria-valuenow="75"]').waitFor()
  console.log('Open phone synchronized episode pause, expanded season, completion and film progress. Poll interval',elapsed,'ms')
  assert.deepEqual(errors,[])
  console.log('Phone menu, edge-to-edge height, series/film carousel, progress and ratings passed')
  console.log('Chrome TV mode, access, history, failure recovery, queues, remote focus, recommendations, ratings and theme persistence passed')
} finally {
  await safari?.close()
  await browser?.close()
  await server.close()
  db.close()
}
