// Панель Obsidian для Orca (macOS): хранилища, дерево заметок, поиск, граф и просмотр заметки.
// Файлы читает воркер (src/worker.ts); здесь только интерфейс. Список хранилищ — в storage:own.
import { addVault, emptyState, removeVault, selectVault, type Vault, type VaultState } from './vaults.ts'
import type { Entry } from './tree.ts'
import { layout } from './graph.ts'
import { headingAnchor, IMAGE_EXT, parseBlocks, parseFrontmatter, parseInline, type Block, type Inline, type ListItem, type Properties } from './markdown.ts'
import { cycleLang, setLang, t, type Key } from './i18n.ts'
import { highlight } from './highlight.ts'
import { suggest, type Suggestion, type SuggestOption } from './suggest.ts'
import type { Events, HealthIssue, HealthKind, Input, NoteHit, Output, RequestName } from './protocol.ts'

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
const graphReset = byId<HTMLButtonElement>('graph-reset')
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
const menu = byId<HTMLDivElement>('ctx')
const help = byId<HTMLElement>('help')
const moveDialog = byId<HTMLDialogElement>('move-dialog')
const captureDialog = byId<HTMLDialogElement>('capture-dialog')
const switcherDialog = byId<HTMLDialogElement>('switcher-dialog')
const dialogs = [moveDialog, captureDialog, switcherDialog]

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
let creating: { dir: string; kind: 'folder' | 'note' } | null = null
// Ответы воркера приходят асинхронно: рисуем только ответ на последний запрос.
let treeToken = 0
let graphToken = 0
let linksToken = 0
let searchToken = 0
let noteToken = 0
let refreshToken = 0
let healthToken = 0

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
    for (const filter of searchFilters) filter.options = []
    resetSearch()
    syncSearchView()
    tree.scrollTop = 0
    healthResults.replaceChildren()
    healthSummary.textContent = ''
    graphFolder.replaceChildren()
    for (const dialog of dialogs) if (dialog.open) dialog.close()
    menu.hidden = true
    pendingChanges.clear()
    graphSvg.replaceChildren()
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
  for (const id of ['switcher-open', 'capture-open', 'daily-open']) byId<HTMLButtonElement>(id).disabled = !current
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
function noteRow(root: string, entry: Entry, meta = '', support?: { text: string | null; query?: string }): HTMLLIElement {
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
  markMatches(label, stripMd(entry.name), support?.query ?? '')
  row.append(spacer, svgIcon(FILE_TEXT, 'ico'))
  if (support?.text != null) {
    const content = document.createElement('span')
    const snippet = document.createElement('span')
    content.className = 'label result-content'
    snippet.className = 'result-snippet'
    markMatches(snippet, support.text, support.query ?? '')
    content.append(label, snippet)
    row.append(content)
  } else row.append(label)
  if (meta) {
    const hint = document.createElement('span')
    hint.className = 'meta result-meta'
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
    const { path } = await request('vault.create', { root, dir, kind, name: trimmed })
    if (currentVault()?.path !== root) return
    creating = null
    say(t(kind === 'folder' ? 'folder_created' : 'note_created'))
    if (kind === 'folder') selectedDir = path
    updatePanePath()
    await renderTree()
    if (kind === 'note') await openNote(root, noteEntry(path))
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

type SearchFilter = {
  input: HTMLInputElement
  list: HTMLUListElement
  clear: HTMLButtonElement
  selected: SuggestOption | null
  options: readonly SuggestOption[]
  matches: Suggestion[]
  active: number
  draft: boolean
  expanded: boolean
}

const filterTemplate = byId<HTMLTemplateElement>('search-filter-template')
const searchFilters = ([
  ['folder', 'field_folder'], ['tag', 'field_tag'], ['status', 'field_status'],
] as const).map(([kind, labelKey]): SearchFilter => {
  const wrapper = filterTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement
  const input = wrapper.querySelector('input')!
  const list = wrapper.querySelector('ul')!
  const clear = wrapper.querySelector('button')!
  input.id = `search-${kind}`
  input.dataset.i18nPlaceholder = input.dataset.i18nAria = labelKey
  input.setAttribute('aria-controls', list.id = `${input.id}-suggestions`)
  filterTemplate.before(wrapper)
  const filter: SearchFilter = {
    input, list, clear, selected: null, options: [], matches: [], active: 0, draft: false, expanded: false,
  }
  input.addEventListener('input', () => {
    filter.draft = filter.expanded = true
    if (updateSuggestions(filter)) queueSearch()
    else syncSearchView()
    const root = currentVault()?.path
    if (root && searchFacetData === null) void refreshSearchFacets()
  })
  input.addEventListener('focus', () => {
    if (!filter.draft) return
    filter.expanded = true
    if (updateSuggestions(filter)) queueSearch()
  })
  input.addEventListener('blur', () => {
    if (filter.selected && filter.draft) setFilter(filter, filter.selected)
    else closeSuggestions(filter)
  })
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || list.hidden) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeSuggestions(filter)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      filter.active = (filter.active + step + filter.matches.length) % filter.matches.length
      markActiveSuggestion(filter)
      list.children[filter.active].scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      if (event.key === 'Enter') event.preventDefault()
      chooseSuggestion(filter, filter.active)
    }
  })
  // Клик по строке не должен сначала вызвать blur и удалить саму строку.
  list.addEventListener('mousedown', (event) => event.preventDefault())
  list.addEventListener('click', (event) => {
    const option = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
    if (option) chooseSuggestion(filter, Number(option.dataset.index))
  })
  clear.addEventListener('click', () => {
    input.focus()
    setFilter(filter, null)
    queueSearch()
  })
  return filter
})
const [searchFolder, searchTag, searchStatus] = searchFilters
let searchFacetData: Output<'vault.facets'> | null = null
let searchTimer = 0
let treeBeforeSearch = 0

