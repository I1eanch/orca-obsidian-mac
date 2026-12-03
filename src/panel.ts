// Панель Obsidian для Orca (macOS): хранилища, дерево заметок, поиск, граф и просмотр заметки.
// Файлы читает воркер (src/worker.ts); здесь только интерфейс. Список хранилищ — в storage:own.
import { addVault, emptyState, removeVault, selectVault, type Vault, type VaultState } from './vaults.ts'
import type { Entry } from './tree.ts'
import type { GraphData } from './links.ts'
import { layout } from './graph.ts'
import { parseBlocks, parseInline, type Block, type Inline } from './markdown.ts'
import { cycleLang, setLang, t, type Key } from './i18n.ts'
import { highlight } from './highlight.ts'

type Orca = {
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  plugin: { request(name: string, input: unknown): Promise<unknown> }
}
type Tab = 'notes' | 'search' | 'graph'
type Opened = { root: string; entry: Entry }
type Links = { outgoing: Entry[]; backlinks: Entry[]; missing: string[] }

const orca = (window as unknown as { orca: Orca }).orca
const request = <T>(name: string, input: unknown): Promise<T> => orca.plugin.request(name, input) as Promise<T>
const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

const STATE_KEY = 'vaultState'
const LANG_KEY = 'lang'
const NS = 'http://www.w3.org/2000/svg'
// Цвета групп графа (группа — папка верхнего уровня).
const PALETTE = ['#7c5cff', '#2fb5a3', '#f0a020', '#ef6f8a', '#3b9eff', '#84cc16', '#c084fc', '#f97316']
const LABEL_MAX = 28

const shell = byId<HTMLElement>('shell')
const status = byId<HTMLParagraphElement>('status')
const vaultBar = byId<HTMLDivElement>('vault-bar')
const vaultSelect = byId<HTMLSelectElement>('vault-select')
const confirmBox = byId<HTMLDivElement>('vault-confirm')
const empty = byId<HTMLElement>('empty')
const browser = byId<HTMLElement>('browser')
const tree = byId<HTMLUListElement>('tree')
const panePath = byId<HTMLSpanElement>('notes-path')
const searchInput = byId<HTMLInputElement>('search-input')
const searchResults = byId<HTMLUListElement>('search-results')
const graphSvg = document.getElementById('graph') as unknown as SVGSVGElement
const graphHint = byId<HTMLParagraphElement>('graph-hint')
const viewer = byId<HTMLElement>('viewer')
const viewerBack = byId<HTMLButtonElement>('viewer-back')
const viewerTitle = byId<HTMLHeadingElement>('viewer-title')
const viewerPath = byId<HTMLParagraphElement>('viewer-path')
const viewerBody = byId<HTMLElement>('viewer-body')
const viewerOpen = byId<HTMLButtonElement>('viewer-open')
const linksOut = byId<HTMLDetailsElement>('links-out')
const linksIn = byId<HTMLDetailsElement>('links-in')
const menu = byId<HTMLDivElement>('ctx')
const help = byId<HTMLElement>('help')

let state: VaultState = emptyState
let tab: Tab = 'notes'
let graphScope: 'local' | 'global' = 'local'
let viewing: Opened | null = null
const history: Opened[] = []
// Раскрытые папки: при перерисовке дерева они остаются раскрытыми.
const expanded = new Set<string>()
// Папка, выбранная в дереве: туда создаются новые заметки и папки. null — корень хранилища.
let selectedDir: string | null = null
let creating: { dir: string; kind: 'folder' | 'note' } | null = null
// Ответы воркера приходят асинхронно: рисуем только ответ на последний запрос.
let treeToken = 0
let graphToken = 0
let linksToken = 0
let searchToken = 0

// Lucide (ISC). Строим через DOM API: в разметку не попадает пользовательский текст.
const FOLDER = ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z']
const FILE_TEXT = ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4', 'M10 9H8', 'M16 13H8', 'M16 17H8']
const FILE_DASHED = ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4']

