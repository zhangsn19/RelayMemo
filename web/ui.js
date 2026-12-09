const $ = (id) => document.getElementById(id)
const token = location.hash.slice(1) || sessionStorage.getItem('relaymemo-token')
if (token) sessionStorage.setItem('relaymemo-token', token)
history.replaceState(null, '', location.pathname)
let view = 'list'
let active,
  paused = false,
  offset = 0,
  version = 0
const clientNames = { codex: 'Codex', cursor: 'Cursor', claude: 'Claude Code', manual: 'Manual' }
const scopeName = (p) => (p === '@shared' ? 'Every workspace' : p)
async function api(path, data) {
  const r = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  })
  const result = await r.json()
  if (!r.ok) throw Error(result.error || 'Request failed')
  return result
}
function element(tag, text, className) {
  const n = document.createElement(tag)
  n.textContent = text
  if (className) n.className = className
  return n
}
function report(err) {
  $('status').textContent = err.message
}
function edit(m) {
  active = m
  $('dialog-title').textContent = m ? 'Edit memory' : 'Add memory'
  $('title').value = m?.title || ''
  $('body').value = m?.body || ''
  $('shared').checked = false
  $('scope-label').hidden = Boolean(m)
  $('remove').hidden = !m
  $('form-error').textContent = ''
  $('editor').showModal()
}
function row(m) {
  const a = element('article', '', 'entry'),
    head = element('div', '', 'entrytop'),
    buttons = element('div', '', 'buttons')
  head.append(element('h3', m.title))
  const pin = element('button', m.pinned ? 'Unpin' : 'Pin')
  pin.setAttribute('aria-pressed', String(Boolean(m.pinned)))
  pin.onclick = async () => {
    try {
      await api('change', { id: m.id, revision: m.revision, pinned: !m.pinned })
      await load()
    } catch (e) {
      report(e)
    }
  }
  const open = element('button', 'View / edit')
  open.onclick = () => edit(m)
  buttons.append(pin, open)
  if (m.evidence) {
    const evidence = element('button', 'Source')
    evidence.onclick = () => showTurn(m.evidence).catch(report)
    buttons.append(evidence)
  }
  head.append(buttons)
  a.append(
    head,
    element(
      'p',
      clientNames[m.source] +
        ' · ' +
        new Date(m.updated).toLocaleString() +
        ' · ' +
        scopeName(m.project),
      'meta',
    ),
    element('p', m.body.length > 230 ? m.body.slice(0, 230) + '…' : m.body, 'preview'),
  )
  return a
}
async function showTurn(id) {
  const t = await api('turn?id=' + encodeURIComponent(id))
  $('turn-meta').textContent =
    clientNames[t.source] +
    ' · ' +
    new Date(t.created).toLocaleString() +
    ' · ' +
    (t.quality === 'legacy' ? 'Legacy excerpt' : 'Captured conversation')
  $('turn-user').textContent = t.prompt ?? 'User message unavailable.'
  $('turn-assistant').textContent = t.answer ?? 'Final reply not received.'
  $('transcript').showModal()
}
function archiveRow(t) {
  const a = element('article', '', 'entry'),
    head = element('div', '', 'entrytop')
  const open = element('button', 'Read turn')
  open.onclick = () => showTurn(t.id).catch(report)
  head.append(element('h3', t.preview), open)
  a.append(
    head,
    element(
      'p',
      [
        clientNames[t.source],
        new Date(t.created).toLocaleString(),
        scopeName(t.project),
        t.quality === 'legacy' ? 'Legacy excerpt' : !t.hasAnswer ? 'Awaiting reply' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      'meta',
    ),
  )
  return a
}
function switchView(next) {
  view = next
  const history = view === 'archive'
  $('archive-view').setAttribute('aria-pressed', String(history))
  $('memories-view').setAttribute('aria-pressed', String(!history))
  $('new').hidden = history
  $('backup').hidden = !history
  document.querySelector('h1').textContent = history ? 'Conversation archive' : 'Memory library'
  $('search').placeholder = history
    ? 'Search messages and replies'
    : 'Find a decision, fact or preference'
  $('entries').replaceChildren()
  $('more').hidden = true
  load().catch(report)
}
$('turn-close').onclick = () => $('transcript').close()
$('memories-view').onclick = () => switchView('list')
$('archive-view').onclick = () => switchView('archive')
$('backup').onclick = async () => {
  try {
    const res = await fetch('/api/backup', { headers: { Authorization: 'Bearer ' + token } })
    if (!res.ok) throw Error('Could not download the backup.')
    const href = URL.createObjectURL(await res.blob()),
      a = document.createElement('a')
    a.href = href
    a.download = 'relaymemo-' + new Date().toISOString().slice(0, 10) + '.sqlite'
    a.click()
    setTimeout(() => URL.revokeObjectURL(href), 60000)
  } catch (e) {
    report(e)
  }
}
async function load(more = false) {
  const ticket = ++version,
    start = more ? offset : 0,
    selected = $('projects').value
  const query = new URLSearchParams({
    q: $('search').value,
    project: selected,
    source: $('sources').value,
    offset: start,
  })
  const result = await api(view + '?' + query)
  if (ticket !== version) return
  if (!more) $('entries').replaceChildren()
  const select = $('projects')
  select.replaceChildren(
    new Option('All workspaces', ''),
    ...result.projects.map((p) => new Option(scopeName(p), p)),
  )
  select.value = selected
  $('workspace-name').textContent =
    'Current workspace · ' + scopeName(result.current).split(/[\\/]/).pop()
  paused = result.paused
  $('capture').textContent = paused ? 'Resume this workspace' : 'Pause this workspace'
  $('capture').title = scopeName(result.current)
  $('entries').append(...result.rows.map(view === 'archive' ? archiveRow : row))
  offset = start + result.rows.length
  $('more').hidden = !result.more
  const noun =
    view === 'archive'
      ? offset === 1
        ? 'archived turn'
        : 'archived turns'
      : offset === 1
        ? 'memory'
        : 'memories'
  $('status').textContent = offset
    ? offset + ' ' + noun + ' shown'
    : $('search').value || selected || $('sources').value
      ? 'No matches.'
      : view === 'archive'
        ? 'No archived turns yet.'
        : 'Decisions, preferences and project facts will appear here.'
}
$('form').onsubmit = async (e) => {
  e.preventDefault()
  try {
    const p = { title: $('title').value, body: $('body').value }
    if (active) await api('change', { ...p, id: active.id, revision: active.revision })
    else await api('save', { ...p, shared: $('shared').checked })
    $('editor').close()
    await load()
  } catch (e) {
    $('form-error').textContent = e.message
  }
}
$('remove').onclick = async () => {
  if (!active || !confirm('Delete this memory from your library?')) return
  try {
    await api('change', { id: active.id, revision: active.revision, remove: true })
    $('editor').close()
    await load()
  } catch (e) {
    $('form-error').textContent = e.message
  }
}
$('new').onclick = () => edit(null)
$('close').onclick = () => $('editor').close()
$('capture').onclick = async () => {
  try {
    await api('pause', { on: !paused })
    await load()
  } catch (e) {
    report(e)
  }
}
for (const id of ['projects', 'sources', 'search'])
  $(id).addEventListener('input', () => load().catch(report))
$('more').onclick = () => load(true).catch(report)
window.addEventListener('focus', () => {
  if (!$('editor').open) load().catch(report)
})
load().catch(report)
