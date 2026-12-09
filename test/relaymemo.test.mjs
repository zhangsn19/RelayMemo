import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { execSync, execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

const cli = fileURLToPath(new URL('../bin/relaymemo.mjs', import.meta.url))
function fixture(t, beforeCleanup = () => {}) {
  const base = mkdtempSync(join(tmpdir(), 'relaymemo test '))
  t.after(async () => {
    await beforeCleanup()
    rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  })
  const project = join(base, 'demo'),
    other = join(base, 'other'),
    codex = join(base, '.codex'),
    claude = join(base, '.claude'),
    cursor = join(base, '.cursor')
  for (const dir of [project, other, codex, claude, cursor]) mkdirSync(dir)
  const env = {
    ...process.env,
    HOME: base,
    USERPROFILE: base,
    CODEX_HOME: codex,
    CLAUDE_CONFIG_DIR: claude,
    RELAYMEMO_HOME: join(base, 'store'),
    NODE_NO_WARNINGS: '1',
  }
  const files = {
    codex: join(codex, 'hooks.json'),
    claude: join(claude, 'settings.json'),
    cursor: join(cursor, 'hooks.json'),
  }
  const run = (args, cwd = project) =>
    execFileSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  function hook(client, event, extra = {}, cwd = project) {
    const config = JSON.parse(readFileSync(files[client], 'utf8')),
      handlers = config.hooks[event]
    const cmd = client === 'cursor' ? handlers.at(-1).command : handlers.at(-1).hooks.at(-1).command
    const common =
      client === 'cursor'
        ? { workspace_roots: [cwd], conversation_id: 'a', generation_id: 'gen' }
        : { cwd, session_id: 'a', turn_id: 'turn' }
    return JSON.parse(
      execSync(cmd, {
        env,
        cwd: base,
        encoding: 'utf8',
        input: JSON.stringify({ ...common, hook_event_name: event, ...extra }),
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    )
  }
  return { base, project, other, env, files, run, hook }
}
test('one installation, three native formats; capture and recall across all three', (t) => {
  const f = fixture(t)
  f.run(['install'])
  f.hook('codex', 'UserPromptSubmit', { prompt: '本项目统一使用铜色过滤器' })
  f.hook('codex', 'Stop', { last_assistant_message: '收到。' })
  assert.match(f.hook('cursor', 'sessionStart').additional_context, /铜色/)
  assert.match(f.hook('claude', 'SessionStart').hookSpecificOutput.additionalContext, /铜色/)
  assert.equal(
    f.hook('cursor', 'beforeSubmitPrompt', {
      prompt: 'Decision: Use offline PDF for every export.',
    }).continue,
    true,
  )
  f.hook('cursor', 'afterAgentResponse', { text: 'Use an offline PDF.' })
  const result = f.hook('claude', 'UserPromptSubmit', {
    prompt: 'Decision: the new export path uses paper-v2.',
  })
  assert.match(result.hookSpecificOutput.additionalContext, /offline PDF/)
  f.hook('claude', 'Stop', { last_assistant_message: 'Understood.' })
  f.hook('claude', 'Stop', { last_assistant_message: 'Understood.' })
  assert.match(f.hook('codex', 'SessionStart').hookSpecificOutput.additionalContext, /paper-v2/)
  assert.equal(JSON.parse(f.run(['list'])).length, 3)
  assert.match(f.run(['doctor']), /afterAgentResponse at/)
})
test('workspace isolation, explicit linking, pinning, global notes, deletion and pause', (t) => {
  const f = fixture(t)
  f.run(['install'])
  const id = f.run(['note', 'Per-repo-private'])
  f.run(['pin', id])
  assert.equal(JSON.parse(f.run(['list']))[0].pinned, 1)
  assert.deepEqual(f.hook('cursor', 'sessionStart', {}, f.other), {})
  f.run(['shared-note', 'Follow style rules'])
  assert.match(f.hook('cursor', 'sessionStart', {}, f.other).additional_context, /style rules/)
  f.run(['link', 'design'])
  f.run(['link', 'design'], f.other)
  assert.match(f.hook('cursor', 'sessionStart', {}, f.other).additional_context, /Per-repo-private/)
  f.hook('claude', 'UserPromptSubmit', { prompt: 'Sensitive upcoming turn' })
  f.run(['pause'])
  f.hook('claude', 'Stop', { last_assistant_message: 'Skip this' })
  assert.deepEqual(f.hook('cursor', 'sessionStart'), {})
  f.run(['resume'])
  f.run(['delete', id])
  assert.equal(JSON.parse(f.run(['list'])).length, 0)
})
test('installer preserves foreign hooks, is idempotent, uninstalls just its entries, refuses malformed files', (t) => {
  const f = fixture(t)
  const foreign = { hooks: [{ type: 'command', command: 'echo hello' }] }
  writeFileSync(f.files.claude, JSON.stringify({ theme: 'light', hooks: { Stop: [foreign] } }))
  f.run(['install'])
  const before = readFileSync(f.files.claude, 'utf8')
  f.run(['install'])
  assert.equal(readFileSync(f.files.claude, 'utf8'), before)
  f.run(['uninstall'])
  assert.deepEqual(JSON.parse(readFileSync(f.files.claude)), {
    theme: 'light',
    hooks: { Stop: [foreign] },
  })
  writeFileSync(f.files.cursor, 'broken')
  assert.throws(() => f.run(['install']))
  assert.equal(readFileSync(f.files.cursor, 'utf8'), 'broken')
  assert.deepEqual(JSON.parse(readFileSync(f.files.claude)), {
    theme: 'light',
    hooks: { Stop: [foreign] },
  })
})
test('out-of-order turns, JSON-only fail-open responses, exact archived text and filtered recall', (t) => {
  const f = fixture(t)
  f.run(['install', 'codex'])
  f.hook('codex', 'UserPromptSubmit', { prompt: 'Task one', turn_id: 'one' })
  f.hook('codex', 'UserPromptSubmit', { prompt: 'Task two', turn_id: 'two' })
  f.hook('codex', 'Stop', { turn_id: 'two', last_assistant_message: 'api_key=superprivate' })
  f.hook('codex', 'Stop', { turn_id: 'one', last_assistant_message: 'a'.repeat(3000) })
  const records = JSON.parse(f.run(['archive']))
  assert.equal(records.length, 2)
  assert.equal(records.find((r) => r.prompt === 'Task two').answer, 'api_key=superprivate')
  assert.equal(records.find((r) => r.prompt === 'Task one').answer, 'a'.repeat(3000))
  assert.deepEqual(JSON.parse(f.run(['list'])), [])
  assert.deepEqual(f.hook('codex', 'SessionStart', { cwd: '' }), {})
})
test('dashboard authenticates and scopes mutations, handles stale edits, literal search, and Unicode', async (t) => {
  let child, exit
  const f = fixture(t, async () => {
    if (!child) return
    child.kill()
    await exit
  })
  child = spawn(process.execPath, [cli, 'dashboard', '--no-open'], {
    env: f.env,
    cwd: f.project,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  exit = once(child, 'exit')
  let diagnostic = ''
  child.stderr.on('data', (data) => {
    diagnostic += data.toString()
  })
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([
    once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
    exit.then(([code]) => {
      throw Error('Dashboard exited (' + code + '): ' + diagnostic)
    }),
  ])
  lines.close()
  const url = new URL(line),
    headers = { Authorization: 'Bearer ' + url.hash.slice(1), 'Content-Type': 'application/json' }
  const api = (p, data) =>
    fetch(url.origin + '/api/' + p, {
      method: data ? 'POST' : 'GET',
      headers,
      body: data ? JSON.stringify(data) : undefined,
    })
  f.run(['install', 'codex'])
  f.hook('codex', 'UserPromptSubmit', { prompt: 'Quick question?' })
  f.hook('codex', 'Stop', { last_assistant_message: 'Full answer with newlines.\nLine two.' })
  assert.equal((await fetch(url.origin + '/api/backup')).status, 403)
  const turns = (await (await api('archive')).json()).rows
  assert.equal(turns.length, 1)
  assert.equal(turns[0].preview, 'Quick question?')
  const entry = await (await api('turn?id=' + turns[0].id)).json()
  assert.equal(entry.answer, 'Full answer with newlines.\nLine two.')
  const back = await api('backup')
  assert.equal(back.status, 200)
  const exported = join(f.base, 'download.sqlite')
  writeFileSync(exported, Buffer.from(await back.arrayBuffer()))
  const snapshot = new DatabaseSync(exported, { readOnly: true })
  try {
    assert.equal(snapshot.prepare('SELECT answer FROM archive').get().answer, entry.answer)
  } finally {
    snapshot.close()
  }
  assert.equal((await fetch(url.origin + '/api/list')).status, 403)
  assert.equal(
    (
      await fetch(url.origin + '/api/list', {
        headers: { ...headers, Origin: 'http://example.invalid' },
      })
    ).status,
    403,
  )
  assert.match(await (await fetch(url.origin)).text(), /Memory library/)
  assert.equal((await api('save', { title: '50% 中文', body: '跨工具' })).status, 200)
  const m = (await (await api('list?q=%25')).json()).rows[0]
  assert.equal(m.body, '跨工具')
  assert.equal(
    (await api('change', { id: m.id, revision: m.revision, title: 'Corrected' })).status,
    200,
  )
  assert.equal((await api('change', { id: m.id, revision: m.revision, remove: true })).status, 409)
  const r = (await (await api('list')).json()).rows[0]
  assert.equal(r.title, 'Corrected')
  assert.equal((await api('change', { id: r.id, revision: r.revision, remove: true })).status, 200)
  assert.equal((await (await api('list')).json()).rows.length, 0)
})

test('automatic recall finds an old project decision after the library grows', (t) => {
  const f = fixture(t)
  f.run(['install', 'codex'])
  const id = f.run(['note', 'The watermark color is vermilion.'])
  const db = new DatabaseSync(join(f.env.RELAYMEMO_HOME, 'memory.sqlite'))
  try {
    const seed = db.prepare('SELECT * FROM memories WHERE id=?').get(id)
    const insert = db.prepare(`
      INSERT INTO memories(id,project,source,title,body,created,updated,revision)
      VALUES (?,?, 'manual', 'Routine update', 'An unrelated update', 0, ?, 'fixture')
    `)
    for (let i = 0; i < 140; i++) insert.run('later-' + i, seed.project, seed.updated + 1 + i)
  } finally {
    db.close()
  }
  const result = f.hook('codex', 'UserPromptSubmit', { prompt: 'What watermark color was chosen?' })
  assert.match(result.hookSpecificOutput.additionalContext, /vermilion/)
})

test('curates durable facts, archives all delivered text, and keeps raw turns out of recall', (t) => {
  const f = fixture(t)
  f.run(['install'])
  const prompt = '`这个项目的测试代号是松果六号，请回复收到。`'
  const ask = (id, p, a) => {
    f.hook('codex', 'UserPromptSubmit', { turn_id: id, prompt: p })
    f.hook('codex', 'Stop', { turn_id: id, last_assistant_message: a })
  }
  ask('a', prompt, '收到。')
  const long = '例如，此项目默认使用演示值。\n' + 'x'.repeat(12400) + '\n[end]'
  ask('b', '这个应用有哪些用途？连接以后会得到什么呢', long)
  ask('c', '这个项目的测试代号是松果六号。', '收到。')
  let facts = JSON.parse(f.run(['list']))
  assert.deepEqual(
    facts.map((x) => [x.title, x.body]),
    [['项目代号', '松果六号']],
  )
  ask('d', '这个项目的测试代号改为云雀三号。', '收到。')
  assert.deepEqual(
    JSON.parse(f.run(['list'])).map((x) => x.body),
    ['云雀三号'],
  )
  const context = f.hook('cursor', 'sessionStart').additional_context
  assert.match(context, /云雀三号/)
  assert.doesNotMatch(context, /松果|演示值|哪些用途|收到/)
  const records = JSON.parse(f.run(['archive']))
  assert.equal(records.length, 4)
  assert.equal(records.find((x) => x.prompt.includes('哪些用途')).answer, long)
  f.hook('claude', 'UserPromptSubmit', { prompt: 'Unanswered conversation' })
  assert.equal(JSON.parse(f.run(['archive', 'Unanswered']))[0].answer, null)
  const path = join(f.base, 'backup.sqlite')
  f.run(['backup', path])
  assert.throws(() => f.run(['backup', path]))
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM archive').get().n, 5)
    assert.equal(db.prepare('SELECT body FROM memories').get().body, '云雀三号')
  } finally {
    db.close()
  }
})

test('upgrades old excerpt rows once, retaining curated and manual material', (t) => {
  const f = fixture(t)
  f.run(['note', 'Keep this user note'])
  const path = join(f.env.RELAYMEMO_HOME, 'memory.sqlite'),
    db = new DatabaseSync(path)
  db.exec(
    'DROP TABLE archive; DROP INDEX memories_fact; ALTER TABLE memories DROP COLUMN fact_key; ALTER TABLE memories DROP COLUMN evidence; ALTER TABLE memories DROP COLUMN curated; PRAGMA user_version=0',
  )
  const add = db.prepare(
    'INSERT INTO memories(id,project,source,title,body,pinned,created,updated,revision) VALUES(?,?,?,?,?,?,?,?,?)',
  )
  const prompt = '这个项目的测试代号是松果六号，请回复收到。'
  const proj = db.prepare('SELECT project FROM memories LIMIT 1').get().project
  add.run('old', proj, 'codex', prompt, 'Request\n' + prompt + '\n\nResult\n收到。', 0, 1, 1, 'r')
  add.run('chat', proj, 'cursor', 'Why?', 'Request\nWhy?\n\nResult\nAn example.', 0, 2, 2, 's')
  add.run('edit', proj, 'claude', 'My edit', 'My hand-edited conclusion', 1, 3, 4, 't')
  db.close()
  const rows = JSON.parse(f.run(['list']))
  assert.equal(rows.length, 3)
  assert.equal(rows.find((r) => r.id === 'edit').body, 'My hand-edited conclusion')
  assert.equal(rows.find((r) => r.evidence === 'old').body, '松果六号')
  assert.deepEqual(
    JSON.parse(f.run(['archive'])).map((a) => a.quality),
    ['legacy', 'legacy', 'legacy'],
  )
  assert.equal(JSON.parse(f.run(['list'])).length, 3)
})