function svgIcon(paths: string[], className: string): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', className)
  for (const d of paths) {
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

function say(message: string): void {
  status.textContent = message
}

// Код отказа воркера (conflict, unavailable…); пустая строка, если его нет.
function errorCode(error: unknown): string {
  return error instanceof Object && 'code' in error && typeof error.code === 'string' ? error.code : ''
}

function currentVault(): Vault | undefined {
  return state.vaults.find((v) => v.path === state.current)
}

const stripMd = (name: string): string => name.replace(/\.md$/i, '')
const fileName = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

// Путь папки внутри хранилища: «Projects/2026» для /…/Vault/Projects/2026/note.md.
function folderOf(root: string, path: string): string {
  const rel = path.startsWith(root) ? path.slice(root.length).replace(/^[\\/]+/, '') : path
  const cut = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\'))
  return cut > 0 ? rel.slice(0, cut) : ''
}

// ── Хранилища ──────────────────────────────────────────────────────────────

async function save(next: VaultState): Promise<void> {
  const switched = next.current !== state.current
  state = next
  await orca.storage.set(STATE_KEY, next)
  if (switched) {
    clearImages()
    selectedDir = null
    creating = null
    closeViewer()
  }
  render()
}

function render(): void {
  const current = currentVault()
  vaultBar.hidden = state.vaults.length === 0
  empty.hidden = state.vaults.length > 0
  browser.hidden = !current
  confirmBox.hidden = true
  vaultSelect.replaceChildren(
    ...state.vaults.map((v) => {
      const option = new Option(v.name, v.path, false, v.path === state.current)
      option.title = v.path
      return option
    })
  )
  updatePanePath()
  showTab(tab)
  void renderTree()
}

vaultSelect.addEventListener('change', () => void save(selectVault(state, vaultSelect.value)))

byId('vault-remove').addEventListener('click', () => {
  const current = currentVault()
  if (!current) return
  byId('confirm-text').textContent = t('confirm_remove', { name: current.name })
  confirmBox.hidden = false
})
byId('confirm-no').addEventListener('click', () => {
  confirmBox.hidden = true
})
byId('confirm-yes').addEventListener('click', () => {
  const current = currentVault()
  if (current) void save(removeVault(state, current.path))
})

// Выбор папки через системный диалог macOS (его открывает воркер).
async function pickFolder(button: HTMLButtonElement): Promise<void> {
  button.disabled = true
  try {
    const { path } = await request<{ path: string | null }>('vault.pickFolder', {})
    if (!path) return
    const result = addVault(state, path)
    if (result.ok) await save({ ...result.state, current: path })
    else if (result.reason === 'duplicate') {
      say(t('duplicate'))
      await save(selectVault(state, path))
    }
  } catch {
    say(t('pick_failed'))
  } finally {
    button.disabled = false
  }
}
for (const id of ['vault-add', 'pick-folder']) {
  const button = byId<HTMLButtonElement>(id)
  button.addEventListener('click', () => void pickFolder(button))
}

// ── Вкладки ────────────────────────────────────────────────────────────────

function showTab(name: Tab): void {
  tab = name
  for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-tab]')) {
    seg.setAttribute('aria-selected', String(seg.dataset.tab === name))
  }
  for (const pane of ['notes', 'search', 'graph']) byId(`tab-${pane}`).hidden = pane !== name
  if (name === 'graph') void renderGraph()
}

for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-tab]')) {
  seg.addEventListener('click', () => showTab(seg.dataset.tab as Tab))
}

// ── Дерево ─────────────────────────────────────────────────────────────────

function updatePanePath(): void {
  const current = currentVault()
  if (!current) return
  const dir = selectedDir ?? current.path
  const rel = dir === current.path ? '' : dir.slice(current.path.length).replace(/^[\\/]+/, '')
  panePath.textContent = rel ? `${current.name} / ${rel.split(/[\\/]/).join(' / ')}` : current.name
  panePath.title = dir
}

async function renderTree(): Promise<void> {
  const current = currentVault()
  const token = ++treeToken
  if (!current) {
    tree.replaceChildren()
    return
  }
  try {
    const items = await buildLevel(current.path, current.path)
    if (token !== treeToken) return
    tree.replaceChildren(...items)
    markCurrent()
  } catch {
    if (token !== treeToken) return
    tree.replaceChildren()
    say(t('cannot_read_vault'))
  }
}

async function buildLevel(root: string, dir: string): Promise<HTMLLIElement[]> {
  const items: HTMLLIElement[] = []
  if (creating?.dir === dir) items.push(newItemRow(root, dir, creating.kind))
  const entries = await request<Entry[]>('vault.list', { root, dir })
  for (const entry of entries) items.push(entry.dir ? await folderItem(root, entry) : noteRow(root, entry))
  return items
}

