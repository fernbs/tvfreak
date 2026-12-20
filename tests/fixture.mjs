import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import worker from '../worker/src/index.ts'

// Execute the actual migration files and Worker queries against disposable SQLite.
export function library() {
  const db = new DatabaseSync(':memory:')
  const migrations = new URL('../worker/migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  }
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql)
      let args = []
      return {
        bind(...params) { args = params; return this },
        first() { return stmt.get(...args) ?? null },
        all() { return {results: stmt.all(...args)} },
        run() {
          const info = stmt.run(...args)
          return {meta: {changes: info.changes,last_row_id: info.lastInsertRowid}}
        },
      }
    },
    batch(stmts) {
      db.exec('BEGIN')
      try {
        const results = stmts.map(stmt => stmt.run())
        db.exec('COMMIT')
        return results
      } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
  async function api(path, body, status = 200, method = body ? 'POST' : 'GET') {
    const req = new Request('https://library.test/api/'+path,{method,body:JSON.stringify(body)})
    const response = await worker.fetch(req,{DB})
    const data = await response.json()
    assert.equal(response.status,status,JSON.stringify(data))
    return data
  }
  return {api,db,DB}
}
