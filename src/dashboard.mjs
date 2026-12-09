import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, createReadStream, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { archived, backup } from './archive.mjs'
import { spawn } from 'node:child_process'
import { change, list, pause, paused, save } from './store.mjs'

export function serve(db, { port = 0, project, open = false } = {}) {
  const token = randomBytes(32).toString('hex')
  const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/style.css', ['style.css', 'text/css']],
    ['/ui.js', ['ui.js', 'text/javascript']],
  ])
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port
    const send = (status, value, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    try {
      if (
        req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)
      )
        return send(403, { error: 'Forbidden' })
      const url = new URL(req.url, 'http://' + host),
        route = url.pathname
      if (req.method === 'GET' && assets.has(route)) {
        const [file, type] = assets.get(route)
        return send(200, readFileSync(new URL('../web/' + file, import.meta.url)), type)
      }
      if (req.headers.authorization !== 'Bearer ' + token)
        return send(403, { error: 'Reopen the URL printed by RelayMemo.' })
      if (req.method === 'GET' && route === '/api/backup') {
        const dir = mkdtempSync(join(tmpdir(), 'relaymemo-export-'))
        try {
          const path = backup(db, join(dir, 'library.sqlite'))
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Cache-Control': 'no-store',
            'Content-Disposition': 'attachment; filename="relaymemo-backup.sqlite"',
          })
          await pipeline(createReadStream(path), res)
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
        return
      }
      if (req.method === 'GET' && route === '/api/turn') {
        const row = db
          .prepare('SELECT * FROM archive WHERE id=?')
          .get(url.searchParams.get('id') || '')
        return row ? send(200, row) : send(404, { error: 'Archived turn not found.' })
      }
      if (req.method === 'GET' && (route === '/api/list' || route === '/api/archive')) {
        const params = url.searchParams,
          selected = params.get('project') || ''
        const offset = Math.max(0, Number.parseInt(params.get('offset'), 10) || 0)
        const rows = (route === '/api/archive' ? archived : list)(db, {
          project: selected,
          q: params.get('q') || '',
          source: params.get('source') || '',
          limit: 51,
          offset,
        })
        const projects = db
          .prepare(
            'SELECT project FROM memories UNION SELECT project FROM archive ORDER BY project',
          )
          .all()
          .map((v) => v.project)
        return send(200, {
          rows: rows.slice(0, 50),
          more: rows.length > 50,
          projects: [...new Set([project, '@shared', ...projects])],
          current: project,
          paused: paused(db, project),
        })
      }
      if (req.method !== 'POST' || !['/api/save', '/api/change', '/api/pause'].includes(route))
        return send(404, { error: 'Unknown operation' })
      if (!req.headers['content-type']?.startsWith('application/json'))
        return send(415, { error: 'JSON required' })
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 50000) return send(413, { error: 'Too large' })
        chunks.push(chunk)
      }
      const p = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (route === '/api/pause') {
        if (typeof p.on !== 'boolean') throw Error('Invalid pause state')
        pause(db, project, p.on)
      }
      if (route === '/api/save') {
        if (
          typeof p.title !== 'string' ||
          !p.title.trim() ||
          p.title.length > 200 ||
          typeof p.body !== 'string' ||
          p.body.length > 8000
        )
          throw Error('Invalid title or body.')
        save(db, {
          project: p.shared ? '@shared' : project,
          source: 'manual',
          title: p.title.trim(),
          body: p.body,
        })
      }
      if (route === '/api/change') change(db, p.id, p.revision, p)
      send(200, { ok: true })
    } catch (e) {
      if (res.headersSent || res.destroyed) return
      send(/changed|no longer exists/.test(e.message) ? 409 : 400, { error: e.message })
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const url = 'http://127.0.0.1:' + server.address().port + '/#' + token
      if (open) {
        const command =
          process.platform === 'darwin'
            ? 'open'
            : process.platform === 'win32'
              ? 'rundll32'
              : 'xdg-open'
        const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
        const child = spawn(command, args, { detached: true, stdio: 'ignore' })
        child.on('error', () => {})
        child.unref()
      }
      resolve({ url, server })
    })
  })
}