async function fillChildren(li: HTMLLIElement, root: string, dir: string): Promise<void> {
  try {
    const ul = document.createElement('ul')
    ul.setAttribute('role', 'group')
    ul.append(...(await buildLevel(root, dir)))
    li.querySelector(':scope > ul')?.remove()
    li.append(ul)
    markCurrent()
  } catch {
    say(t('cannot_open_folder'))
  }
}

async function folderItem(root: string, entry: Entry): Promise<HTMLLIElement> {
  const li = document.createElement('li')
  li.dataset.path = entry.path
  li.dataset.kind = 'folder'
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'node folder'
  row.setAttribute('role', 'treeitem')
  row.title = entry.path
  const chev = document.createElement('span')
  chev.className = 'chev'
  const label = document.createElement('span')
  label.className = 'label'
  label.textContent = entry.name
  row.append(chev, svgIcon(FOLDER, 'ico'), label)
  li.append(row)
  const isOpen = expanded.has(entry.path)
  row.setAttribute('aria-expanded', String(isOpen))
  // Раскрываем и сворачиваем на месте, не перерисовывая всё дерево.
  row.addEventListener('click', () => {
    selectedDir = entry.path
    updatePanePath()
    if (expanded.has(entry.path)) {
      expanded.delete(entry.path)
      row.setAttribute('aria-expanded', 'false')
      li.querySelector(':scope > ul')?.remove()
    } else {
      expanded.add(entry.path)
      row.setAttribute('aria-expanded', 'true')
      void fillChildren(li, root, entry.path)
    }
  })
  if (isOpen) await fillChildren(li, root, entry.path)
  return li
}

// Строка заметки: в дереве, в поиске и в списках ссылок. meta — папка, если нужна подсказка.
function noteRow(root: string, entry: Entry, meta = ''): HTMLLIElement {
  const li = document.createElement('li')
  li.dataset.path = entry.path
  li.dataset.kind = 'note'
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'node note'
  row.dataset.path = entry.path
  row.title = entry.path
  const spacer = document.createElement('span')
  spacer.className = 'chev-spacer'
  const label = document.createElement('span')
  label.className = 'label'
  label.textContent = stripMd(entry.name)
  row.append(spacer, svgIcon(FILE_TEXT, 'ico'), label)
  if (meta) {
    const hint = document.createElement('span')
    hint.className = 'meta'
    hint.textContent = meta
    row.append(hint)
  }
  row.addEventListener('click', () => void openNote(root, entry))
  li.append(row)
  return li
}

function infoRow(text: string): HTMLLIElement {
  const li = document.createElement('li')
  li.className = 'no-results'
  li.textContent = text
  return li
}

// Подсветка открытой заметки во всех списках.
function markCurrent(): void {
  for (const row of document.querySelectorAll<HTMLElement>('.node[data-path]')) {
    row.setAttribute('aria-current', String(row.dataset.path === viewing?.entry.path))
  }
}

// ── Создание заметок и папок ───────────────────────────────────────────────

function newItemRow(root: string, dir: string, kind: 'folder' | 'note'): HTMLLIElement {
  const li = document.createElement('li')
  const row = document.createElement('div')
  row.className = `node new ${kind}`
  const spacer = document.createElement('span')
  spacer.className = 'chev-spacer'
  const field = document.createElement('input')
  field.type = 'text'
  field.className = 'new-input'
  field.placeholder = t(kind === 'folder' ? 'folder_placeholder' : 'note_placeholder')
  field.setAttribute('aria-label', field.placeholder)
  const cancel = () => {
    creating = null
    void renderTree()
  }
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void commitCreate(root, dir, field.value)
    } else if (event.key === 'Escape') cancel()
  })
  field.addEventListener('blur', () => {
    if (!field.value.trim()) cancel()
  })
  row.append(spacer, svgIcon(kind === 'folder' ? FOLDER : FILE_DASHED, 'ico'), field)
  li.append(row)
  return li
}

async function startCreate(kind: 'folder' | 'note', dir: string): Promise<void> {
  const current = currentVault()
  if (!current) return
  creating = { dir, kind }
  if (dir !== current.path) expanded.add(dir)
  showTab('notes')
  await renderTree()
  tree.querySelector<HTMLInputElement>('.new-input')?.focus()
}

