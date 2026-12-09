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
  f.hook('codex', 'UserPromptSubmit', { prompt: '使用铜色过滤器' })
  f.hook('codex', 'Stop', { last_assistant_message: '保留铜色过滤器作为设计决定。' })
  assert.match(f.hook('cursor', 'sessionStart').additional_context, /铜色/)
  assert.match(f.hook('claude', 'SessionStart').hookSpecificOutput.additionalContext, /铜色/)
  assert.equal(f.hook('cursor', 'beforeSubmitPrompt', { prompt: 'Export format' }).continue, true)
  f.hook('cursor', 'afterAgentResponse', { text: 'Use an offline PDF.' })
  const result = f.hook('claude', 'UserPromptSubmit', { prompt: 'Which export format?' })
  assert.match(result.hookSpecificOutput.additionalContext, /offline PDF/)
  f.hook('claude', 'Stop', { last_assistant_message: 'Documented as paper-v2.' })
  f.hook('claude', 'Stop', { last_assistant_message: 'duplicate' })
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
test('out-of-order turns, JSON-only fail-open responses, content size and redaction', (t) => {
  const f = fixture(t)
  f.run(['install', 'codex'])
  f.hook('codex', 'UserPromptSubmit', { prompt: 'Task one', turn_id: 'one' })
  f.hook('codex', 'UserPromptSubmit', { prompt: 'Task two', turn_id: 'two' })
  f.hook('codex', 'Stop', { turn_id: 'two', last_assistant_message: 'api_key=superprivate' })
  f.hook('codex', 'Stop', { turn_id: 'one', last_assistant_message: 'a'.repeat(3000) })
  const records = JSON.parse(f.run(['list']))
  assert.equal(records.length, 2)
  assert.match(records.find((r) => r.title === 'Task two').body, /redacted/)
  assert.ok(!JSON.stringify(records).includes('superprivate'))
  assert.ok(records[0].body.length < 2100)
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
  child.stderr.on('data', (data) => { diagnostic += data.toString() })
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([
    once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
    exit.then(([code]) => { throw Error('Dashboard exited (' + code + '): ' + diagnostic) }),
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
