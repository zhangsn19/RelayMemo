import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  copyFileSync,
  cpSync,
  openSync,
  closeSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { events } from './hooks.mjs'
import { home } from './store.mjs'

const packageRoot = fileURLToPath(new URL('../', import.meta.url))
const quote = (s) =>
  process.platform === 'win32'
    ? '"' + s.replaceAll('"', '""') + '"'
    : "'" + s.replaceAll("'", "'\\''") + "'"
export function configFiles() {
  return {
    codex: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json'),
    cursor: join(homedir(), '.cursor', 'hooks.json'),
    claude: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'),
  }
}
export function readConfig(file) {
  const original = existsSync(file) ? readFileSync(file, 'utf8') : null
  const value = original === null ? {} : JSON.parse(original.replace(/^\uFEFF/, ''))
  if (!isObject(value) || ('hooks' in value && !isObject(value.hooks)))
    throw new Error('Invalid hooks configuration: ' + file)
  return { original, value }
}
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
function own(entry, client, event) {
  const suffix = ' hook ' + client + ' ' + event
  return (
    typeof entry?.command === 'string' &&
    entry.command.endsWith(suffix) &&
    /[/\\]relaymemo\.mjs['"]? hook /.test(entry.command)
  )
}
function merge(client, file, remove, entryPoint) {
  const { original, value } = readConfig(file)
  if (client === 'cursor' && value.version !== undefined && value.version !== 1)
    throw new Error('Unsupported Cursor hooks version: ' + file)
  const hooks = value.hooks ?? {}
  let changed = false
  for (const event of events[client]) {
    const old = hooks[event] ?? []
    if (!Array.isArray(old)) throw new Error('Invalid ' + event + ' hooks: ' + file)
    const command =
      quote(process.execPath) + ' ' + quote(entryPoint) + ' hook ' + client + ' ' + event
    const updated = []
    for (const group of old) {
      if (client === 'cursor') {
        if (!own(group, client, event)) updated.push(group)
      } else if (Array.isArray(group?.hooks) && group.hooks.some((h) => own(h, client, event))) {
        const rest = group.hooks.filter((h) => !own(h, client, event))
        if (rest.length) updated.push({ ...group, hooks: rest })
      } else updated.push(group)
    }
    if (!remove)
      updated.push(
        client === 'cursor' ? { command } : { hooks: [{ type: 'command', command, timeout: 5 }] },
      )
    if (JSON.stringify(old) !== JSON.stringify(updated)) {
      changed = true
      if (updated.length) hooks[event] = updated
      else delete hooks[event]
    }
  }
  if (!changed) return null
  value.hooks = hooks
  if (client === 'cursor') value.version = 1
  return { file, original, text: JSON.stringify(value, null, 2) + '\n' }
}
function atomicFile(file, text) {
  const tmp = file + '.relaymemo-' + randomUUID()
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}
export function setup(clients, remove = false) {
  const files = configFiles(),
    dir = home()
  if (!clients.length || clients.some((c) => !Object.hasOwn(files, c)))
    throw new Error('Choose codex, cursor or claude.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = join(dir, 'setup.lock')
  let fd
  try {
    fd = openSync(lock, 'wx', 0o600)
  } catch {
    throw new Error(
      'Another setup is active. If it was interrupted, remove ' + lock + ' and retry.',
    )
  }
  try {
    const bin = join(dir, 'app', 'bin', 'relaymemo.mjs')
    const plans = clients.map((c) => merge(c, files[c], remove, bin)).filter(Boolean)
    if (!remove && resolve(packageRoot) !== resolve(dir, 'app')) {
      // Keep a stable entry point after npx evicts the downloaded package.
      for (const sub of ['bin', 'src', 'web'])
        cpSync(join(packageRoot, sub), join(dir, 'app', sub), { recursive: true })
      copyFileSync(join(packageRoot, 'package.json'), join(dir, 'app', 'package.json'))
    }
    const applied = []
    try {
      for (const p of plans) {
        mkdirSync(dirname(p.file), { recursive: true, mode: 0o700 })
        const current = existsSync(p.file) ? readFileSync(p.file, 'utf8') : null
        if (current !== p.original)
          throw new Error('Configuration changed during setup. Run setup again.')
        if (current !== null) atomicFile(p.file + '.relaymemo.bak', current)
        atomicFile(p.file, p.text)
        applied.push(p)
      }
    } catch (err) {
      for (const p of applied.reverse()) {
        if (readFileSync(p.file, 'utf8') === p.text) {
          if (p.original === null) rmSync(p.file)
          else atomicFile(p.file, p.original)
        }
      }
      throw err
    }
    return { clients, changed: plans.map((p) => p.file), entry: bin }
  } finally {
    closeSync(fd)
    rmSync(lock, { force: true })
  }
}
export function configured(client) {
  const groups = readConfig(configFiles()[client]).value.hooks || {}
  return events[client].every((e) =>
    (groups[e] || []).some((g) =>
      client === 'cursor' ? own(g, client, e) : g.hooks?.some((h) => own(h, client, e)),
    ),
  )
}