async function commitCreate(root: string, dir: string, name: string): Promise<void> {
  const kind = creating?.kind
  if (!kind) return
  const trimmed = name.trim()
  if (!trimmed) {
    say(t('enter_name'))
    return
  }
  try {
    const { path } = await request<{ path: string }>('vault.create', { root, dir, kind, name: trimmed })
    creating = null
    say(t(kind === 'folder' ? 'folder_created' : 'note_created'))
    if (kind === 'folder') selectedDir = path
    updatePanePath()
    await renderTree()
    if (kind === 'note') await openNote(root, { name: fileName(path), path, dir: false })
  } catch (error) {
    say(t(errorCode(error) === 'conflict' ? 'err_exists' : 'err_create'))
  }
}

byId('new-note').addEventListener('click', () => void startCreate('note', selectedDir ?? currentVault()?.path ?? ''))
byId('new-folder').addEventListener('click', () => void startCreate('folder', selectedDir ?? currentVault()?.path ?? ''))
byId('refresh').addEventListener('click', () => void renderTree())

// Правый клик: папка — она сама, заметка — её папка, пустое место — корень хранилища.
let menuDir: string | null = null
let menuItem: string | null = null
tree.addEventListener('contextmenu', (event) => {
  const current = currentVault()
  if (!current) return
  event.preventDefault()
  const target = (event.target as HTMLElement).closest<HTMLLIElement>('li[data-path]')
  const folder = target?.dataset.kind === 'folder' ? target : target?.parentElement?.closest<HTMLLIElement>('li[data-kind="folder"]')
  menuDir = folder?.dataset.path ?? current.path
  menuItem = target?.dataset.path ?? current.path
  menu.hidden = false
  // Меню не должно уходить за край панели.
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 4)}px`
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 4)}px`
})

for (const item of menu.querySelectorAll<HTMLButtonElement>('button')) {
  item.addEventListener('click', () => {
    menu.hidden = true
    const current = currentVault()
    if (!current || !menuDir || !menuItem) return
    if (item.dataset.kind === 'reveal') void reveal(current.path, menuItem)
    else {
      selectedDir = menuDir === current.path ? null : menuDir
      updatePanePath()
      void startCreate(item.dataset.kind === 'folder' ? 'folder' : 'note', menuDir)
    }
  })
}
document.addEventListener('click', (event) => {
  if (!menu.contains(event.target as Node)) menu.hidden = true
})

// ── Поиск ──────────────────────────────────────────────────────────────────

let searchTimer = 0
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => void runSearch(), 250)
})

async function runSearch(): Promise<void> {
  const current = currentVault()
  const query = searchInput.value.trim()
  const token = ++searchToken
  if (!current || !query) {
    searchResults.replaceChildren()
    return
  }
  const { results } = await request<{ results: Entry[] }>('vault.search', { root: current.path, query })
  if (token !== searchToken) return
  searchResults.replaceChildren(
    ...(results.length ? results.map((r) => noteRow(current.path, r, folderOf(current.path, r.path))) : [infoRow(t('no_results'))])
  )
  markCurrent()
}

// ── Граф ───────────────────────────────────────────────────────────────────

function groupColor(group: string): string {
  let hash = 0
  for (const ch of group) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  return PALETTE[hash % PALETTE.length]
}

for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-scope]')) {
  seg.addEventListener('click', () => {
    graphScope = seg.dataset.scope === 'global' ? 'global' : 'local'
    void renderGraph()
  })
}

async function renderGraph(): Promise<void> {
  const token = ++graphToken
  for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-scope]')) {
    seg.setAttribute('aria-checked', String(seg.dataset.scope === graphScope))
  }
  const current = currentVault()
  const focus = graphScope === 'local' ? (viewing?.entry.path ?? null) : null
  if (!current || (graphScope === 'local' && !focus)) {
    graphSvg.replaceChildren()
    graphSvg.style.display = 'none'
    graphHint.textContent = current ? t('graph_pick_note') : ''
    return
  }
  graphSvg.style.display = ''
  const data = await request<GraphData>('vault.graph', { root: current.path, focus })
  if (token !== graphToken || tab !== 'graph') return
  drawGraph(current.path, data)
  const shown = String(data.focus === null ? data.nodes.length : data.nodes.length - 1)
  graphHint.textContent =
    data.edges.length === 0
      ? t('graph_empty')
      : data.focus === null
        ? t('graph_global_hint', { shown, total: String(data.total) })
        : t('graph_local_hint', { shown })
}

