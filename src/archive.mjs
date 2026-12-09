import { randomUUID } from 'node:crypto'
import { openSync, closeSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { distill } from './distill.mjs'

export function rememberFacts(db, entry) {
  for (const f of distill(entry.prompt ?? '', entry.answer ?? '')) {
    const old = db
      .prepare(
        'SELECT * FROM memories WHERE project=? AND fact_key=? ORDER BY curated DESC,pinned DESC,updated DESC LIMIT 1',
      )
      .get(entry.project, f.key)
    if (old && (old.curated || old.pinned || old.body === f.body || old.updated > entry.created))
      continue
    if (old) {
      db.prepare(
        'UPDATE memories SET source=?,title=?,body=?,evidence=?,updated=?,revision=? WHERE id=?',
      ).run(entry.source, f.title, f.body, entry.id, entry.created, randomUUID(), old.id)
    } else {
      db.prepare(
        'INSERT INTO memories(id,project,source,title,body,created,updated,revision,fact_key,evidence) VALUES(?,?,?,?,?,?,?,?,?,?)',
      ).run(
        randomUUID(),
        entry.project,
        entry.source,
        f.title,
        f.body,
        entry.created,
        entry.created,
        randomUUID(),
        f.key,
        entry.id,
      )
    }
  }
}

// Called under an immediate transaction. v0.1 stored excerpts, sometimes edited by hand.
export function upgradeArchive(db) {
  db.exec(`CREATE TABLE archive (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL, session TEXT,
    turn_key TEXT, prompt TEXT, answer TEXT, created INTEGER NOT NULL, quality TEXT NOT NULL);
    CREATE INDEX archive_scope ON archive(project, created DESC);
    CREATE INDEX archive_turn ON archive(turn_key, created DESC);
    ALTER TABLE memories ADD COLUMN fact_key TEXT;
    ALTER TABLE memories ADD COLUMN evidence TEXT;
    ALTER TABLE memories ADD COLUMN curated INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX memories_fact ON memories(project,fact_key);`)
  const legacy = db
    .prepare("SELECT * FROM memories WHERE source!='manual' ORDER BY created,id")
    .all()
  for (const m of legacy) {
    const sep = '\n\nResult\n',
      index = m.body.indexOf(sep)
    const split = m.body.startsWith('Request\n') && index >= 0
    const prompt = split ? m.body.slice(8, index) : null
    const answer = split ? m.body.slice(index + sep.length) : m.body
    const entry = { ...m, prompt, answer }
    db.prepare(
      'INSERT INTO archive(id,project,source,prompt,answer,created,quality) VALUES(?,?,?,?,?,?,?)',
    ).run(m.id, m.project, m.source, prompt, answer, m.created, 'legacy')
    if (
      m.pinned ||
      m.updated !== m.created ||
      !split ||
      m.title !== prompt.split('\n')[0].slice(0, 160)
    ) {
      db.prepare('UPDATE memories SET curated=1,evidence=? WHERE id=?').run(m.id, m.id)
    } else {
      db.prepare('DELETE FROM memories WHERE id=?').run(m.id)
      rememberFacts(db, entry)
    }
  }
  db.exec('PRAGMA user_version=2')
}

export function archivePrompt(db, { key, project, source, session, stable, prompt }) {
  const active = db.prepare('SELECT id FROM turns WHERE key=?').get(key)
  const previous =
    stable || active
      ? db
          .prepare(
            'SELECT id,prompt,answer FROM archive WHERE turn_key=? ORDER BY created DESC,rowid DESC LIMIT 1',
          )
          .get(key)
      : null
  if (previous && previous.prompt === prompt) return
  const id = randomUUID(),
    now = Date.now()
  db.prepare(
    "INSERT INTO archive(id,project,source,session,turn_key,prompt,created,quality) VALUES(?,?,?,?,?,?,?,'hook')",
  ).run(id, project, source, session, key, prompt, now)
  db.prepare('INSERT OR REPLACE INTO turns(key,project,prompt,id,seen) VALUES(?,?,?,?,?)').run(
    key,
    project,
    '',
    id,
    now,
  )
}

export function archiveAnswer(db, { key, project, source, session, answer }) {
  const pending = db.prepare('SELECT * FROM turns WHERE key=?').get(key)
  if (!pending) {
    // A repeated stop is harmless. Distinct unsolicited final messages still belong in the backup.
    const seen = db
      .prepare('SELECT 1 FROM archive WHERE turn_key=? AND answer=? LIMIT 1')
      .get(key, answer)
    if (seen) return
  }
  let entry = pending && db.prepare('SELECT * FROM archive WHERE id=?').get(pending.id)
  if (entry) {
    db.prepare('UPDATE archive SET answer=? WHERE id=?').run(answer, entry.id)
  } else {
    // A turn can span an upgrade, so its v0.1 prompt may only be an excerpt.
    entry = {
      id: pending?.id ?? randomUUID(),
      project,
      source,
      prompt: pending?.prompt ?? null,
      created: pending?.seen ?? Date.now(),
    }
    db.prepare(
      'INSERT INTO archive(id,project,source,session,turn_key,prompt,answer,created,quality) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      entry.id,
      project,
      source,
      session,
      key,
      entry.prompt,
      answer,
      entry.created,
      pending ? 'legacy' : 'hook',
    )
  }
  if (pending) db.prepare('DELETE FROM turns WHERE key=?').run(key)
  rememberFacts(db, { ...entry, answer })
}

export function archived(
  db,
  { project = '', source = '', q = '', offset = 0, limit = 50, full = false } = {},
) {
  const fields = full
    ? '*'
    : `id,project,source,created,quality,substr(coalesce(prompt,answer,''),1,100) AS preview,
    prompt IS NOT NULL AS hasPrompt,answer IS NOT NULL AS hasAnswer`
  return db
    .prepare(
      `SELECT ${fields} FROM archive WHERE (?='' OR project=?) AND (?='' OR source=?)
    AND (?='' OR instr(lower(prompt),lower(?))>0 OR instr(lower(answer),lower(?))>0)
    ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(project, project, source, source, q, q, q, limit, offset)
}

export function backup(db, path) {
  const file = resolve(path)
  const fd = openSync(file, 'wx', 0o600)
  closeSync(fd)
  try {
    db.prepare('VACUUM INTO ?').run(file)
  } catch (err) {
    rmSync(file, { force: true })
    throw err
  }
  return file
}
