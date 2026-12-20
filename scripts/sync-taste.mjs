// Bundle the same scoring code into the standalone single-file add-on.
// Usage: node scripts/sync-taste.mjs /path/to/stremio-addon/worker.js
import {readFileSync, writeFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
const file=process.argv[2]
const worker=readFileSync(file,'utf8')
const source=readFileSync(new URL('../src/lib/recommend.ts',import.meta.url),'utf8')
const start='// BEGIN TVFREAK RANKING'
const end='// END TVFREAK RANKING'
const a=worker.indexOf(start), b=worker.indexOf(end)
if(a<0 || b<a) throw Error('Missing ranking block in the TV add-on')
const js=stripTypeScriptTypes(source.replace(/^export /gm,''))
  .replace(/ +(?=[,;)])/g,'').replace(/ {3,}(?=\()/g,'').replace(/[ \t]+$/gm,'')
  .replace(/\n{3,}/g,'\n\n').trim()
writeFileSync(file,worker.slice(0,a)+start+'\n'+js+'\n'+worker.slice(b))