function drawGraph(root: string, data: GraphData): void {
  const width = Math.max(200, Math.round(graphSvg.getBoundingClientRect().width) || 300)
  const height = Math.round(Math.min(560, Math.max(260, width * 0.95)))
  graphSvg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  graphSvg.style.height = `${height}px`
  const pos = layout(data.nodes.length, data.edges, { width, height, focus: data.focus, margin: 20 })

  const neighbors = data.nodes.map(() => new Set<number>())
  for (const [a, b] of data.edges) {
    neighbors[a].add(b)
    neighbors[b].add(a)
  }
  const radius = data.nodes.map((n, i) => (i === data.focus ? 7 : 2.5 + Math.min(3.5, Math.sqrt(n.degree) / 2)))
  const labels = data.nodes.map((n) => (n.name.length > LABEL_MAX ? `${n.name.slice(0, LABEL_MAX - 1)}…` : n.name))
  // Половина ширины подписи; центр подписи сдвигается внутрь рамки, чтобы текст не обрезался у краёв.
  const halfWidth = labels.map((text) => (text.length * 6.2) / 2 + 2)
  const labelX = pos.map((p, i) => Math.min(Math.max(p.x, halfWidth[i]), width - halfWidth[i]))
  // Постоянные подписи: текущая заметка, затем самые связанные узлы — пока подписи не налезают
  // друг на друга (кириллица ~6,2 px на символ при шрифте 10 px). Остальные — при наведении.
  const shown = new Set<number>()
  const boxes: { x1: number; y1: number; x2: number; y2: number }[] = []
  const limit = data.nodes.length <= 12 ? data.nodes.length : 8
  const order = data.nodes
    .map((_, i) => i)
    .sort((a, b) => (a === data.focus ? -1 : b === data.focus ? 1 : data.nodes[b].degree - data.nodes[a].degree))
  for (const i of order) {
    if (shown.size >= limit) break
    const y = pos[i].y - radius[i] - 4
    const box = { x1: labelX[i] - halfWidth[i], y1: y - 12, x2: labelX[i] + halfWidth[i], y2: y + 3 }
    if (boxes.some((b) => b.x1 < box.x2 && box.x1 < b.x2 && b.y1 < box.y2 && box.y1 < b.y2)) continue
    boxes.push(box)
    shown.add(i)
  }

  const edgeEls = data.edges.map(([a, b]) => {
    const line = document.createElementNS(NS, 'line')
    line.setAttribute('x1', pos[a].x.toFixed(1))
    line.setAttribute('y1', pos[a].y.toFixed(1))
    line.setAttribute('x2', pos[b].x.toFixed(1))
    line.setAttribute('y2', pos[b].y.toFixed(1))
    line.setAttribute('class', 'graph-edge')
    return line
  })
  const nodeEls = data.nodes.map((node, i) => {
    const g = document.createElementNS(NS, 'g')
    const show = shown.has(i)
    g.setAttribute('class', `graph-node${i === data.focus ? ' focus' : ''}${show ? ' show' : ''}`)
    const r = radius[i]
    const dot = document.createElementNS(NS, 'circle')
    dot.setAttribute('cx', pos[i].x.toFixed(1))
    dot.setAttribute('cy', pos[i].y.toFixed(1))
    dot.setAttribute('r', r.toFixed(1))
    dot.setAttribute('fill', i === data.focus ? 'var(--accent)' : groupColor(node.group))
    const label = document.createElementNS(NS, 'text')
    label.setAttribute('x', labelX[i].toFixed(1))
    label.setAttribute('y', (pos[i].y - r - 4).toFixed(1))
    label.setAttribute('text-anchor', 'middle')
    label.textContent = labels[i]
    // Невидимая мишень: по маленькому кружку легко промахнуться.
    const hit = document.createElementNS(NS, 'circle')
    hit.setAttribute('cx', pos[i].x.toFixed(1))
    hit.setAttribute('cy', pos[i].y.toFixed(1))
    hit.setAttribute('r', Math.max(8, r + 3).toFixed(1))
    hit.setAttribute('class', 'hit')
    g.append(hit, dot, label)
    g.addEventListener('click', () => void openNote(root, { name: node.name, path: node.path, dir: false }))
    // Наведение: узел, его соседи и их связи ярче, остальное приглушено.
    g.addEventListener('mouseenter', () => {
      graphSvg.classList.add('hovering')
      g.classList.add('hi')
      // Подписи соседей — только если их немного; у хаба они слились бы в кашу.
      const labelNeighbors = neighbors[i].size <= 15
      for (const n of neighbors[i]) nodeEls[n].classList.add('hi', ...(labelNeighbors ? ['hi-label'] : []))
      data.edges.forEach(([a, b], e) => edgeEls[e].classList.toggle('hi', a === i || b === i))
    })
    g.addEventListener('mouseleave', () => {
      graphSvg.classList.remove('hovering')
      for (const el of nodeEls) el.classList.remove('hi', 'hi-label')
    })
    return g
  })
  // Узлы с постоянными подписями — последними, чтобы их подписи были поверх других кружков.
  const layered = [...nodeEls.filter((_, i) => !shown.has(i)), ...nodeEls.filter((_, i) => shown.has(i))]
  graphSvg.replaceChildren(...edgeEls, ...layered)
}

