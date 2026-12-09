#!/usr/bin/env node
import { handle, neutral, workspace, events } from '../src/hooks.mjs'
import { configured, configFiles, setup } from '../src/install.mjs'
import {
  atomic,
  change,
  home,
  list,
  openStore,
  pause,
  projectRoot,
  save,
  setting,
  setSetting,
} from '../src/store.mjs'
import { archived, backup } from '../src/archive.mjs'
import { serve } from '../src/dashboard.mjs'

process.umask(0o077)
const [command = 'help', ...args] = process.argv.slice(2)
const help = `RelayMemo — shared project memory for Codex, Cursor and Claude Code

  install [codex cursor claude]  Install or refresh user-level hooks (default: all three)
  uninstall [clients...]        Remove RelayMemo hooks; keep the library
  dashboard [--no-open]         Open your private memory library in a browser
  doctor                        Check hook registration and last received events
  list [search text]            Show this workspace's recent memories as JSON
  archive [search text]          Read recent archived turns in this workspace as JSON
  backup <new-file.sqlite>       Back up the entire library and shared conversation archive
  note <text>                   Add a workspace note
  shared-note <text>            Add a note available to every workspace
  pin <id> | unpin <id>         Change recall priority
  delete <id>                   Delete one memory
  pause | resume                Toggle capture and recall for this workspace
  link <workspace name>         Group different folders under one workspace name
  help                          Show this page`
async function commandLine() {
  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(help)
    return
  }
  if (command === 'hook') {
    const [client, event] = args
    let response = neutral(client, event)
    try {
      const chunks = []
      for await (const c of process.stdin) chunks.push(c)
      response = handle(client, event, JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch (e) {
      console.error('RelayMemo skipped this hook:', e.message)
    }
    console.log(JSON.stringify(response))
    return
  }
  if (command === 'install' || command === 'uninstall') {
    const r = setup([...new Set(args.length ? args : Object.keys(events))], command === 'uninstall')
    console.log(
      command === 'install'
        ? 'Installed for ' + r.clients.join(', ')
        : 'Removed hooks for ' + r.clients.join(', '),
    )
    for (const f of r.changed) console.log('  ' + f)
    if (command === 'install') {
      console.log(
        'Start a new session in each client. Review RelayMemo in Codex /hooks and accept any client trust prompt.',
      )
      console.log('Library: node ' + JSON.stringify(r.entry) + ' dashboard')
      console.log('Health:  node ' + JSON.stringify(r.entry) + ' doctor')
    }
    return
  }
  const db = openStore()
  let keep = false
  try {
    const project = workspace(db, process.cwd())
    if (command === 'doctor') {
      for (const c of Object.keys(events)) {
        const seen = JSON.parse(setting(db, 'seen:' + c) || 'null')
        let status
        try {
          status = configured(c) ? 'registered' : 'missing or partial'
        } catch (e) {
          status = e.message
        }
        console.log(
          c +
            ': ' +
            status +
            ' | ' +
            (seen ? seen.event + ' at ' + new Date(seen.at).toISOString() : 'no event observed') +
            ' | ' +
            configFiles()[c],
        )
      }
      console.log('Library: ' + home())
      return
    }
    if (command === 'dashboard') {
      if (args.some((x) => x !== '--no-open')) throw Error('Usage: dashboard [--no-open]')
      const { url, server } = await serve(db, { project, open: !args.includes('--no-open') })
      keep = true
      console.log(url)
      const close = () => server.close(() => db.close())
      process.once('SIGINT', close)
      process.once('SIGTERM', close)
      return
    }
    if (command === 'backup') {
      if (args.length !== 1) throw Error('Supply a new SQLite backup file path.')
      console.log(backup(db, args[0]))
      return
    }
    if (command === 'archive') {
      console.log(JSON.stringify(archived(db, { project, q: args.join(' '), full: true }), null, 2))
      return
    }
    if (command === 'list') {
      console.log(JSON.stringify(list(db, { project, q: args.join(' ') }), null, 2))
      return
    }
    if (command === 'note' || command === 'shared-note') {
      const body = args.join(' ').trim()
      if (!body || body.length > 8000) throw Error('Supply 1–8000 characters.')
      console.log(
        save(db, {
          project: command === 'shared-note' ? '@shared' : project,
          source: 'manual',
          title: body.split('\n')[0].slice(0, 160),
          body,
        }),
      )
      return
    }
    if (command === 'pin' || command === 'unpin' || command === 'delete') {
      const row = db.prepare('SELECT revision FROM memories WHERE id=?').get(args[0] || '')
      if (!row) throw Error('Unknown memory ID.')
      change(
        db,
        args[0],
        row.revision,
        command === 'delete' ? { remove: true } : { pinned: command === 'pin' },
      )
      return
    }
    if (command === 'pause' || command === 'resume') {
      pause(db, project, command === 'pause')
      console.log(command + ' · ' + project)
      return
    }
    if (command === 'link') {
      const name = args.join(' ').trim()
      if (!name || name.length > 120) throw Error('Supply a workspace name of 1–120 characters.')
      const root = projectRoot(process.cwd()),
        dest = 'group:' + name
      atomic(db, () => {
        const prev = setting(db, 'workspace:' + root)
        if (prev && prev !== dest)
          throw Error('Already linked to ' + prev + '. Choose the same name in your other folder.')
        db.prepare('UPDATE memories SET project=? WHERE project=?').run(dest, root)
        db.prepare('UPDATE archive SET project=? WHERE project=?').run(dest, root)
        db.prepare('DELETE FROM turns WHERE project=?').run(root)
        if (setting(db, 'pause:' + root) === '1') setSetting(db, 'pause:' + dest, '1')
        setSetting(db, 'workspace:' + root, dest)
      })
      console.log('Workspace: ' + dest)
      return
    }
    throw Error('Unknown command. Run relaymemo help.')
  } finally {
    if (!keep) db.close()
  }
}
commandLine().catch((e) => {
  console.error('RelayMemo:', e.message)
  process.exitCode = 1
})
