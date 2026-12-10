// A configured --db that cannot be opened must exit non-zero, not run memory-only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'ach-fc-'))
// A DIRECTORY where the db file should be: DatabaseSync cannot open it.
const child = spawn(process.execPath, ['lib/cli.js', '--host', '127.0.0.1', '--port', '18799', '--db', dir], { stdio: 'pipe' })
let err = ''
child.stderr.on('data', d => { err += d })
const code = await new Promise((resolve, reject) => {
  const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('hub kept running memory-only instead of failing closed')) }, 8000)
  child.on('exit', c => { clearTimeout(t); resolve(c) })
})
assert.notEqual(code, 0, 'expected non-zero exit')
assert.match(err, /sqlite state unavailable/)
console.log('failclosed: bad db exits non-zero OK')