// Ширина панели изменилась — граф раскладываем заново под новый размер.
let graphWidth = 0
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width)
  if (width === graphWidth) return
  graphWidth = width
  if (tab === 'graph') void renderGraph()
}).observe(browser)

// ── Заметка ────────────────────────────────────────────────────────────────

async function openNote(root: string, entry: Entry, push = true): Promise<void> {
  let text: string
  try {
    ;({ text } = await request<{ text: string }>('vault.read', { root, path: entry.path }))
  } catch {
    say(t('err_note'))
    return
  }
  if (push && viewing && viewing.entry.path !== entry.path) history.push(viewing)
  viewing = { root, entry }
  say('')
  shell.classList.add('has-note')
  viewer.hidden = false
  viewerBack.disabled = history.length === 0
  viewerTitle.textContent = stripMd(entry.name)
  viewerTitle.title = entry.path
  viewerPath.textContent = folderOf(root, entry.path).split(/[\\/]/).join(' / ')
  viewerBody.replaceChildren(...renderBlocks(parseBlocks(text)))
  markCurrent()
  void renderLinks()
  if (tab === 'graph' && graphScope === 'local') void renderGraph()
  const top = viewer.getBoundingClientRect().top
  if (top < 0 || top > window.innerHeight - 120) viewer.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

function closeViewer(): void {
  viewing = null
  history.length = 0
  viewer.hidden = true
  shell.classList.remove('has-note')
  markCurrent()
}

function goBack(): void {
  const previous = history.pop()
  if (previous) void openNote(previous.root, previous.entry, false)
}
viewerBack.addEventListener('click', goBack)

viewerOpen.addEventListener('click', () => {
  if (!viewing) return
  request('vault.openInOrca', { root: viewing.root, path: viewing.entry.path }).catch((error: unknown) => {
    say(t(errorCode(error) === 'unavailable' ? 'open_need_workspace' : 'open_failed'))
  })
})

async function reveal(root: string, path: string): Promise<void> {
  try {
    await request('vault.reveal', { root, path })
  } catch {
    say(t('reveal_failed'))
  }
}
byId('viewer-reveal').addEventListener('click', () => {
  if (viewing) void reveal(viewing.root, viewing.entry.path)
})

async function renderLinks(): Promise<void> {
  const opened = viewing
  if (!opened) return
  const token = ++linksToken
  const links = await request<Links>('vault.links', { root: opened.root, path: opened.entry.path })
  if (token !== linksToken) return
  const missing = links.missing.map((name) => {
    const li = infoRow('')
    li.className = ''
    const row = document.createElement('div')
    row.className = 'node note missing-link'
    row.title = t('link_missing')
    const spacer = document.createElement('span')
    spacer.className = 'chev-spacer'
    const label = document.createElement('span')
    label.className = 'label'
    label.textContent = name
    row.append(spacer, svgIcon(FILE_DASHED, 'ico'), label)
    li.append(row)
    return li
  })
  fillLinks(linksOut, [...links.outgoing.map((e) => noteRow(opened.root, e)), ...missing])
  fillLinks(linksIn, links.backlinks.map((e) => noteRow(opened.root, e, folderOf(opened.root, e.path))))
  markCurrent()
}

function fillLinks(details: HTMLDetailsElement, rows: HTMLLIElement[]): void {
  details.querySelector('.count')!.textContent = String(rows.length)
  details.querySelector('ul')!.replaceChildren(...(rows.length ? rows : [infoRow(t('no_links'))]))
}

// [[ссылка]] открывает заметку из того же хранилища.
async function openLink(name: string): Promise<void> {
  if (!viewing) return
  const root = viewing.root
  const { path } = await request<{ path: string | null }>('vault.findNote', { root, name })
  if (path) await openNote(root, { name: fileName(path), path, dir: false })
  else say(t('link_not_found', { name }))
}

function renderBlocks(blocks: Block[]): HTMLElement[] {
  return blocks.map((block) => {
    if (block.kind === 'heading') {
      const h = document.createElement(`h${Math.min(block.level, 6)}`)
      h.append(...renderInline(block.text))
      return h
    }
    if (block.kind === 'list') {
      const ul = document.createElement('ul')
      for (const item of block.items) {
        const li = document.createElement('li')
        if (item.checked !== null) {
          // Чекбокс — настоящий, но только для чтения.
          li.classList.add('task')
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.checked = item.checked
          box.disabled = true
          li.append(box)
        }
        li.append(...renderInline(item.text))
        ul.append(li)
      }
      return ul
    }
    if (block.kind === 'code') {
      const pre = document.createElement('pre')
      for (const token of highlight(block.text, block.lang)) {
        if (token.kind === 'plain') {
          pre.append(token.text)
          continue
        }
        const span = document.createElement('span')
        span.className = `tok-${token.kind}`
        span.textContent = token.text
        pre.append(span)
      }
      return pre
    }
    if (block.kind === 'table') {
      const table = document.createElement('table')
      const head = table.createTHead().insertRow()
      for (const cell of block.header) head.append(cellWith('th', cell))
      const body = table.createTBody()
      for (const row of block.rows) {
        const tr = body.insertRow()
        for (const cell of row) tr.append(cellWith('td', cell))
      }
      return table
    }
    if (block.kind === 'quote') {
      const quote = document.createElement('blockquote')
      if (block.callout) {
        quote.className = `callout callout-${block.callout}`
        const title = document.createElement('p')
        title.className = 'callout-title'
        title.append(...renderInline(block.title))
        quote.append(title)
      }
      if (block.text) {
        const body = document.createElement('p')
        body.append(...renderInline(block.text))
        quote.append(body)
      }
      return quote
    }
    const p = document.createElement('p')
    p.append(...renderInline(block.text))
    return p
  })
}

function cellWith(tag: 'th' | 'td', text: string): HTMLTableCellElement {
  const cell = document.createElement(tag)
  cell.append(...renderInline(text))
  return cell
}

function renderInline(text: string): Node[] {
  return parseInline(text).map((part: Inline) => {
    if (part.kind === 'text') return document.createTextNode(part.text)
    if (part.kind === 'image') return imageNode(part)
    const tag = part.kind === 'strong' ? 'strong' : part.kind === 'em' ? 'em' : part.kind === 'code' ? 'code' : 'span'
    const el = document.createElement(tag)
    el.textContent = part.text
    if (part.kind === 'wiki') {
      // [[заметка|подпись]] показывает подпись; [[заметка#раздел]] открывает заметку.
      const [target, alias] = part.text.split('|')
      const name = target.split('#')[0].trim()
      el.className = 'wiki'
      el.textContent = (alias ?? target).trim()
      el.title = name
      el.addEventListener('click', () => void openLink(name))
    }
    if (part.kind === 'link') {
      // Внутренняя ссылка [текст](Папка/Заметка.md) открывает заметку; внешнюю показываем текстом с адресом.
      el.className = 'mdlink'
      el.title = part.href
      if (!/^[a-z][a-z0-9+.-]*:/i.test(part.href)) {
        let target = part.href.split('#')[0]
        try {
          target = decodeURIComponent(target)
        } catch (error) {
          // Битый %-код: ищем по адресу как он есть.
          if (!(error instanceof URIError)) throw error
        }
        el.classList.add('wiki')
        el.addEventListener('click', () => void openLink(target))
      }
    }
    if (part.kind === 'tag') {
      el.className = 'tag'
      el.addEventListener('click', () => {
        showTab('search')
        searchInput.value = part.text
        void runSearch()
      })
    }
    return el
  })
}

// ── Картинки ───────────────────────────────────────────────────────────────

type ImagePart = Extract<Inline, { kind: 'image' }>
// Загруженные картинки текущего хранилища: ключ — папка заметки и ссылка, значение — blob: URL.
const images = new Map<string, Promise<string | null>>()

function clearImages(): void {
  for (const url of images.values()) void url.then((u) => u && URL.revokeObjectURL(u))
  images.clear()
}

// Воркер отдаёт файл частями по ~600 КБ (ответ ограничен 1 МиБ); собираем их в Blob.
async function fetchImage(root: string, note: string, part: ImagePart): Promise<string | null> {
  const info = await request<{ path: string | null; mime?: string }>('vault.image', { root, note, src: part.src, wiki: part.wiki })
  if (!info.path) return null
  const chunks: Uint8Array<ArrayBuffer>[] = []
  for (let offset: number | null = 0; offset !== null; ) {
    const chunk: { data: string; next: number | null } = await request('vault.imageChunk', { root, path: info.path, offset })
    chunks.push(Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0)))
    offset = chunk.next
  }
  return URL.createObjectURL(new Blob(chunks, { type: info.mime }))
}

