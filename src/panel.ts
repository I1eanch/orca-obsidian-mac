// Панель Obsidian для Orca (macOS): хранилища, дерево заметок, поиск, граф и просмотр заметки.
// Файлы читает воркер (src/worker.ts); здесь только интерфейс. Список хранилищ — в storage:own.
import { addVault, emptyState, removeVault, selectVault, type Vault, type VaultState } from './vaults.ts'
import type { Entry } from './tree.ts'
import { createGraphView, graphColor, graphHint as describeGraph } from './graph-view.ts'
import { headingAnchor, IMAGE_EXT, parseBlocks, parseFrontmatter, parseInline, type Block, type Inline, type ListItem, type Properties } from './markdown.ts'
import { applyLocale, cycleLang, setLang, t, type Key } from './i18n.ts'
import { highlight } from './highlight.ts'
import { createSuggestField } from './suggest-field.ts'
import { DRAWING_PATH, parseExcalidraw } from './excalidraw.ts'
import { renderExcalidraw } from './excalidraw-render.ts'
import type { AgentKind, Events, GraphTabState, HealthIssue, HealthKind, Input, Mention, NoteHit, Output, RequestName, SyncAutomation, SyncStatus } from './protocol.ts'

type Orca = {
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  plugin: {
    request(name: string, input: unknown): Promise<unknown>
    on<K extends keyof Events>(name: K, handler: (payload: Events[K]) => void): void
  }
}
type Tab = 'notes' | 'graph' | 'health'
type Opened = { root: string; entry: Entry }
type RenderContext = {
  root: string
  path: string
  dependencies: Set<string>
  embedded?: boolean
  lineOffset?: () => Promise<number | null>
}

const orca = (window as unknown as { orca: Orca }).orca
const request = <K extends RequestName>(name: K, input: Input<K>): Promise<Output<K>> =>
  orca.plugin.request(name, input) as Promise<Output<K>>
const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

const STATE_KEY = 'vaultState'
const LANG_KEY = 'lang'
const GRAPH_PREFS_KEY = 'graphPreferences'
const NS = 'http://www.w3.org/2000/svg'
const SEARCH_WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
type MatchPattern = RegExp | readonly string[]

const shell = byId<HTMLElement>('shell')
const status = byId<HTMLParagraphElement>('status')
const vaultBar = byId<HTMLDivElement>('vault-bar')
const vaultSelect = byId<HTMLSelectElement>('vault-select')
const confirmBox = byId<HTMLDivElement>('vault-confirm')
const empty = byId<HTMLElement>('empty')
const browser = byId<HTMLElement>('browser')
const tree = byId<HTMLUListElement>('tree')
const panePath = byId<HTMLSpanElement>('notes-path')
const notesToolbar = byId<HTMLDivElement>('notes-toolbar')
const searchInput = byId<HTMLInputElement>('search-input')
const searchResults = byId<HTMLUListElement>('search-results')
const searchCount = byId<HTMLParagraphElement>('search-count')
const searchClear = byId<HTMLButtonElement>('search-clear')
const healthResults = byId<HTMLDivElement>('health-results')
const healthSummary = byId<HTMLSpanElement>('health-summary')
const graphSvg = document.getElementById('graph') as unknown as SVGSVGElement
const graphHint = byId<HTMLParagraphElement>('graph-hint')
const graphDepth = byId<HTMLSelectElement>('graph-depth')
const graphFolder = byId<HTMLSelectElement>('graph-folder')
const graphHubs = byId<HTMLInputElement>('graph-hubs')
const graphColorSelect = byId<HTMLSelectElement>('graph-color')
const graphArrows = byId<HTMLInputElement>('graph-arrows')
const graphUnresolved = byId<HTMLInputElement>('graph-unresolved')
const graphReset = byId<HTMLButtonElement>('graph-reset')
const graphFull = byId<HTMLButtonElement>('graph-full')
const graph = createGraphView({
  svg: graphSvg, legend: byId('graph-legend'), reset: graphReset,
  openNode(path) {
    const root = currentVault()?.path
    if (root) void openNote(root, noteEntry(path))
  },
})
const viewer = byId<HTMLElement>('viewer')
const viewerBack = byId<HTMLButtonElement>('viewer-back')
const viewerTitle = byId<HTMLHeadingElement>('viewer-title')
const viewerPath = byId<HTMLParagraphElement>('viewer-path')
const viewerBody = byId<HTMLElement>('viewer-body')
const viewerProperties = byId<HTMLDivElement>('viewer-properties')
const viewerToc = byId<HTMLDetailsElement>('viewer-toc')
const viewerOpen = byId<HTMLButtonElement>('viewer-open')
const linksOut = byId<HTMLDetailsElement>('links-out')
const linksIn = byId<HTMLDetailsElement>('links-in')
const mentionsPanel = byId<HTMLDetailsElement>('mentions')
const menu = byId<HTMLDivElement>('ctx')
const help = byId<HTMLElement>('help')
const moveDialog = byId<HTMLDialogElement>('move-dialog')
const captureDialog = byId<HTMLDialogElement>('capture-dialog')
const switcherDialog = byId<HTMLDialogElement>('switcher-dialog')
const inboxDialog = byId<HTMLDialogElement>('inbox-dialog')
const syncDialog = byId<HTMLDialogElement>('sync-dialog')
const dialogs = [moveDialog, captureDialog, switcherDialog, inboxDialog, syncDialog]

let state: VaultState = emptyState
let tab: Tab = 'notes'
let graphScope: 'local' | 'global' = 'local'
let viewing: Opened | null = null
let noteText = ''
let noteDependencies = new Set<string>()
const history: Opened[] = []
// Раскрытые папки: при перерисовке дерева они остаются раскрытыми.
const expanded = new Set<string>()
// Папка, выбранная в дереве: туда создаются новые заметки и папки. null — корень хранилища.
let selectedDir: string | null = null
let creating: { dir: string; kind: 'folder' | 'note'; template?: string } | null = null
// Ответы воркера приходят асинхронно: рисуем только ответ на последний запрос.
let treeToken = 0
let graphToken = 0
let linksToken = 0
let searchToken = 0
let noteToken = 0
let refreshToken = 0
let healthToken = 0
let searchHighlight: Set<string> | null = null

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
const noteEntry = (path: string): Entry => ({ name: fileName(path), path, dir: false })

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
  if (switched) {
    clearImages()
    facetRequest = null
    searchFacetData = null
    for (const filter of searchFilters) filter.setOptions([])
    resetSearch()
    syncSearchView()
    tree.scrollTop = 0
    healthResults.replaceChildren()
    healthSummary.textContent = ''
    graphFolder.replaceChildren()
    for (const dialog of dialogs) if (dialog.open) dialog.close()
    menu.hidden = true
    pendingChanges.clear()
    graph.clear()
    closePopover(templatesMenu, newNote)
    closePopover(dailyPopover, dailyOpen)
    setInboxCount(null)
    syncDraftDirty = false
    graphHint.textContent = ''
    expanded.clear()
    selectedDir = null
    creating = null
    closeViewer()
  }
  render()
  await orca.storage.set(STATE_KEY, next)
}

function render(): void {
  const current = currentVault()
  vaultBar.hidden = state.vaults.length === 0
  empty.hidden = state.vaults.length > 0
  browser.hidden = !current
  confirmBox.hidden = true
  for (const id of ['switcher-open', 'capture-open', 'daily-open', 'inbox-open']) byId<HTMLButtonElement>(id).disabled = !current
  vaultSelect.replaceChildren(
    ...state.vaults.map((v) => {
      const option = new Option(v.name, v.path, false, v.path === state.current)
      option.title = v.path
      return option
    })
  )
  updatePanePath()
  showTab(tab)
  void runSearch()
  void renderTree()
  if (current) void refreshInbox(current.path)
  renderSync(current ? syncState(current.path) : undefined)
  if (current) void refreshSync(current.path)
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
    const { path } = await request('vault.pickFolder', {})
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
  if (tab === 'graph' && name !== 'graph') graph.cancelMotion()
  tab = name
  for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-tab]')) {
    seg.setAttribute('aria-selected', String(seg.dataset.tab === name))
  }
  for (const pane of ['notes', 'graph', 'health']) byId(`tab-${pane}`).hidden = pane !== name
  if (name === 'notes') void refreshSearchFacets()
  if (name === 'graph') void renderGraph()
  if (name === 'health') void renderHealth()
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
    const scrollTop = tree.scrollTop
    tree.replaceChildren(...items)
    tree.scrollTop = scrollTop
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
  const entries = await request('vault.list', { root, dir })
  for (const entry of entries) items.push(entry.dir ? await folderItem(root, entry) : noteRow(root, entry))
  return items
}