function syncFilter(filter: SearchFilter): void {
  filter.clear.hidden = filter.input.value === ''
  filter.input.toggleAttribute('data-active', filter.selected !== null)
  filter.input.setAttribute('aria-expanded', String(!filter.list.hidden))
  if (filter.list.hidden) filter.input.removeAttribute('aria-activedescendant')
}

function closeSuggestions(filter: SearchFilter): void {
  filter.expanded = false
  filter.list.hidden = true
  syncFilter(filter)
}

function setFilter(filter: SearchFilter, selected: SuggestOption | null): void {
  filter.selected = selected
  filter.draft = false
  filter.input.value = selected?.label ?? ''
  closeSuggestions(filter)
}

function chooseSuggestion(filter: SearchFilter, index: number): void {
  const choice = filter.matches[index]
  if (!choice) return
  const changed = filter.selected?.value !== choice.value
  setFilter(filter, choice)
  if (changed) queueSearch()
}

function markActiveSuggestion(filter: SearchFilter): void {
  for (const [i, row] of Array.from(filter.list.children).entries()) {
    row.setAttribute('aria-selected', String(i === filter.active))
  }
  filter.input.setAttribute('aria-activedescendant', filter.list.children[filter.active].id)
}

function updateSuggestions(filter: SearchFilter): boolean {
  if (!filter.draft) return false
  const previous = filter.selected?.value
  const { exact, matches } = suggest(filter.options, filter.input.value)
  filter.selected = exact
  filter.matches = matches
  filter.list.hidden = !filter.expanded || !matches.length
  if (!filter.list.hidden) {
    const active = matches.findIndex(({ value }) => value === exact?.value)
    filter.active = Math.max(0, active)
    filter.list.replaceChildren(...matches.map(({ label, start, end }, i) => {
      const row = document.createElement('li')
      const mark = document.createElement('mark')
      row.id = `${filter.list.id}-${i}`
      row.dataset.index = String(i)
      row.setAttribute('role', 'option')
      row.title = label
      mark.textContent = label.slice(start, end)
      row.append(label.slice(0, start), mark, label.slice(end))
      return row
    }))
    markActiveSuggestion(filter)
  }
  syncFilter(filter)
  return previous !== exact?.value
}