function imageNode(part: ImagePart): HTMLElement {
  const missing = () => {
    const span = document.createElement('span')
    span.className = 'img-missing'
    span.textContent = t('img_missing', { name: part.alt || part.src })
    return span
  }
  // Внешние адреса панель загрузить не может: сеть плагина закрыта. Показываем ссылкой.
  if (/^[a-z][a-z0-9+.-]*:/i.test(part.src)) {
    const span = document.createElement('span')
    span.className = 'mdlink'
    span.title = part.src
    span.textContent = part.alt || part.src
    return span
  }
  if (!viewing) return missing()
  const { root, entry } = viewing
  const key = `${root}\n${folderOf(root, entry.path)}\n${part.wiki}\n${part.src}`
  let url = images.get(key)
  if (!url) {
    url = fetchImage(root, entry.path, part).catch(() => null)
    images.set(key, url)
  }
  const img = document.createElement('img')
  img.className = 'embed'
  img.alt = part.alt
  img.title = part.src
  if (part.width) img.style.width = `${part.width}px`
  void url.then((src) => {
    if (src) img.src = src
    else img.replaceWith(missing())
  })
  return img
}

// ── Справка, клавиши, язык ─────────────────────────────────────────────────

function toggleHelp(): void {
  help.hidden = !help.hidden
}
byId('help-open').addEventListener('click', toggleHelp)
byId('help-close').addEventListener('click', toggleHelp)
help.addEventListener('click', (event) => {
  if (event.target === help) toggleHelp()
})

