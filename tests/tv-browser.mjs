// Run from app with Playwright and local Chrome. All Worker requests are
// handled in memory. All catalog artwork and third-party APIs are intercepted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { library } from './fixture.mjs'
import worker from '../worker/src/index.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { api, DB, db } = library()
const stamp = new Date().toISOString()
await api('series', { title:'Test series', tmdbId:999123, status:'watching',
  firstAirDate:'2020-01-01', updatedAt:stamp, addedAt:stamp, notes:'' }, 201)
const server = await createServer({
  base:'/', envDir:false,
  define:{ 'import.meta.env.VITE_OMDB_API_KEY': JSON.stringify('demo'), 'import.meta.env.VITE_WORKER_URL': JSON.stringify('https://library.test') },
  server:{ host:'127.0.0.1', port:0 },
})
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'chrome',headless:true})
  const page = await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  let fail = true
  await page.route('**/*',async route => {
    const req = route.request()
    const {hostname,pathname} = new URL(req.url())
    if (req.url().startsWith(origin)) return route.continue()
    if (hostname === 'library.test') {
      if (fail && pathname.endsWith('/bulk')) return route.fulfill({status:500,json:{error:'test'}})
      const request = new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData() ?? undefined})
      const res = await worker.fetch(request,{ DB, LIBRARY_TOKEN:'test-only' })
      return route.fulfill({status:res.status,body:await res.text(),headers:Object.fromEntries(res.headers)})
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
    if (pathname.endsWith('/tv/999123')) return route.fulfill({json:{
      id:999123,genres:[],status:'Returning Series',
      seasons:[{name:'Season 1',season_number:1,episode_count:1,air_date:'2022-01-01'}],
      last_episode_to_air:{season_number:1,episode_number:1},next_episode_to_air:null,
    }})
    if (pathname.endsWith('/season/1')) return route.fulfill({json:{
      episodes:[{episode_number:1,air_date:'2022-01-02',name:'Episode 1'}],
    }})
    return route.fulfill({json:{results:[]}})
  })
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
  assert.deepEqual(errors,[])
  console.log('Chrome TV mode, access, history, failure recovery, queues, remote focus, recommendations, ratings and theme persistence passed')
} finally {
  await browser?.close()
  await server.close()
  db.close()
}