async function refreshSearchFacets(): Promise<void> {
  const root = currentVault()?.path
  if (!root) return
  const pending = facets(root)
  try {
    const data = await pending
    if (facetRequest?.promise !== pending || currentVault()?.path !== root || searchFacetData === data) return
    searchFacetData = data
    searchFolder.options = [{ value: '', label: t('root_folder') }, ...data.folders.filter(Boolean).map((value) => ({ value, label: value }))]
    searchTag.options = data.tags.map((value) => ({ value, label: value }))
    searchStatus.options = data.statuses.map((value) => ({ value, label: value }))
    if (searchFolder.selected?.value === '' && !searchFolder.draft) setFilter(searchFolder, searchFolder.options[0])
    let changed = false
    for (const filter of searchFilters) if (updateSuggestions(filter)) changed = true
    if (changed) queueSearch()
  } catch {
    if (currentVault()?.path === root && tab === 'notes') say(t('facets_failed'))
  }
}

function syncSearchView(): boolean {
  const active = Boolean(searchInput.value.trim() || searchFilters.some((filter) => filter.selected !== null))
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
  if (!syncSearchView()) return
  if (delay) searchTimer = window.setTimeout(() => void runSearch(), delay)
  else void runSearch()
}

function resetSearch(): void {
  searchInput.value = ''
  for (const filter of searchFilters) setFilter(filter, null)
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
  setFilter(searchTag, { value, label: value })
  showTab('notes')
  queueSearch()
}

function markMatches(element: HTMLElement, text: string, query: string): void {
  if (!query) {
    element.textContent = text
    return
  }
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let end = 0
  for (const match of text.matchAll(new RegExp(literal, 'giu'))) {
    const start = match.index
    if (start > end) element.append(text.slice(end, start))
    const mark = document.createElement('mark')
    mark.textContent = match[0]
    element.append(mark)
    end = start + match[0].length
  }
  if (end < text.length) element.append(text.slice(end))
}

async function runSearch(): Promise<void> {
  clearTimeout(searchTimer)
  const root = currentVault()?.path
  const query = searchInput.value.trim()
  const folder = searchFolder.selected?.value ?? null
  const tag = searchTag.selected?.value ?? null
  const status = searchStatus.selected?.value ?? null
  const token = ++searchToken
  if (!syncSearchView() || !root) return
  try {
    const { results } = await request('vault.search', { root, query, folder, tag, status })
    if (token !== searchToken || currentVault()?.path !== root) return
    const scrollTop = searchResults.scrollTop
    searchCount.textContent = t('search_count', { count: String(results.length) })
    searchResults.replaceChildren(...(results.length
      ? results.map((r) => noteRow(root, noteEntry(r.path), r.folder, { text: r.snippet, query }))
      : [infoRow(t('no_results'))]))
    searchResults.scrollTop = scrollTop
    markCurrent()
  } catch {
    if (token !== searchToken || currentVault()?.path !== root) return
    searchCount.textContent = ''
    searchResults.replaceChildren(infoRow(t('search_failed')))
  }
}

// ── Проблемы ──────────────────────────────────────────────────────────────

