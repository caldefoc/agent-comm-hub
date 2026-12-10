// Atomicity: a failed flush must not leave half-replaced snapshot tables.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SQLiteStateStore } from '../lib/index.js'

const dir = mkdtempSync(join(tmpdir(), 'ach-dur-'))
const file = join(dir, 'state.db')
const log = { info: () => {}, warn: () => {} }
const msg = (id, peer) => ({ id, from: 'a', to: peer, kind: 'chat', content: id, ts: Date.now() })

const store = new SQLiteStateStore(file, 1000, log)
store.flush({ mailboxes: { bob: [msg('m1', 'bob')] }, profiles: [], groups: [], tasks: [] })
store.close({ mailboxes: { bob: [msg('m1', 'bob')] }, profiles: [], groups: [], tasks: [] })

// Poison pill: abort any tasks INSERT whose JSON body contains POISON.
const raw = new DatabaseSync(file)
raw.exec(`CREATE TRIGGER poison BEFORE INSERT ON tasks
          WHEN NEW.body LIKE '%POISON%'
          BEGIN SELECT RAISE(ABORT, 'poison'); END;`)
raw.close()

const store2 = new SQLiteStateStore(file, 1000, log)
const badSnapshot = {
  mailboxes: { bob: [msg('m2', 'bob')] },
  profiles: [], groups: [],
  tasks: [{ id: 'POISON', body: 'POISON', updatedAt: Date.now() }],
}
assert.throws(() => store2.flush(badSnapshot), /poison/)

// Reopen: mailboxes must still be the FIRST snapshot, not a partial second.
const store3 = new SQLiteStateStore(file, 1000, log)
const state = store3.load()
assert.deepEqual(state.mailboxes.bob?.map(m => m.id), ['m1'],
  'failed flush must roll back mailbox replacement')
// Windows can keep SQLite handles open past maxRetries; cleanup must not mask the verdict.
try {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
} catch (error) {
  console.log(`warning: temp cleanup failed (${error.code}); leaving ${dir}`)
}
console.log('durability: atomic flush OK')