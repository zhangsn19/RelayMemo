import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { upgradeArchive } from './archive.mjs'

export const home = () => resolve(process.env.RELAYMEMO_HOME || join(homedir(), '.relaymemo'))

export function projectRoot(path) {
  if (typeof path !== 'string' || !isAbsolute(path))
    throw new Error('A workspace directory is required.')
  const dir = realpathSync(path)
  try {
    return realpathSync(
      execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        timeout: 600,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim(),
    )
  } catch {
    return dir
  }
}

export function openStore() {
  mkdirSync(home(), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(home(), 'memory.sqlite'))
  db.exec(`PRAGMA busy_timeout=2500; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
      updated INTEGER NOT NULL, revision TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS memories_scope ON memories(project, pinned DESC, updated DESC);
    CREATE TABLE IF NOT EXISTS turns (
      key TEXT PRIMARY KEY, project TEXT NOT NULL, prompt TEXT NOT NULL, id TEXT NOT NULL, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); `)
  if (db.prepare('PRAGMA user_version').get().user_version < 2) {
    atomic(db, () => {
      if (db.prepare('PRAGMA user_version').get().user_version < 2) upgradeArchive(db)
    })
  }
  return db
}

export function atomic(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
export const setting = (db, key) =>
  db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value
export function setSetting(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key, value)
}
export function save(db, { id = randomUUID(), project, source, title, body }) {
  const now = Date.now()
  db.prepare(
    `INSERT OR IGNORE INTO memories(id,project,source,title,body,created,updated,revision)
    VALUES(?,?,?,?,?,?,?,?)`,
  ).run(id, project, source, title, body, now, now, randomUUID())
  return id
}
export function list(db, { project, q = '', source = '', limit = 100, offset = 0 } = {}) {
  const escaped = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'
  return db
    .prepare(
      `SELECT * FROM memories WHERE (?='' OR project=?)
    AND (?='' OR source=?) AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')
    ORDER BY pinned DESC,updated DESC,id LIMIT ? OFFSET ?`,
    )
    .all(project || '', project || '', source, source, escaped, escaped, limit, offset)
}

// Shared by the CLI and browser. A stale UI must never overwrite a newer edit.
export function change(db, id, expected, values) {
  return atomic(db, () => {
    const old = db.prepare('SELECT * FROM memories WHERE id=?').get(id)
    if (!old) throw new Error('Memory no longer exists.')
    if (old.revision !== expected) throw new Error('Memory changed. Refresh before editing.')
    if (values.remove) db.prepare('DELETE FROM memories WHERE id=?').run(id)
    else {
      const title = values.title ?? old.title,
        body = values.body ?? old.body
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        title.length > 200 ||
        typeof body !== 'string' ||
        body.length > 8000
      )
        throw new Error('Use a title of 1–200 characters and a body up to 8000 characters.')
      db.prepare(
        'UPDATE memories SET title=?,body=?,pinned=?,updated=?,revision=?,curated=? WHERE id=?',
      ).run(
        title.trim(),
        body,
        values.pinned === undefined ? old.pinned : Number(Boolean(values.pinned)),
        Date.now(),
        randomUUID(),
        Number(Boolean(old.curated || title.trim() !== old.title || body !== old.body)),
        id,
      )
    }
  })
}
export function paused(db, project) {
  return setting(db, 'pause:' + project) === '1'
}
export function pause(db, project, on) {
  atomic(db, () => {
    setSetting(db, 'pause:' + project, on ? '1' : '0')
    if (on) db.prepare('DELETE FROM turns WHERE project=?').run(project)
  })
}