document.addEventListener('keydown', (event) => {
  const mod = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()
  if (mod && key === 'f' && currentVault()) {
    event.preventDefault()
    showTab('search')
    searchInput.focus()
    searchInput.select()
  } else if ((mod && event.key === '[') || (event.altKey && event.key === 'ArrowLeft')) {
    if (history.length === 0) return
    event.preventDefault()
    goBack()
  } else if (event.ctrlKey && key === 'h') {
    event.preventDefault()
    toggleHelp()
  } else if (event.key === 'F2') {
    event.preventDefault()
    void orca.storage.set(LANG_KEY, cycleLang())
    refreshText()
  } else if (event.key === 'Escape') {
    menu.hidden = true
    help.hidden = true
    confirmBox.hidden = true
  }
})

function applyLocale(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n as Key)
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle as Key)
  for (const el of document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder as Key)
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria as Key))
}

// После смены языка заново рисуем всё, где есть текст.
function refreshText(): void {
  applyLocale()
  say('')
  render()
  if (viewing) void renderLinks()
}

void (async () => {
  const lang = await orca.storage.get(LANG_KEY)
  if (typeof lang === 'string') setLang(lang)
  const saved = (await orca.storage.get(STATE_KEY)) as VaultState | null
  if (saved) state = saved
  applyLocale()
  render()
})()