const HEALTH_LABELS = {
  'broken-image': 'health_broken_image',
  'broken-link': 'health_broken_link',
  'wiki-image': 'health_wiki_image',
  orphan: 'health_orphan',
} satisfies Record<HealthKind, Key>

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
      const list = document.createElement('ul')
      list.className = 'tree'
      for (const issue of rows) {
        const line = issue.line ? t('health_line', { line: String(issue.line) }) : ''
        list.append(noteRow(root, noteEntry(issue.note), line, issue.target ? { text: issue.target } : undefined))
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
for (const control of [graphDepth, graphFolder, graphHubs]) {
  control.addEventListener('change', () => void renderGraph())
}

async function renderGraph(): Promise<void> {
  const token = ++graphToken
  for (const seg of document.querySelectorAll<HTMLButtonElement>('.seg[data-scope]')) {
    seg.setAttribute('aria-checked', String(seg.dataset.scope === graphScope))
  }
  const root = currentVault()?.path
  const focus = graphScope === 'local' ? (viewing?.entry.path ?? null) : null
  byId('graph-depth-control').hidden = graphScope !== 'local'
  graphFolder.hidden = graphScope !== 'global'
  if (!root || (graphScope === 'local' && !focus)) {
    graphSvg.replaceChildren()
    graphSvg.style.display = 'none'
    graphReset.disabled = true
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
    const hideHubs = graphHubs.checked
    const data = await request('vault.graph', { root, focus, depth, folder, hideHubs })
    if (token !== graphToken || tab !== 'graph' || currentVault()?.path !== root) return
    graphSvg.style.display = ''
    graphReset.disabled = false
    drawGraph(root, data, JSON.stringify([root, focus, depth, folder, hideHubs]))
    const shown = String(data.focus === null ? data.nodes.length : data.nodes.length - 1)
    graphHint.textContent =
      data.edges.length === 0
        ? t('graph_empty')
        : data.focus === null
          ? t('graph_global_hint', { shown, total: String(data.total) })
          : t('graph_local_hint', { shown })
  } catch {
    if (token !== graphToken || tab !== 'graph' || currentVault()?.path !== root) return
    graphSvg.replaceChildren()
    graphSvg.style.display = 'none'
    graphReset.disabled = true
    graphHint.textContent = t('graph_failed')
  }
}

type GraphView = { width: number; height: number; x: number; y: number; zoom: number; key: string }
let graphView: GraphView | null = null
let drag: { id: number; x: number; y: number; moved: boolean } | null = null
let dragged = false

function applyGraphView(view: GraphView): void {
  graphSvg.setAttribute('viewBox', `${view.x} ${view.y} ${view.width / view.zoom} ${view.height / view.zoom}`)
}

graphReset.addEventListener('click', () => {
  if (!graphView) return
  graphView.x = graphView.y = 0
  graphView.zoom = 1
  applyGraphView(graphView)
})

graphSvg.addEventListener('wheel', (event) => {
  const view = graphView
  if (!view || drag) return
  const rect = graphSvg.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  event.preventDefault()
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1)
  const zoom = Math.min(8, Math.max(0.5, view.zoom * Math.exp(-delta / 500)))
  const shift = 1 / view.zoom - 1 / zoom
  view.x += ((event.clientX - rect.left) / rect.width) * view.width * shift
  view.y += ((event.clientY - rect.top) / rect.height) * view.height * shift
  view.zoom = zoom
  applyGraphView(view)
}, { passive: false })

graphSvg.addEventListener('pointerdown', (event) => {
  if (drag || event.button !== 0) return
  dragged = false
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
})
graphSvg.addEventListener('pointermove', (event) => {
  if (!drag || event.pointerId !== drag.id || !graphView) return
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  const rect = graphSvg.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  if (!drag.moved) {
    drag.moved = true
    graphSvg.setPointerCapture(event.pointerId)
    graphSvg.classList.add('dragging')
  }
  drag.x = event.clientX
  drag.y = event.clientY
  graphView.x -= dx * graphView.width / (rect.width * graphView.zoom)
  graphView.y -= dy * graphView.height / (rect.height * graphView.zoom)
  applyGraphView(graphView)
})
function stopDrag(event: PointerEvent): void {
  if (drag?.id !== event.pointerId) return
  dragged = drag.moved
  drag = null
  graphSvg.classList.remove('dragging')
}
window.addEventListener('pointerup', stopDrag)
graphSvg.addEventListener('pointercancel', stopDrag)
graphSvg.addEventListener('lostpointercapture', stopDrag)