async function fillChildren(li: HTMLLIElement, root: string, dir: string): Promise<void> {
  try {
    const ul = document.createElement('ul')
    ul.setAttribute('role', 'group')
    const children = await buildLevel(root, dir)
    if (!expanded.has(dir)) return
    ul.append(...children)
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

// Строка заметки: в дереве, поиске, проблемах и списках ссылок.
function noteRow(root: string, entry: Entry, meta = '', support?: { text: string | null; pattern?: MatchPattern; heading?: string }): HTMLLIElement {
  const li = document.createElement('li')
  li.dataset.path = entry.path
  li.dataset.kind = 'note'
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'node note'
  if (support?.text != null) row.classList.add('has-support')
  row.dataset.path = entry.path
  row.title = entry.path
  const spacer = document.createElement('span')
  spacer.className = 'chev-spacer'
  const label = document.createElement('span')
  label.className = 'label'
  markMatches(label, stripMd(entry.name), support?.pattern)
  row.append(spacer, svgIcon(FILE_TEXT, 'ico'))
  if (support?.text != null) {
    const content = document.createElement('span')
    const snippet = document.createElement('span')
    content.className = 'label result-content'
    snippet.className = 'result-snippet'
    markMatches(snippet, support.text, support.pattern)
    content.append(label, snippet)
    row.append(content)
  } else row.append(label)
  if (meta) {
    const hint = document.createElement('span')
    hint.className = 'meta result-meta'
    hint.textContent = meta
    row.append(hint)
  }
  row.addEventListener('click', () => void openNote(root, entry, { heading: support?.heading }))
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

async function startCreate(kind: 'folder' | 'note', dir: string, template?: string): Promise<void> {
  const current = currentVault()
  if (!current) return
  creating = { dir, kind, template }
  if (dir !== current.path) expanded.add(dir)
  showTab('notes')
  await renderTree()
  tree.querySelector<HTMLInputElement>('.new-input')?.focus()
}

async function commitCreate(root: string, dir: string, name: string): Promise<void> {
  const draft = creating
  if (!draft) return
  const { kind, template } = draft
  const trimmed = name.trim()
  if (!trimmed) {
    say(t('enter_name'))
    return
  }
  try {
    const { path } = template
      ? await request('vault.createFromTemplate', { root, dir: dir.slice(root.length).replace(/^[\\/]+/, ''), name: trimmed, template })
      : await request('vault.create', { root, dir, kind, name: trimmed })
    if (currentVault()?.path !== root) return
    if (creating === draft) creating = null
    say(t(kind === 'folder' ? 'folder_created' : 'note_created'))
    if (kind === 'folder') selectedDir = path
    updatePanePath()
    await renderTree()
    if (kind === 'note') await openNote(root, noteEntry(path))
  } catch (error) {
    say(t(errorCode(error) === 'conflict' ? 'err_exists' : 'err_create'))
  }
}

const newNote = byId<HTMLButtonElement>('new-note')
const templatesMenu = byId<HTMLDivElement>('templates-menu')
const templatesList = byId<HTMLDivElement>('templates-list')
const templatesFeedback = byId<HTMLParagraphElement>('templates-feedback')
let templateToken = 0
let templateDir = ''

function closePopover(popup: HTMLElement, trigger: HTMLButtonElement): void {
  popup.hidden = true
  trigger.setAttribute('aria-expanded', 'false')
}

function placePopover(popup: HTMLElement, trigger: HTMLButtonElement): void {
  popup.hidden = false
  trigger.setAttribute('aria-expanded', 'true')
  const anchor = trigger.getBoundingClientRect()
  popup.style.left = `${Math.max(4, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 4))}px`
  popup.style.top = `${Math.max(4, Math.min(anchor.bottom + 4, window.innerHeight - popup.offsetHeight - 4))}px`
}

function keepPopover(popup: HTMLElement, trigger: HTMLButtonElement): void {
  document.addEventListener('click', (event) => {
    const target = event.target as Node
    if (!popup.hidden && !popup.contains(target) && !trigger.contains(target)) closePopover(popup, trigger)
  })
}

keepPopover(templatesMenu, newNote)
byId('template-empty').addEventListener('click', () => {
  closePopover(templatesMenu, newNote)
  void startCreate('note', templateDir)
})
newNote.addEventListener('click', async () => {
  const root = currentVault()?.path
  if (!root) return
  if (!templatesMenu.hidden) {
    closePopover(templatesMenu, newNote)
    return
  }
  const token = ++templateToken
  templateDir = selectedDir ?? root
  templatesList.replaceChildren()
  templatesFeedback.textContent = ''
  placePopover(templatesMenu, newNote)
  byId('template-empty').focus()
  try {
    const { templates } = await request('vault.templates', { root })
    if (token !== templateToken || templatesMenu.hidden || currentVault()?.path !== root) return
    templatesList.replaceChildren(...templates.map(({ name, path, folder }) => {
      const option = document.createElement('button')
      option.type = 'button'
      option.textContent = name
      option.title = folder ? `${folder}/${name}` : name
      option.addEventListener('click', () => {
        closePopover(templatesMenu, newNote)
        void startCreate('note', templateDir, path)
      })
      return option
    }))
    placePopover(templatesMenu, newNote)
  } catch {
    if (token === templateToken && !templatesMenu.hidden && currentVault()?.path === root) templatesFeedback.textContent = t('templates_failed')
  }
})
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
  byId('ctx-move').hidden = target?.dataset.kind !== 'note'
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
    else if (item.dataset.kind === 'move') void showMove(current.path, menuItem)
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

// ── Фильтры и поиск ───────────────────────────────────────────────────────

let facetRequest: { root: string; promise: Promise<Output<'vault.facets'>> } | null = null

function facets(root: string): Promise<Output<'vault.facets'>> {
  if (facetRequest?.root !== root) {
    const promise = request('vault.facets', { root }).catch((error: unknown) => {
      if (facetRequest?.promise === promise) facetRequest = null
      throw error
    })
    facetRequest = { root, promise }
  }
  return facetRequest.promise
}

function filterValue(select: HTMLSelectElement): string | null {
  return select.selectedIndex > 0 ? select.value : null
}

function fillFilter(select: HTMLSelectElement, values: string[], label: Key, selected = filterValue(select)): void {
  const options = [new Option(t(label), '')]
  for (const value of values) options.push(new Option(value || t('root_folder'), value))
  if (selected !== null && !values.includes(selected)) options.push(new Option(selected || t('root_folder'), selected))
  select.replaceChildren(...options)
  select.selectedIndex = selected === null ? 0 : options.findIndex((option, i) => i > 0 && option.value === selected)
}

const filterTemplate = byId<HTMLTemplateElement>('search-filter-template')
const searchFilters = ([
  ['folder', 'field_folder'], ['tag', 'field_tag'], ['status', 'field_status'],
] as const).map(([kind, label]) => createSuggestField(filterTemplate, `search-${kind}`, label, () => queueSearch(), () => {
  syncSearchView()
  if (searchFacetData === null) void refreshSearchFacets()
}))
const [searchFolder, searchTag, searchStatus] = searchFilters
let searchFacetData: Output<'vault.facets'> | null = null
let searchTimer = 0
let treeBeforeSearch = 0

function highlightSearch(paths: string[] | null): void {
  searchHighlight = paths === null ? null : new Set(paths)
  graph.highlight(searchHighlight)
}

async function refreshSearchFacets(): Promise<void> {
  const root = currentVault()?.path
  if (!root) return
  const pending = facets(root)
  try {
    const data = await pending
    if (facetRequest?.promise !== pending || currentVault()?.path !== root || searchFacetData === data) return
    searchFacetData = data
    searchFolder.setOptions([{ value: '', label: t('root_folder') }, ...data.folders.filter(Boolean).map((value) => ({ value, label: value }))])
    searchTag.setOptions(data.tags.map((value) => ({ value, label: value })))
    searchStatus.setOptions(data.statuses.map((value) => ({ value, label: value })))
    if (searchFolder.value === '' && searchFolder.input !== document.activeElement) {
      searchFolder.set({ value: '', label: t('root_folder') })
    }
  } catch {
    if (currentVault()?.path === root && tab === 'notes') say(t('facets_failed'))
  }
}

function syncSearchView(): boolean {
  const active = Boolean(searchInput.value.trim() || searchFilters.some((filter) => filter.value !== null))
  searchClear.hidden = !searchInput.value && !searchFilters.some((filter) => filter.input.value)
  if (active && !tree.hidden) treeBeforeSearch = tree.scrollTop
  const restoreScroll = !active && tree.hidden
  tree.hidden = notesToolbar.hidden = active
  searchResults.hidden = searchCount.hidden = !active
  if (restoreScroll) tree.scrollTop = treeBeforeSearch
  return active
}

function queueSearch(delay = 0): void {
  clearTimeout(searchTimer)
  ++searchToken
  searchResults.replaceChildren()
  searchCount.textContent = ''
  const active = syncSearchView()
  highlightSearch(active ? [] : null)
  if (!active) return
  if (delay) searchTimer = window.setTimeout(() => void runSearch(), delay)
  else void runSearch()
}

function resetSearch(): void {
  searchInput.value = ''
  for (const filter of searchFilters) filter.set(null)
}

searchInput.addEventListener('input', () => queueSearch(250))
searchInput.addEventListener('keydown', (event) => {
  if (event.isComposing || event.key !== 'Escape' || searchClear.hidden) return
  event.preventDefault()
  event.stopPropagation()
  resetSearch()
  queueSearch()
})
searchClear.addEventListener('click', () => {
  searchInput.focus()
  resetSearch()
  queueSearch()
})

function searchByTag(tag: string): void {
  resetSearch()
  const value = tag.replace(/^#/, '')
  searchTag.set({ value, label: value })
  showTab('notes')
  queueSearch()
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function searchKey(text: string): string {
  return text.normalize('NFC').toLowerCase().replaceAll('ё', 'е')
}

function* matchRanges(text: string, pattern: MatchPattern): Generator<[number, number]> {
  if (pattern instanceof RegExp) {
    for (const match of text.matchAll(pattern)) yield [match.index, match.index + match[0].length]
    return
  }
  for (const match of text.matchAll(SEARCH_WORD)) {
    const word = match[0]
    const folded = searchKey(word)
    const prefix = pattern.find((term) => folded.startsWith(term))
    if (!prefix) continue
    let length = prefix.length
    // Нижний регистр иногда удлиняет букву (İ → i̇), а отметка должна попасть в исходный текст.
    if (folded.length !== word.length) {
      let remaining = length
      length = 0
      for (const char of word) {
        remaining -= char.toLowerCase().length
        length += char.length
        if (remaining <= 0) break
      }
    }
    yield [match.index, match.index + length]
  }
}

function markMatches(element: HTMLElement, text: string, pattern?: MatchPattern): void {
  if (!pattern) {
    element.textContent = text
    return
  }
  text = text.normalize('NFC')
  let end = 0
  for (const [start, stop] of matchRanges(text, pattern)) {
    if (start > end) element.append(text.slice(end, start))
    const mark = document.createElement('mark')
    mark.textContent = text.slice(start, stop)
    element.append(mark)
    end = stop
  }
  if (end < text.length) element.append(text.slice(end))
}

async function runSearch(): Promise<void> {
  clearTimeout(searchTimer)
  const root = currentVault()?.path
  const query = searchInput.value.trim()
  const folder = searchFolder.value
  const tag = searchTag.value
  const status = searchStatus.value
  const token = ++searchToken
  if (!syncSearchView() || !root) {
    highlightSearch(null)
    return
  }
  try {
    const { results } = await request('vault.search', { root, query, folder, tag, status })
    if (token !== searchToken || currentVault()?.path !== root) return
    highlightSearch(results.map(({ path }) => path))
    const scrollTop = searchResults.scrollTop
    const terms = [...new Set(searchKey(query).match(SEARCH_WORD))].sort((a, b) => b.length - a.length)
    searchCount.textContent = t('search_count', { count: String(results.length) })
    searchResults.replaceChildren(...(results.length
      ? results.map((r) => noteRow(root, noteEntry(r.path), r.folder, { text: r.snippet, pattern: terms.length ? terms : undefined }))
      : [infoRow(t('no_results'))]))
    searchResults.scrollTop = scrollTop
    markCurrent()
  } catch {
    if (token !== searchToken || currentVault()?.path !== root) return
    highlightSearch(null)
    searchCount.textContent = ''
    searchResults.replaceChildren(infoRow(t('search_failed')))
  }
}

// ── Проблемы ──────────────────────────────────────────────────────────────

const HEALTH_LABELS = {
  'broken-image': 'health_broken_image',
  'broken-link': 'health_broken_link',
  'orca-link': 'health_orca_link',
  'empty-section': 'health_empty_section',
  'missing-property': 'health_missing_property',
  'not-indexed': 'health_not_indexed',
  'wiki-image': 'health_wiki_image',
  orphan: 'health_orphan',
} satisfies Record<HealthKind, Key>
const HEALTH_HINTS: Partial<Record<HealthKind, Key>> = {
  'orca-link': 'health_orca_link_hint',
  'empty-section': 'health_empty_section_hint',
  'missing-property': 'health_missing_property_hint',
  'not-indexed': 'health_not_indexed_hint',
}

byId('health-refresh').addEventListener('click', () => void renderHealth())

async function renderHealth(): Promise<void> {
  const root = currentVault()?.path
  const token = ++healthToken
  if (!root) return
  healthSummary.textContent = t('health_checking')
  try {
    const { issues, notes } = await request('vault.health', { root })
    if (token !== healthToken || currentVault()?.path !== root) return
    healthSummary.textContent = t('health_summary', { notes: String(notes), count: String(issues.length) })
    const groups = new Map<HealthKind, HealthIssue[]>()
    for (const issue of issues) {
      const group = groups.get(issue.kind)
      if (group) group.push(issue)
      else groups.set(issue.kind, [issue])
    }
    const sections: HTMLElement[] = []
    for (const kind of Object.keys(HEALTH_LABELS) as HealthKind[]) {
      const rows = groups.get(kind)
      if (!rows) continue
      const details = document.createElement('details')
      details.className = 'links'
      details.dataset.kind = kind
      details.open = healthResults.querySelector<HTMLDetailsElement>(`[data-kind="${kind}"]`)?.open ?? true
      const summary = document.createElement('summary')
      summary.textContent = `${t(HEALTH_LABELS[kind])} (${rows.length})`
      const hint = HEALTH_HINTS[kind]
      if (hint) summary.title = t(hint)
      const list = document.createElement('ul')
      list.className = 'tree'
      for (const issue of rows) {
        const line = issue.line ? t('health_line', { line: String(issue.line) }) : ''
        const heading = kind === 'empty-section' ? issue.target : undefined
        list.append(noteRow(root, noteEntry(issue.note), line, issue.target ? { text: issue.target, heading } : undefined))
      }
      details.append(summary, list)
      sections.push(details)
    }
    const scrollTop = healthResults.scrollTop
    healthResults.replaceChildren(...sections)
    healthResults.scrollTop = scrollTop
    markCurrent()
  } catch {
    if (token === healthToken && currentVault()?.path === root) healthSummary.textContent = t('health_failed')
  }
}

// ── Граф ───────────────────────────────────────────────────────────────────

for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-scope]')) {
  seg.addEventListener('click', () => {
    graphScope = seg.dataset.scope === 'global' ? 'global' : 'local'
    void renderGraph()
  })
}
for (const control of [graphDepth, graphFolder, graphHubs]) {
  control.addEventListener('change', () => void renderGraph())
}

function graphPreferences() {
  return { colorBy: graphColor(graphColorSelect.value), arrows: graphArrows.checked, unresolved: graphUnresolved.checked }
}

for (const control of [graphColorSelect, graphArrows, graphUnresolved]) {
  control.addEventListener('change', () => {
    const preferences = graphPreferences()
    graph.style(preferences.colorBy, preferences.arrows)
    void orca.storage.set(GRAPH_PREFS_KEY, preferences).catch(() => say(t('graph_preferences_failed')))
    if (control === graphUnresolved) void renderGraph()
  })
}

function graphState(root: string): GraphTabState {
  return {
    root, scope: graphScope, focus: viewing?.entry.path ?? null,
    depth: graphDepth.value === '2' ? 2 : 1,
    folder: graphScope === 'global' ? filterValue(graphFolder) : null,
    hideHubs: graphHubs.checked,
    ...graphPreferences(),
    // Orca проверяет вход plugin.request как JSON (z.json): поле со значением undefined отклоняется.
    ...(searchHighlight === null ? {} : { highlight: Array.from(searchHighlight) }),
  }
}

let openingGraph = false
graphFull.addEventListener('click', async () => {
  const root = currentVault()?.path
  if (!root || openingGraph) return
  openingGraph = graphFull.disabled = true
  try {
    await request('vault.graphTab', graphState(root))
  } catch (error) {
    // Причина в `orca plugin logs`: на экране только общее сообщение.
    console.error('vault.graphTab failed', errorCode(error), error instanceof Error ? error.message : String(error))
    if (currentVault()?.path === root) say(t(errorCode(error) === 'unavailable' ? 'open_need_workspace' : 'graph_tab_failed'))
  } finally {
    openingGraph = false
    graphFull.disabled = !currentVault() || graphScope === 'local' && !viewing
  }
})

async function renderGraph(): Promise<void> {
  const token = ++graphToken
  for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-scope]')) {
    seg.setAttribute('aria-checked', String(seg.dataset.scope === graphScope))
  }
  const root = currentVault()?.path
  graphFull.disabled = openingGraph || !root || graphScope === 'local' && !viewing
  const focus = graphScope === 'local' ? (viewing?.entry.path ?? null) : null
  byId('graph-depth-control').hidden = graphScope !== 'local'
  graphFolder.hidden = graphScope !== 'global'
  if (!root || (graphScope === 'local' && !focus)) {
    graph.clear()
    graphHint.textContent = root ? t('graph_pick_note') : ''
    return
  }
  try {
    if (graphScope === 'global') {
      const { topFolders } = await facets(root)
      if (token !== graphToken || tab !== 'graph' || currentVault()?.path !== root) return
      fillFilter(graphFolder, topFolders, 'all_folders')
    }
    const depth = graphDepth.value === '2' ? 2 : 1
    const folder = focus ? null : filterValue(graphFolder)
    const input = { root, focus, depth, folder, hideHubs: graphHubs.checked, unresolved: graphUnresolved.checked } as const
    const data = await request('vault.graph', input)
    if (token !== graphToken || tab !== 'graph' || currentVault()?.path !== root) return
    graph.draw(data, JSON.stringify(input), focus ? root : undefined)
    graphHint.textContent = describeGraph(data)
  } catch {
    if (token !== graphToken || tab !== 'graph' || currentVault()?.path !== root) return
    graph.clear()
    graphHint.textContent = t('graph_failed')
  }
}

// ── Заметка ────────────────────────────────────────────────────────────────

async function openNote(root: string, entry: Entry, options: { push?: boolean; heading?: string; back?: boolean } = {}): Promise<boolean> {
  if (currentVault()?.path !== root) return false
  const token = ++noteToken
  try {
    const { text } = await request('vault.read', { root, path: entry.path })
    if (token !== noteToken || currentVault()?.path !== root) return false
    if (options.back) history.pop()
    if (options.push !== false && viewing && viewing.entry.path !== entry.path) history.push(viewing)
    const sameNote = viewing?.entry.path === entry.path
    viewing = { root, entry }
    say('')
    shell.classList.add('has-note')
    viewer.hidden = false
    viewerBack.disabled = history.length === 0
    viewerTitle.textContent = stripMd(entry.name)
    viewerTitle.title = entry.path
    viewerPath.textContent = folderOf(root, entry.path).split(/[\\/]/).join(' / ')
    if (!sameNote) {
      fillLinks(linksOut, [])
      fillLinks(linksIn, [])
      mentionsPanel.open = false
      clearMentions()
    }
    renderNote(viewing, text, sameNote)
    markCurrent()
    void renderLinks()
    if (tab === 'graph' && graphScope === 'local') void renderGraph()
    if (!options.heading || !scrollToHeading(options.heading)) {
      const top = viewer.getBoundingClientRect().top
      if (top < 0 || top > window.innerHeight - 120) viewer.scrollIntoView({ block: 'start' })
    }
    return true
  } catch {
    if (token === noteToken && currentVault()?.path === root) say(t('err_note'))
    return false
  }
}

function renderNote(opened: Opened, text: string, preserve: boolean): void {
  const scrollLeft = window.scrollX
  const scrollTop = window.scrollY
  const tocOpen = preserve && viewerToc.open
  const propsOpen = preserve && Boolean(viewerProperties.querySelector('details[open]'))
  noteText = text
  noteDependencies = new Set()
  const { props } = parseFrontmatter(text)
  renderProperties(props, propsOpen)
  const ctx = { root: opened.root, path: opened.entry.path, dependencies: noteDependencies }
  const isDrawing = DRAWING_PATH.test(ctx.path)
  const rawStart = isDrawing ? /^ {0,3}#{1,6}[ \t]+(?:Excalidraw Data|Text Elements|Drawing)[ \t]*\r?$/m.exec(text)?.index ?? 0 : text.length
  const blocks = parseBlocks(isDrawing ? text.slice(0, rawStart) : text)
  const body = renderBlocks(blocks, ctx)
  if (isDrawing) {
    body.unshift(drawingPreview(text, ctx.root, ctx.path))
    const raw = document.createElement('details')
    raw.className = 'links drawing-source'
    const summary = document.createElement('summary')
    summary.textContent = t('drawing_source')
    raw.append(summary)
    raw.addEventListener('toggle', () => {
      if (!raw.open || raw.childElementCount > 1) return
      const pre = document.createElement('pre')
      pre.textContent = text.slice(rawStart)
      raw.append(pre)
    })
    body.push(raw)
  }
  viewerBody.replaceChildren(...body)
  renderToc(blocks, tocOpen)
  if (preserve) window.scrollTo(scrollLeft, scrollTop)
}

async function refreshOpen(opened: Opened): Promise<boolean> {
  const token = ++refreshToken
  try {
    const { text } = await request('vault.read', { root: opened.root, path: opened.entry.path })
    if (viewing === opened && token === refreshToken) renderNote(opened, text, true)
    return true
  } catch {
    if (viewing === opened && token === refreshToken) say(t('err_note'))
    return false
  }
}

function closeViewer(): void {
  ++noteToken
  viewing = null
  noteText = ''
  noteDependencies.clear()
  mentionsPanel.open = false
  clearMentions()
  history.length = 0
  viewer.hidden = true
  shell.classList.remove('has-note')
  markCurrent()
}

function goBack(): void {
  const previous = history.at(-1)
  if (!previous) return
  void openNote(previous.root, previous.entry, { push: false, back: true })
}
viewerBack.addEventListener('click', goBack)

function openInOrca(root: string, path: string): void {
  void request('vault.openInOrca', { root, path }).catch((error: unknown) => {
    if (currentVault()?.path === root) say(t(errorCode(error) === 'unavailable' ? 'open_need_workspace' : 'open_failed'))
  })
}

viewerOpen.addEventListener('click', () => {
  if (viewing) openInOrca(viewing.root, viewing.entry.path)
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
byId('viewer-move').addEventListener('click', () => {
  if (viewing) void showMove(viewing.root, viewing.entry.path)
})

async function renderLinks(): Promise<void> {
  const opened = viewing
  if (!opened) return
  const token = ++linksToken
  let links: Output<'vault.links'>
  try {
    links = await request('vault.links', { root: opened.root, path: opened.entry.path })
  } catch {
    if (viewing === opened && token === linksToken) say(t('links_failed'))
    return
  }
  if (viewing !== opened || token !== linksToken) return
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

let mentionsToken = 0
let mentionsLoaded: Opened | null = null
const mentionsList = mentionsPanel.querySelector('ul')!
const mentionsCount = mentionsPanel.querySelector('.count')!

function clearMentions(): void {
  ++mentionsToken
  mentionsLoaded = null
  mentionsCount.textContent = ''
  mentionsList.replaceChildren()
}

mentionsPanel.addEventListener('toggle', () => {
  if (mentionsPanel.open && viewing !== mentionsLoaded) void renderMentions()
})

async function renderMentions(): Promise<void> {
  const opened = viewing
  if (!opened || !mentionsPanel.open) return
  const token = ++mentionsToken
  try {
    const { mentions } = await request('vault.mentions', { root: opened.root, path: opened.entry.path })
    if (viewing !== opened || token !== mentionsToken) return
    mentionsLoaded = opened
    mentionsCount.textContent = String(mentions.length)
    mentionsList.replaceChildren(...(mentions.length ? mentions.map((mention) => mentionRow(opened, mention)) : [infoRow(t('mentions_empty'))]))
    markCurrent()
  } catch {
    if (viewing === opened && token === mentionsToken) {
      mentionsCount.textContent = ''
      mentionsList.replaceChildren(infoRow(t('mentions_failed')))
    }
  }
}

function mentionRow(opened: Opened, mention: Mention): HTMLLIElement {
  const row = noteRow(opened.root, { name: mention.name, path: mention.note, dir: false }, mention.folder, {
    text: mention.snippet, pattern: new RegExp(escapePattern(mention.text.normalize('NFC')), 'giu'),
  })
  row.classList.add('mention-row')
  const link = document.createElement('button')
  link.type = 'button'
  link.className = 'btn mention-link'
  link.textContent = t('mention_link')
  link.addEventListener('click', async () => {
    if (viewing !== opened) return
    link.disabled = true
    try {
      const { note, line, expected, text } = mention
      await request('vault.linkMention', { root: opened.root, note, line, expected, text, target: opened.entry.path })
      if (viewing !== opened) return
      if (row.isConnected) {
        row.remove()
        mentionsCount.textContent = String(mentionsList.childElementCount)
        if (!mentionsList.childElementCount) mentionsList.append(infoRow(t('mentions_empty')))
      } else if (mentionsPanel.open) void renderMentions()
      void renderLinks()
    } catch (error) {
      if (viewing !== opened) return
      if (errorCode(error) === 'conflict') {
        say(t('mention_conflict'))
        await renderMentions()
      } else say(t('mention_failed'))
    } finally {
      link.disabled = false
    }
  })
  row.append(link)
  return row
}

function renderProperties(props: Properties, open: boolean): void {
  const chips = document.createElement('div')
  chips.className = 'property-chips'
  const tags = Array.isArray(props.tags) ? props.tags : props.tags ? [props.tags] : []
  for (const tag of tags) if (tag) chips.append(tagButton(tag))
  for (const [key, label] of [['status', 'field_status'], ['date', 'prop_date'], ['updated', 'prop_updated']] as const) {
    const value = props[key]
    if (!value || !value.length) continue
    const chip = document.createElement('span')
    chip.className = 'property-chip'
    chip.textContent = `${t(label)}: ${Array.isArray(value) ? value.join(', ') : value}`
    chips.append(chip)
  }
  const other = document.createElement('dl')
  other.className = 'properties-list'
  for (const [key, value] of Object.entries(props)) {
    if (key === 'tags' || key === 'status' || key === 'date' || key === 'updated') continue
    const row = document.createElement('div')
    const name = document.createElement('dt')
    const description = document.createElement('dd')
    name.textContent = `${key}:`
    description.textContent = Array.isArray(value) ? value.join(', ') : value
    row.append(name, description)
    other.append(row)
  }
  viewerProperties.replaceChildren()
  if (chips.childElementCount) viewerProperties.append(chips)
  if (other.childElementCount) {
    const details = document.createElement('details')
    details.className = 'links'
    details.open = open
    const title = document.createElement('summary')
    title.textContent = t('properties')
    details.append(title, other)
    viewerProperties.append(details)
  }
}

function scrollToHeading(section: string): boolean {
  const anchor = headingAnchor(section)
  const target = Array.from(viewerBody.querySelectorAll<HTMLElement>(':scope > [data-anchor]'))
    .find((node) => node.dataset.anchor === anchor)
  target?.scrollIntoView({ block: 'start' })
  return target !== undefined
}

function renderToc(blocks: Block[], open: boolean): void {
  const headings = blocks.filter((block) => block.kind === 'heading')
  const list = viewerToc.querySelector('ul')!
  viewerToc.hidden = headings.length < 3
  viewerToc.open = open
  list.replaceChildren()
  if (viewerToc.hidden) return
  const firstLevel = Math.min(...headings.map((heading) => heading.level))
  for (const heading of headings) {
    const target = document.getElementById(heading.id)!
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = target.textContent
    button.addEventListener('click', () => target.scrollIntoView({ block: 'start' }))
    li.style.setProperty('--heading-indent', String(heading.level - firstLevel))
    li.append(button)
    list.append(li)
  }
}

function splitTarget(target: string): { name: string; heading?: string } {
  const hash = target.indexOf('#')
  return hash < 0 ? { name: target.trim() } : { name: target.slice(0, hash).trim(), heading: target.slice(hash + 1).trim() }
}

async function openLink(ctx: RenderContext, target: string): Promise<void> {
  const opened = viewing
  const token = noteToken
  const { name, heading } = splitTarget(target)
  try {
    const path = name ? (await request('vault.findNote', { root: ctx.root, name })).path : ctx.path
    if (!opened || opened !== viewing || token !== noteToken) return
    if (path === opened.entry.path && heading) scrollToHeading(heading)
    else if (path) await openNote(ctx.root, noteEntry(path), { heading })
    else say(t('link_not_found', { name }))
  } catch {
    if (opened === viewing && token === noteToken) say(t('link_not_found', { name }))
  }
}

function tagButton(tag: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'tag'
  button.textContent = tag.startsWith('#') ? tag : `#${tag}`
  button.addEventListener('click', () => searchByTag(tag))
  return button
}

function wikiButton(ctx: RenderContext, label: string, target: string, path?: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'wiki'
  button.textContent = label
  button.title = target
  button.addEventListener('click', () => {
    if (path) {
      const { heading } = splitTarget(target)
      void openNote(ctx.root, noteEntry(path), { heading })
    } else void openLink(ctx, target)
  })
  return button
}

function drawingPreview(text: string, root: string, path: string, width?: number): HTMLElement {
  const scene = parseExcalidraw(text)
  const drawn = scene ? renderExcalidraw(scene, document) : null
  if (!drawn) {
    const message = document.createElement('span')
    message.className = 'hint'
    message.textContent = t(scene ? 'drawing_empty' : 'drawing_invalid')
    return message
  }
  const preview = document.createElement('button')
  preview.className = 'drawing-preview'
  preview.type = 'button'
  if (width) preview.style.width = `${width}px`
  drawn.svg.setAttribute('aria-hidden', 'true')
  const expand = document.createElement('span')
  expand.className = 'drawing-expand'
  expand.append(svgIcon(['M15 3h6v6m0-6-7 7M9 21H3v-6m0 6 7-7'], 'drawing-expand-icon'), t('drawing_expand'))
  preview.setAttribute('aria-label', `${t('drawing_expand')}: ${fileName(path).replace(DRAWING_PATH, '')}`)
  preview.append(drawn.svg, expand)
  preview.addEventListener('click', () => openInOrca(root, path))
  return preview
}

function embedNode(part: Extract<Inline, { kind: 'embed' }>, ctx: RenderContext): HTMLElement {
  const { target, label } = part
  const { name: noteName, heading } = splitTarget(target)
  const drawing = !heading && DRAWING_PATH.test(noteName)
  const width = drawing && /^\d{1,5}$/.test(label) ? Number(label) : 0
  if (ctx.embedded || !noteName) return wikiButton(ctx, width ? noteName : label, target)
  const frame = document.createElement('span')
  frame.className = 'note-embed'
  const title = document.createElement('span')
  title.className = 'embed-title'
  const fallbackName = width ? noteName : label
  title.append(wikiButton(ctx, fallbackName, target))
  frame.append(title)
  void request('vault.embed', { root: ctx.root, from: ctx.path, target }).then(({ path, name, text }) => {
    if (!frame.isConnected) return
    if (!path || path === ctx.path) {
      frame.replaceWith(wikiButton(ctx, fallbackName, target))
      return
    }
    ctx.dependencies.add(path)
    title.replaceChildren(wikiButton(ctx, width || label === target && !heading ? name : label, target, path))
    if (!heading && DRAWING_PATH.test(path)) {
      frame.append(drawingPreview(text, ctx.root, path, width))
      return
    }
    // Ответ embed — дословный срез, а toggleTask принимает строку полного файла.
    let offset: number | null = null
    const lineOffset = async () => {
      if (offset !== null) return offset
      const fullText = (await request('vault.read', { root: ctx.root, path })).text
      const bodyStart = fullText.length - parseFrontmatter(fullText).body.length
      const start = fullText.indexOf(text, bodyStart)
      if (start < bodyStart || (start > 0 && fullText[start - 1] !== '\n')) return null
      offset = fullText.slice(0, start).match(/\n/g)?.length ?? 0
      return offset
    }
    frame.append(...renderBlocks(parseBlocks(text), { root: ctx.root, path, dependencies: ctx.dependencies, embedded: true, lineOffset }))
  }).catch(() => frame.replaceWith(wikiButton(ctx, fallbackName, target)))
  return frame
}

async function toggleTask(ctx: RenderContext, item: ListItem, box: HTMLInputElement): Promise<void> {
  const checked = box.checked
  const opened = viewing
  box.disabled = true
  try {
    const offset = ctx.lineOffset ? await ctx.lineOffset() : 0
    if (offset === null) throw { code: 'conflict' }
    await request('vault.toggleTask', { root: ctx.root, path: ctx.path, line: item.line + offset, expected: item.source, checked })
    item.checked = checked
    item.source = item.source.replace(/\[[ xX]\]/, checked ? '[x]' : '[ ]')
  } catch (error) {
    box.checked = Boolean(item.checked)
    if (!opened || viewing !== opened) return
    if (errorCode(error) === 'conflict') {
      const read = await refreshOpen(opened)
      if (viewing === opened) say(read ? t('task_conflict') : `${t('task_conflict')} ${t('err_note')}`)
    } else say(t('task_failed'))
  } finally {
    box.disabled = false
  }
}

function renderBlocks(blocks: Block[], ctx: RenderContext): HTMLElement[] {
  return blocks.map((block) => {
    if (block.kind === 'embed') return embedNode(block, ctx)
    if (block.kind === 'heading') {
      const h = document.createElement(`h${block.level}`)
      if (!ctx.embedded) {
        h.id = block.id
        h.dataset.anchor = block.anchor
      }
      h.append(...renderInline(block.text, ctx))
      return h
    }
    if (block.kind === 'list') {
      const ul = document.createElement('ul')
      for (const item of block.items) {
        const li = document.createElement('li')
        if (item.checked !== null) {
          // Подпись чекбокса читается скринридером, а ссылка в тексте остаётся отдельной.
          li.classList.add('task')
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.checked = item.checked
          box.setAttribute('aria-label', item.text || t('task'))
          box.addEventListener('change', () => void toggleTask(ctx, item, box))
          li.append(box)
        }
        li.append(...renderInline(item.text, ctx))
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
      for (const cell of block.header) head.append(cellWith('th', cell, ctx))
      const body = table.createTBody()
      for (const row of block.rows) {
        const tr = body.insertRow()
        for (const cell of row) tr.append(cellWith('td', cell, ctx))
      }
      return table
    }
    if (block.kind === 'quote') {
      const quote = document.createElement('blockquote')
      if (block.callout) {
        quote.className = `callout callout-${block.callout}`
        const title = document.createElement('p')
        title.className = 'callout-title'
        title.append(...renderInline(block.title, ctx))
        quote.append(title)
      }
      if (block.text) {
        const body = document.createElement('p')
        body.append(...renderInline(block.text, ctx))
        quote.append(body)
      }
      return quote
    }
    const p = document.createElement('p')
    p.append(...renderInline(block.text, ctx))
    return p
  })
}

function cellWith(tag: 'th' | 'td', text: string, ctx: RenderContext): HTMLTableCellElement {
  const cell = document.createElement(tag)
  cell.append(...renderInline(text, ctx))
  return cell
}

function renderInline(text: string, ctx: RenderContext): Node[] {
  return parseInline(text).map((part) => {
    if (part.kind === 'text') return document.createTextNode(part.text)
    if (part.kind === 'image') return imageNode(part, ctx)
    if (part.kind === 'embed') return embedNode(part, ctx)
    if (part.kind === 'tag') return tagButton(part.text)
    if (part.kind === 'wiki') {
      const [target, alias] = part.text.split('|', 2)
      return wikiButton(ctx, (alias ?? target).trim(), target)
    }
    if (part.kind === 'link' && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(part.href)) {
      const { name, heading } = splitTarget(part.href)
      const decode = (value: string) => {
        try { return decodeURIComponent(value) } catch { return value }
      }
      return wikiButton(ctx, part.text, heading === undefined ? decode(name) : `${decode(name)}#${decode(heading)}`)
    }
    const tag = part.kind === 'strong' ? 'strong' : part.kind === 'em' ? 'em' : part.kind === 'code' ? 'code' : 'span'
    const el = document.createElement(tag)
    el.textContent = part.text
    if (part.kind === 'link') {
      el.className = 'mdlink'
      el.title = part.href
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
  const info = await request('vault.image', { root, note, src: part.src, wiki: part.wiki })
  if (!info.path) return null
  const chunks: Uint8Array<ArrayBuffer>[] = []
  for (let offset: number | null = 0; offset !== null; ) {
    const chunk: Output<'vault.imageChunk'> = await request('vault.imageChunk', { root, path: info.path, offset })
    chunks.push(Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0)))
    offset = chunk.next
  }
  return URL.createObjectURL(new Blob(chunks, { type: info.mime }))
}

function imageNode(part: ImagePart, ctx: RenderContext): HTMLElement {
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
  const { root, path } = ctx
  const key = `${root}\n${folderOf(root, path)}\n${part.wiki}\n${part.src}`
  let url = images.get(key)
  if (!url) {
    url = fetchImage(root, path, part).catch(() => null)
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

// ── Живое обновление ───────────────────────────────────────────────────────

const pendingChanges = new Set<string>()
let changeTimer = 0
orca.plugin.on('vault.changed', ({ root, paths }) => {
  if (currentVault()?.path !== root) return
  for (const path of paths) pendingChanges.add(path)
  clearTimeout(changeTimer)
  changeTimer = window.setTimeout(() => {
    if (currentVault()?.path !== root) return
    void refreshSync(root)
    if (!pendingChanges.size) return
    const opened = viewing
    let imagesChanged = false
    let embedsChanged = false
    for (const path of pendingChanges) {
      imagesChanged ||= IMAGE_EXT.test(path)
      embedsChanged ||= noteDependencies.has(path)
    }
    if (imagesChanged) clearImages()
    if (opened && (pendingChanges.has(opened.entry.path) || imagesChanged || embedsChanged)) void refreshOpen(opened)
    pendingChanges.clear()
    facetRequest = null
    // Не сносим редактируемое поле новой заметки или папки.
    if (!creating) void renderTree()
    if (opened) void renderLinks()
    if (mentionsPanel.open) void renderMentions()
    void refreshInbox(root)
    if (!dailyPopover.hidden) void markCalendarDays()
    if (tab === 'graph') void renderGraph()
    if (tab === 'health') void renderHealth()
    if (tab === 'notes' || !searchResults.hidden) void refreshSearchFacets()
    if (!searchResults.hidden) void runSearch()
    if (switcherDialog.open) queueSwitcher(0)
  }, 120)
})

// ── Перенос и быстрая запись ────────────────────────────────────────────────

for (const dialog of dialogs) {
  dialog.querySelector('[data-dismiss]')?.addEventListener('click', () => dialog.close())
}

const moveFolder = byId<HTMLSelectElement>('move-folder')
const moveName = byId<HTMLInputElement>('move-name')
const moveSubmit = byId<HTMLButtonElement>('move-submit')
const moveFeedback = byId<HTMLParagraphElement>('move-feedback')
let moveTarget: { root: string; from: string } | null = null
let moving = false

async function showMove(root: string, from: string): Promise<void> {
  if (moveDialog.open || moving) return
  const target = { root, from }
  moveTarget = target
  moveName.value = fileName(from)
  moveFeedback.textContent = ''
  moveFolder.replaceChildren()
  moveSubmit.disabled = true
  moveDialog.showModal()
  moveName.focus()
  moveName.setSelectionRange(0, stripMd(moveName.value).length)
  try {
    const { folders } = await facets(root)
    if (moveTarget !== target || !moveDialog.open) return
    moveFolder.replaceChildren(new Option(t('root_folder'), ''), ...folders.filter(Boolean).map((dir) => new Option(dir, dir)))
    moveFolder.value = folderOf(root, from)
    if (moveFolder.selectedIndex < 0) moveFolder.selectedIndex = 0
  } catch {
    if (moveTarget === target && moveDialog.open) moveFeedback.textContent = t('facets_failed')
  } finally {
    if (moveTarget === target) moveSubmit.disabled = !moveFolder.options.length
  }
}

byId('move-form').addEventListener('submit', (event) => {
  event.preventDefault()
  void moveNote()
})

async function moveNote(): Promise<void> {
  const target = moveTarget
  if (!target || moveSubmit.disabled || !moveFolder.options.length) return
  const raw = moveName.value.trim()
  if (!raw) {
    moveFeedback.textContent = t('enter_name')
    return
  }
  const name = /\.md$/i.test(raw) ? raw : `${raw}.md`
  moving = true
  moveSubmit.disabled = true
  moveFeedback.textContent = ''
  try {
    const { root, from } = target
    const { path, rewritten } = await request('vault.move', { root, from, toDir: moveFolder.value, name })
    if (currentVault()?.path !== root) return
    moveDialog.close()
    const entry = noteEntry(path)
    const wasViewingSource = viewing?.entry.path === from
    for (const note of history) if (note.entry.path === from) note.entry = entry
    facetRequest = null
    void renderTree()
    if (await openNote(root, entry, { push: !wasViewingSource })) say(t('move_done', { count: String(rewritten) }))
  } catch (error) {
    const message = t(errorCode(error) === 'conflict' ? 'move_conflict' : 'move_failed')
    if (moveDialog.open) moveFeedback.textContent = message
    else say(message)
  } finally {
    moving = false
    moveSubmit.disabled = false
  }
}

const captureTitle = byId<HTMLInputElement>('capture-title')
const captureText = byId<HTMLTextAreaElement>('capture-text')
const captureSubmit = byId<HTMLButtonElement>('capture-submit')
const captureFeedback = byId<HTMLParagraphElement>('capture-feedback')

byId('capture-open').addEventListener('click', () => {
  if (!currentVault() || captureDialog.open) return
  captureDialog.showModal()
  captureTitle.focus()
})

byId('capture-form').addEventListener('submit', (event) => {
  event.preventDefault()
  void saveCapture()
})

async function saveCapture(): Promise<void> {
  const root = currentVault()?.path
  if (!root || captureSubmit.disabled) return
  const title = captureTitle.value.trim()
  if (!title) {
    captureFeedback.textContent = t('enter_name')
    captureTitle.focus()
    return
  }
  captureSubmit.disabled = true
  captureFeedback.textContent = ''
  try {
    const { path } = await request('vault.capture', { root, title, text: captureText.value })
    if (currentVault()?.path !== root) return
    captureTitle.value = captureText.value = ''
    captureDialog.close()
    await openCreatedNote(root, path)
  } catch {
    if (captureDialog.open) captureFeedback.textContent = t('capture_failed')
    else say(t('capture_failed'))
  } finally {
    captureSubmit.disabled = false
  }
}

// ── Входящие ───────────────────────────────────────────────────────────────

const INBOX_AGENT_KEY = 'inboxAgent'
const AGENTS: Readonly<Record<AgentKind, string>> = {
  omp: 'OMP', claude: 'Claude', codex: 'Codex', hermes: 'Hermes', gemini: 'Gemini',
  opencode: 'OpenCode', cursor: 'Cursor', copilot: 'Copilot',
}
const inboxOpen = byId<HTMLButtonElement>('inbox-open')
const inboxBadge = byId<HTMLSpanElement>('inbox-badge')
const inboxAgent = byId<HTMLSelectElement>('inbox-agent')
const inboxList = byId<HTMLUListElement>('inbox-list')
const inboxProcess = byId<HTMLButtonElement>('inbox-process')
const inboxFeedback = byId<HTMLParagraphElement>('inbox-feedback')
let inboxCount: number | null = null
let inboxRevision = 0
let inboxToken = 0
let inboxRunning = false

function isAgentKind(agent: string): agent is AgentKind {
  return Object.hasOwn(AGENTS, agent)
}

function fillAgentSelect(select: HTMLSelectElement): void {
  for (const [id, label] of Object.entries(AGENTS)) {
    const option = document.createElement('option')
    option.value = id
    option.textContent = label
    select.append(option)
  }
  select.value = 'omp'
}
fillAgentSelect(inboxAgent)

function setInboxCount(count: number | null): void {
  inboxCount = count
  // Ноль не показываем — как пункт строки состояния Orca (visible: count > 0).
  inboxBadge.hidden = !count
  inboxBadge.textContent = count ? String(count) : ''
  inboxOpen.setAttribute('aria-label', count === null ? t('inbox') : `${t('inbox')} (${count})`)
  inboxProcess.disabled = inboxRunning || !count
}

async function refreshInbox(root: string): Promise<void> {
  const token = ++inboxToken
  const revision = inboxRevision
  try {
    const { items, count } = await request('vault.inbox', { root })
    if (token !== inboxToken || currentVault()?.path !== root) return
    if (revision === inboxRevision) setInboxCount(count)
    if (!inboxDialog.open) return
    const rows = items.map(({ path, folder }) => {
      const row = noteRow(root, noteEntry(path), folder)
      row.querySelector('button')!.addEventListener('click', () => inboxDialog.close())
      return row
    })
    inboxList.replaceChildren(...(rows.length ? rows : [infoRow(t('inbox_empty'))]))
  } catch {
    if (token === inboxToken && currentVault()?.path === root && inboxDialog.open) {
      inboxList.replaceChildren(infoRow(t('inbox_failed')))
    }
  }
}

orca.plugin.on('vault.inboxCount', ({ root, count }) => {
  if (currentVault()?.path !== root) return
  ++inboxRevision
  setInboxCount(count)
  if (inboxDialog.open) void refreshInbox(root)
})

inboxOpen.addEventListener('click', () => {
  const root = currentVault()?.path
  if (!root || inboxDialog.open) return
  inboxFeedback.textContent = ''
  inboxList.replaceChildren()
  inboxDialog.showModal()
  void refreshInbox(root)
})
inboxAgent.addEventListener('change', () => {
  void orca.storage.set(INBOX_AGENT_KEY, inboxAgent.value).catch(() => {
    if (inboxDialog.open) inboxFeedback.textContent = t('inbox_agent_save_failed')
  })
})
inboxProcess.addEventListener('click', async () => {
  const root = currentVault()?.path
  const agent = inboxAgent.value
  if (!root || !isAgentKind(agent) || inboxRunning || !inboxCount) return
  inboxRunning = true
  inboxProcess.disabled = true
  inboxFeedback.textContent = ''
  let message: string
  try {
    await request('vault.processInbox', { root, agent })
    message = t('inbox_started')
  } catch (error) {
    message = t(errorCode(error) === 'unavailable' ? 'open_need_workspace' : 'inbox_process_failed')
  } finally {
    inboxRunning = false
    inboxProcess.disabled = !inboxCount
  }
  if (currentVault()?.path !== root) return
  if (inboxDialog.open) inboxFeedback.textContent = message
  else say(message)
})

// ── Синхронизация ──────────────────────────────────────────────────────────

type SyncOperation = 'sync' | 'resolve' | 'schedule'
type SyncView = {
  data: SyncStatus | null
  checking: { fetch: boolean } | null
  operation: SyncOperation | null
  error: Key | null
  feedback: string
  scheduleFeedback: string
  conflict: { files: string[]; agent: AgentKind } | null
}

const syncOpen = byId<HTMLButtonElement>('sync-open')
const syncIndicator = byId('sync-indicator')
const syncRefresh = byId<HTMLButtonElement>('sync-refresh')
const syncNow = byId<HTMLButtonElement>('sync-now')
const syncResolve = byId<HTMLButtonElement>('sync-resolve')
const syncResolveAgent = byId<HTMLSelectElement>('sync-resolve-agent')
const syncFiles = byId<HTMLUListElement>('sync-files')
const syncSchedule = byId<HTMLFormElement>('sync-schedule')
const syncSettings = byId<HTMLFieldSetElement>('sync-settings')
const syncEnabled = byId<HTMLInputElement>('sync-enabled')
const syncTime = byId<HTMLInputElement>('sync-time')
const syncAgent = byId<HTMLSelectElement>('sync-agent')
const syncDays = [1, 2, 3, 4, 5, 6, 0].map((day, i) => {
  const label = document.createElement('label')
  const input = document.createElement('input')
  const text = document.createElement('span')
  input.type = 'checkbox'
  input.value = String(day)
  label.append(input, text)
  byId('sync-days').append(label)
  return { day, date: new Date(2024, 0, i + 1, 12), input, text }
})
fillAgentSelect(syncAgent)
fillAgentSelect(syncResolveAgent)
const syncViews = new Map<string, SyncView>()
let syncDraftDirty = false
let displayedSyncFiles: string[] | undefined

function syncState(root: string): SyncView {
  let view = syncViews.get(root)
  if (!view) {
    view = { data: null, checking: null, operation: null, error: null, feedback: '', scheduleFeedback: '', conflict: null }
    syncViews.set(root, view)
  }
  return view
}

function relativeCommit(at: number, locale: string): string {
  const seconds = Math.trunc((at - Date.now()) / 1000)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  for (const [unit, length] of [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= length) return format.format(Math.trunc(seconds / length), unit)
  }
  return format.format(seconds, 'second')
}

function renderSyncDate(id: string, at: number | null, format: Intl.DateTimeFormat): void {
  const element = byId<HTMLTimeElement>(id)
  element.textContent = at === null ? '—' : format.format(at)
  if (at === null) element.removeAttribute('datetime')
  else element.dateTime = new Date(at).toISOString()
}

function fillSyncSchedule(automation: SyncAutomation | null): void {
  syncEnabled.checked = automation?.enabled ?? false
  syncTime.value = automation?.time ?? '11:40'
  const agent = automation?.agent ?? ''
  syncAgent.value = isAgentKind(agent) ? agent : 'omp'
  for (const { day, input } of syncDays) input.checked = automation?.days.includes(day) ?? true
}

function renderSync(view?: SyncView): void {
  const data = view?.data
  const pending = !!data && (data.ahead > 0 || data.behind > 0 || data.changed > 0)
  syncOpen.disabled = !view
  syncIndicator.hidden = !pending
  syncOpen.setAttribute('aria-label', t(pending ? 'sync_pending' : 'sync'))
  if (!view || !syncDialog.open) return

  const locked = !!view.operation || !!view.checking?.fetch
  syncRefresh.disabled = locked
  syncNow.disabled = locked || !data
  syncNow.setAttribute('aria-busy', String(view.operation === 'sync'))
  byId('sync-spinner').hidden = view.operation !== 'sync'
  byId('sync-status').textContent = view.error ? t(view.error) : view.checking?.fetch || (!data && view.checking)
    ? t('sync_checking') : data?.busy && view.feedback !== t('sync_busy') ? t('sync_busy') : ''
  byId('sync-feedback').textContent = view.feedback
  byId('sync-schedule-feedback').textContent = view.scheduleFeedback
  byId('sync-details').hidden = !data
  syncSchedule.hidden = !data
  const conflict = view.conflict
  byId('sync-conflict').hidden = !conflict
  syncResolve.disabled = locked || !conflict || !data
  syncResolveAgent.disabled = syncResolve.disabled
  if (conflict) syncResolveAgent.value = conflict.agent
  if (conflict?.files !== displayedSyncFiles) {
    displayedSyncFiles = conflict?.files
    syncFiles.replaceChildren(...(displayedSyncFiles ?? []).map((path) => {
      const item = document.createElement('li')
      item.textContent = path
      return item
    }))
  }
  if (!data) return

  const locale = document.documentElement.lang
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  const counts = new Intl.NumberFormat(locale)
  byId('sync-refs').textContent = `${data.branch ?? '—'} → ${data.upstream ?? '—'}`
  byId('sync-ahead').textContent = counts.format(data.ahead)
  byId('sync-behind').textContent = counts.format(data.behind)
  byId('sync-changed').textContent = counts.format(data.changed)
  const commit = byId('sync-commit')
  commit.textContent = data.lastCommit ? `${data.lastCommit.subject}, ${relativeCommit(data.lastCommit.at, locale)}` : '—'
  commit.title = data.lastCommit ? dateTime.format(data.lastCommit.at) : ''
  renderSyncDate('sync-fetched', data.fetchedAt, dateTime)
  renderSyncDate('sync-next', data.automation?.nextRunAt ?? null, dateTime)
  renderSyncDate('sync-last', data.automation?.lastRunAt ?? null, dateTime)
  syncSettings.disabled = locked
  if (!syncDraftDirty) fillSyncSchedule(data.automation)
}

function renderCurrentSync(root: string, view: SyncView): void {
  if (currentVault()?.path === root) renderSync(view)
}

async function refreshSync(root: string, fetch = false): Promise<void> {
  const view = syncState(root)
  // Фоновая проверка не перебивает явный fetch или действие пользователя.
  if (view.operation || view.checking?.fetch) return
  const pending = { fetch }
  view.checking = pending
  view.error = null
  renderCurrentSync(root, view)
  try {
    const result = await request('vault.syncStatus', fetch ? { root, fetch: true } : { root })
    if (view.checking === pending) view.data = result
  } catch (error) {
    if (view.checking !== pending) return
    if (!fetch && !view.data && errorCode(error) === 'unavailable') {
      view.error = 'sync_unavailable'
    } else {
      view.error = 'sync_check_failed'
    }
  } finally {
    if (view.checking === pending) {
      view.checking = null
      renderCurrentSync(root, view)
    }
  }
}

async function runSync(operation: SyncOperation, action: (root: string, view: SyncView) => Promise<void>): Promise<void> {
  const root = currentVault()?.path
  if (!root) return
  const view = syncState(root)
  if (!view.data || view.operation || view.checking?.fetch) return
  view.checking = null
  view.operation = operation
  if (operation === 'sync') view.conflict = null
  const field = operation === 'schedule' ? 'scheduleFeedback' : 'feedback'
  view[field] = operation === 'sync' ? t('sync_running') : ''
  renderSync(view)
  try {
    await action(root, view)
  } catch (error) {
    const code = errorCode(error)
    view[field] = t(code === 'busy' ? 'sync_busy' : operation === 'sync' ? 'sync_failed'
      : operation === 'schedule' ? 'sync_schedule_failed' : code === 'unavailable' ? 'open_need_workspace' : 'sync_resolve_failed')
  } finally {
    view.operation = null
    void refreshSync(root)
  }
}

syncOpen.addEventListener('click', () => {
  const root = currentVault()?.path
  if (!root || syncDialog.open) return
  const view = syncState(root)
  if (view.operation !== 'schedule') {
    syncDraftDirty = false
    view.scheduleFeedback = ''
  }
  const locale = document.documentElement.lang
  const shortDay = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  const longDay = new Intl.DateTimeFormat(locale, { weekday: 'long' })
  for (const { date, input, text } of syncDays) {
    const name = longDay.format(date)
    text.textContent = shortDay.format(date)
    input.setAttribute('aria-label', name)
    text.title = name
  }
  syncDialog.showModal()
  renderSync(view)
  void refreshSync(root)
})

syncRefresh.addEventListener('click', () => {
  const root = currentVault()?.path
  if (root) void refreshSync(root, true)
})

syncNow.addEventListener('click', () => void runSync('sync', async (root, view) => {
  const result = await request('vault.syncNow', { root })
  view.feedback = result.busy ? t('sync_busy') : result.message
  if (result.conflict) {
    const agent = view.data?.automation?.agent ?? ''
    view.conflict = { files: result.files ?? [], agent: isAgentKind(agent) ? agent : 'omp' }
  }
}))

syncResolveAgent.addEventListener('change', () => {
  const root = currentVault()?.path
  const agent = syncResolveAgent.value
  if (!root || !isAgentKind(agent)) return
  const conflict = syncState(root).conflict
  if (conflict) conflict.agent = agent
})

syncResolve.addEventListener('click', () => {
  const agent = syncResolveAgent.value
  if (!isAgentKind(agent)) return
  void runSync('resolve', async (root, view) => {
    await request('vault.syncResolve', { root, agent })
    view.feedback = t('inbox_started')
  })
})

for (const event of ['input', 'change']) {
  syncSchedule.addEventListener(event, () => { syncDraftDirty = true })
}
syncSchedule.addEventListener('submit', (event) => {
  event.preventDefault()
  const time = syncTime.value
  const agent = syncAgent.value
  if (!isAgentKind(agent) || !syncTime.reportValidity()) return
  const enabled = syncEnabled.checked
  const days = syncDays.filter(({ input }) => input.checked).map(({ day }) => day).sort((a, b) => a - b)
  if (enabled && !days.length) {
    const root = currentVault()?.path
    if (!root) return
    const view = syncState(root)
    view.scheduleFeedback = t('sync_pick_days')
    renderSync(view)
    syncDays[0].input.focus()
    return
  }
  void runSync('schedule', async (root, view) => {
    // Для выключения cron всё равно нужен: сохраняем действующие дни, если поле пустое.
    const scheduledDays = days.length ? days : view.data?.automation?.days ?? [0, 1, 2, 3, 4, 5, 6]
    const result = await request('vault.syncSchedule', { root, enabled, time, days: scheduledDays, agent })
    view.scheduleFeedback = t(result.cancelled ? 'sync_cancelled' : 'sync_saved')
    if (!result.cancelled) {
      view.data = { ...view.data!, automation: result.automation }
      if (currentVault()?.path === root) syncDraftDirty = false
    }
  })
})

// ── Календарь ──────────────────────────────────────────────────────────────

const dailyOpen = byId<HTMLButtonElement>('daily-open')
const dailyPopover = byId<HTMLElement>('daily-popover')
const dailyDays = byId<HTMLDivElement>('daily-days')
const dailyFeedback = byId<HTMLParagraphElement>('daily-feedback')
let calendarMonth = new Date()
let calendarToken = 0
let dailyPending = false

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function renderCalendar(): void {
  const locale = document.documentElement.lang
  const first = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1, 12)
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const offset = (first.getDay() + 6) % 7
  const today = localDay(new Date())
  const dayLabel = new Intl.DateTimeFormat(locale, { dateStyle: 'long' })
  const dayNumber = new Intl.NumberFormat(locale)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' })

  byId('daily-month').textContent = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(first)
  byId('daily-weekdays').replaceChildren(...Array.from({ length: 7 }, (_, i) => {
    const label = document.createElement('span')
    label.textContent = weekday.format(new Date(2024, 0, 1 + i, 12))
    return label
  }))
  dailyDays.replaceChildren(...Array.from({ length: offset }, () => document.createElement('span')),
    ...Array.from({ length: count }, (_, i) => {
      const date = new Date(first.getFullYear(), first.getMonth(), i + 1, 12)
      const day = localDay(date)
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.date = day
      button.textContent = dayNumber.format(i + 1)
      button.setAttribute('aria-label', dayLabel.format(date))
      button.title = dayLabel.format(date)
      if (day === today) button.setAttribute('aria-current', 'date')
      button.addEventListener('click', () => void openDaily(day))
      return button
    }))
  dailyFeedback.textContent = ''
  void markCalendarDays()
}

async function markCalendarDays(): Promise<void> {
  const root = currentVault()?.path
  if (!root) return
  const token = ++calendarToken
  const month = localDay(calendarMonth).slice(0, 7)
  try {
    const { days } = await request('vault.dailyMonth', { root, month })
    if (token !== calendarToken || dailyPopover.hidden || currentVault()?.path !== root) return
    const existing = new Set(days)
    for (const button of dailyDays.querySelectorAll<HTMLButtonElement>('button')) {
      const hasNote = existing.has(button.dataset.date!)
      button.toggleAttribute('data-has-note', hasNote)
      button.setAttribute('aria-label', hasNote ? t('day_has_note', { date: button.title }) : button.title)
    }
    dailyFeedback.textContent = ''
  } catch {
    if (token === calendarToken && !dailyPopover.hidden && currentVault()?.path === root) dailyFeedback.textContent = t('daily_month_failed')
  }
}

keepPopover(dailyPopover, dailyOpen)
dailyOpen.addEventListener('click', () => {
  if (!dailyPopover.hidden) {
    closePopover(dailyPopover, dailyOpen)
    return
  }
  calendarMonth = new Date()
  renderCalendar()
  placePopover(dailyPopover, dailyOpen)
  dailyDays.querySelector<HTMLElement>('[aria-current="date"]')?.focus()
})

for (const [id, step] of [['daily-prev', -1], ['daily-next', 1]] as const) {
  byId(id).addEventListener('click', () => {
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + step, 1, 12)
    renderCalendar()
    placePopover(dailyPopover, dailyOpen)
  })
}
byId('daily-today').addEventListener('click', () => void openDaily(localDay(new Date())))

async function openDaily(date: string): Promise<void> {
  const root = currentVault()?.path
  if (!root || dailyPending) return
  dailyPending = true
  closePopover(dailyPopover, dailyOpen)
  dailyOpen.focus()
  try {
    const { path, created } = await request('vault.daily', { root, date })
    if (currentVault()?.path !== root) return
    if (created) await openCreatedNote(root, path)
    else await openNote(root, noteEntry(path))
  } catch {
    if (currentVault()?.path === root) say(t('daily_failed'))
  } finally {
    dailyPending = false
  }
}

async function openCreatedNote(root: string, path: string): Promise<void> {
  facetRequest = null
  void renderTree()
  await openNote(root, noteEntry(path))
}

// ── Быстрый переход ────────────────────────────────────────────────────────

const switcherInput = byId<HTMLInputElement>('switcher-input')
const switcherResults = byId<HTMLUListElement>('switcher-results')
const switcherHint = byId<HTMLParagraphElement>('switcher-hint')
let switcherHits: NoteHit[] = []
let switcherIndex = 0
let switcherToken = 0
let switcherTimer = 0
let switcherPending = false

function showSwitcher(): void {
  if (!currentVault()) return
  if (!switcherDialog.open) {
    switcherInput.value = ''
    switcherDialog.showModal()
    queueSwitcher(0)
  }
  switcherInput.focus()
}

byId('switcher-open').addEventListener('click', showSwitcher)
switcherInput.addEventListener('input', () => queueSwitcher(80))
switcherDialog.addEventListener('close', () => {
  if (switcherDialog.open) return
  clearTimeout(switcherTimer)
  ++switcherToken
})

function queueSwitcher(delay: number): void {
  clearTimeout(switcherTimer)
  const token = ++switcherToken
  switcherPending = true
  switcherHits = []
  switcherResults.replaceChildren()
  switcherInput.removeAttribute('aria-activedescendant')
  switcherHint.textContent = ''
  switcherTimer = window.setTimeout(() => void runSwitcher(token), delay)
}

function markLetters(element: HTMLElement, name: string, query: string): void {
  if (!query) {
    element.textContent = name
    return
  }
  const fold = (value: string) => value.toLowerCase().replaceAll('ё', 'е')
  const letters = [...fold(query.normalize('NFC'))]
  let i = 0
  let pending = ''
  for (const char of name.normalize('NFC')) {
    if (fold(char) === letters[i]) {
      if (pending) element.append(pending)
      pending = ''
      const mark = document.createElement('mark')
      mark.textContent = char
      element.append(mark)
      i++
    } else pending += char
  }
  if (pending) element.append(pending)
}

async function runSwitcher(token: number): Promise<void> {
  const root = currentVault()?.path
  if (!root || !switcherDialog.open || token !== switcherToken) return
  const query = switcherInput.value.trim()
  try {
    const { results } = await request('vault.switcher', { root, query })
    if (!switcherDialog.open || token !== switcherToken || currentVault()?.path !== root) return
    switcherHits = results
    switcherResults.replaceChildren(...results.map((hit, i) => {
      const row = document.createElement('li')
      row.className = 'node'
      row.id = `switcher-hit-${i}`
      row.setAttribute('role', 'option')
      const label = document.createElement('span')
      label.className = 'label'
      markLetters(label, hit.name, query)
      row.append(label)
      if (hit.folder) {
        const folder = document.createElement('span')
        folder.className = 'meta result-meta'
        folder.textContent = hit.folder
        row.append(folder)
      }
      row.addEventListener('click', () => selectSwitcher(i))
      return row
    }))
    setSwitcherIndex(0)
    switcherHint.textContent = results.length ? '' : t('no_results')
  } catch {
    if (switcherDialog.open && token === switcherToken) switcherHint.textContent = t('search_failed')
  } finally {
    if (token === switcherToken) switcherPending = false
  }
}

function setSwitcherIndex(index: number): void {
  if (!switcherHits.length) return
  switcherIndex = (index + switcherHits.length) % switcherHits.length
  for (let i = 0; i < switcherResults.children.length; i++) {
    switcherResults.children[i].setAttribute('aria-selected', String(i === switcherIndex))
  }
  const row = switcherResults.children[switcherIndex]
  switcherInput.setAttribute('aria-activedescendant', row.id)
  row.scrollIntoView({ block: 'nearest' })
}

function selectSwitcher(index: number): void {
  const hit = switcherHits[index]
  const root = currentVault()?.path
  if (!hit || !root || !switcherDialog.open) return
  switcherDialog.close()
  void openNote(root, noteEntry(hit.path))
}

async function submitSwitcher(): Promise<void> {
  if (switcherPending) {
    clearTimeout(switcherTimer)
    const token = ++switcherToken
    await runSwitcher(token)
    if (token !== switcherToken) return
  }
  selectSwitcher(switcherIndex)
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
  if (event.isComposing) return
  const dialog = dialogs.find((candidate) => candidate.open)
  if (dialog) {
    if (key === 'escape') {
      event.preventDefault()
      dialog.close()
    } else if (dialog === captureDialog && event.metaKey && key === 'enter') {
      event.preventDefault()
      void saveCapture()
    } else if (dialog === switcherDialog && event.target === switcherInput) {
      if (key === 'arrowdown' || key === 'arrowup') {
        event.preventDefault()
        setSwitcherIndex(switcherIndex + (key === 'arrowdown' ? 1 : -1))
      } else if (key === 'enter') {
        event.preventDefault()
        void submitSwitcher()
      }
    }
    return
  }
  // event.code не зависит от раскладки: на русской ⌘O даёт key «щ», но code «KeyO».
  const physical = (letter: string) => event.code === `Key${letter.toUpperCase()}` || key === letter
  if (event.metaKey && !event.altKey && (physical('o') || physical('p')) && currentVault()) {
    event.preventDefault()
    showSwitcher()
    return
  }
  if (mod && physical('f') && currentVault()) {
    event.preventDefault()
    showTab('notes')
    searchInput.focus()
    searchInput.select()
  } else if ((mod && (event.code === 'BracketLeft' || event.key === '[')) || (event.altKey && event.key === 'ArrowLeft')) {
    if (history.length === 0) return
    event.preventDefault()
    goBack()
  } else if (event.ctrlKey && physical('h')) {
    event.preventDefault()
    toggleHelp()
  } else if (event.key === 'F2') {
    event.preventDefault()
    void orca.storage.set(LANG_KEY, cycleLang())
    refreshText()
  } else if (event.key === 'Escape') {
    menu.hidden = true
    help.hidden = true
    if (!dailyPopover.hidden) {
      closePopover(dailyPopover, dailyOpen)
      dailyOpen.focus()
    }
    if (!templatesMenu.hidden) {
      closePopover(templatesMenu, newNote)
      newNote.focus()
    }
    confirmBox.hidden = true
  }
})


// После смены языка заново рисуем всё, где есть текст.
function refreshText(): void {
  applyLocale()
  setInboxCount(inboxCount)
  if (!dailyPopover.hidden) renderCalendar()
  searchFacetData = null
  say('')
  render()
  if (viewing) {
    renderNote(viewing, noteText, true)
    void renderLinks()
    if (mentionsPanel.open) void renderMentions()
  }
}

void (async () => {
  const lang = await orca.storage.get(LANG_KEY)
  if (typeof lang === 'string') setLang(lang)
  const agent = await orca.storage.get(INBOX_AGENT_KEY).catch(() => undefined)
  if (typeof agent === 'string' && isAgentKind(agent)) inboxAgent.value = agent
  const preferences = await orca.storage.get(GRAPH_PREFS_KEY).catch(() => undefined)
  if (preferences && typeof preferences === 'object') {
    graphColorSelect.value = graphColor('colorBy' in preferences ? preferences.colorBy : null)
    graphArrows.checked = 'arrows' in preferences && preferences.arrows === true
    graphUnresolved.checked = 'unresolved' in preferences && preferences.unresolved === true
    graph.style(graphColor(graphColorSelect.value), graphArrows.checked)
  }
  const saved = (await orca.storage.get(STATE_KEY)) as VaultState | null
  if (saved) state = saved
  applyLocale()
  render()
})()