function drawGraph(root: string, data: Output<'vault.graph'>, key: string): void {
  const width = Math.max(200, Math.round(graphSvg.getBoundingClientRect().width) || 300)
  const height = Math.round(Math.min(560, Math.max(260, width * 0.95)))
  if (graphView?.key !== key || graphView.width !== width || graphView.height !== height) {
    graphView = { width, height, x: 0, y: 0, zoom: 1, key }
  }
  applyGraphView(graphView)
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
    g.setAttribute('role', 'button')
    g.setAttribute('tabindex', '0')
    g.setAttribute('aria-label', node.name)
    const open = () => void openNote(root, { name: node.name, path: node.path, dir: false })
    g.addEventListener('click', (event) => { if (event.detail === 0 || (!dragged && !drag?.moved)) open() })
    g.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        open()
      }
    })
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
  graphSvg.classList.remove('hovering')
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
    }
    renderNote(viewing, text, sameNote)
    markCurrent()
    void renderLinks()
    if (tab === 'graph' && graphScope === 'local') void renderGraph()
    if (options.heading) scrollToHeading(options.heading)
    else {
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
  const blocks = parseBlocks(text)
  viewerBody.replaceChildren(...renderBlocks(blocks, { root: opened.root, path: opened.entry.path, dependencies: noteDependencies }))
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

function scrollToHeading(section: string): void {
  const anchor = headingAnchor(section)
  const target = Array.from(viewerBody.querySelectorAll<HTMLElement>(':scope > [data-anchor]'))
    .find((node) => node.dataset.anchor === anchor)
  target?.scrollIntoView({ block: 'start' })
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

function embedNode(part: Extract<Inline, { kind: 'embed' }>, ctx: RenderContext): HTMLElement {
  const { target, label } = part
  const { name: noteName, heading } = splitTarget(target)
  if (ctx.embedded || !noteName) return wikiButton(ctx, label, target)
  const frame = document.createElement('span')
  frame.className = 'note-embed'
  const title = document.createElement('span')
  title.className = 'embed-title'
  title.append(wikiButton(ctx, label, target))
  frame.append(title)
  void request('vault.embed', { root: ctx.root, from: ctx.path, target }).then(({ path, name, text }) => {
    if (!frame.isConnected) return
    if (!path || path === ctx.path) {
      frame.replaceWith(wikiButton(ctx, label, target))
      return
    }
    ctx.dependencies.add(path)
    title.replaceChildren(wikiButton(ctx, label === target && !heading ? name : label, target, path))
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
  }).catch(() => frame.replaceWith(wikiButton(ctx, label, target)))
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
    if (currentVault()?.path !== root || !pendingChanges.size) return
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

const dailyOpen = byId<HTMLButtonElement>('daily-open')
dailyOpen.addEventListener('click', async () => {
  const root = currentVault()?.path
  if (!root) return
  dailyOpen.disabled = true
  const today = new Date()
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  try {
    const { path, created } = await request('vault.daily', { root, date })
    if (currentVault()?.path !== root) return
    if (created) await openCreatedNote(root, path)
    else await openNote(root, noteEntry(path))
  } catch {
    if (currentVault()?.path === root) say(t('daily_failed'))
  } finally {
    dailyOpen.disabled = !currentVault()
  }
})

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
  searchFacetData = null
  say('')
  render()
  if (viewing) {
    renderNote(viewing, noteText, true)
    void renderLinks()
  }
}

void (async () => {
  const lang = await orca.storage.get(LANG_KEY)
  if (typeof lang === 'string') setLang(lang)
  const saved = (await orca.storage.get(STATE_KEY)) as VaultState | null
  if (saved) state = saved
  applyLocale()
  render()
})()
