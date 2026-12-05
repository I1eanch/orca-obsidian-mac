import { applyLocale, setLang, t } from './i18n.ts'
import { createGraphView, graphColor, graphHint } from './graph-view.ts'
import { createSuggestField } from './suggest-field.ts'
import type { Events, GraphTabState, Input, Output, RequestName } from './protocol.ts'

type TextContent = { kind: 'text'; text: string }
type Snapshot = { content: TextContent }
type OrcaEditor = {
  locale?: string
  storage: { get(key: string): Promise<unknown> }
  plugin: {
    request<K extends RequestName>(name: K, input: Input<K>): Promise<Output<K>>
    on<K extends keyof Events>(name: K, handler: (payload: Events[K]) => void): void
  }
  document: {
    session?<T>(options: { decode(content: TextContent): T }): Promise<{ value: T; onReplace(handler: (value: T) => void): void }>
    get(): Promise<Snapshot>
    onDidChange(handler: (snapshot: Snapshot) => void): void
  }
}

const frame = window as unknown as { orca: OrcaEditor }
const orca = frame.orca
const byId = <T extends Element>(id: string) => document.getElementById(id) as unknown as T
const hint = byId<HTMLElement>('graph-hint')
const feedback = byId<HTMLElement>('graph-feedback')
const depth = byId<HTMLSelectElement>('graph-depth')
const hubs = byId<HTMLInputElement>('graph-hubs')
const color = byId<HTMLSelectElement>('graph-color')
const arrows = byId<HTMLInputElement>('graph-arrows')
const unresolved = byId<HTMLInputElement>('graph-unresolved')
const nameFilter = byId<HTMLInputElement>('graph-highlight')
const toolbar = byId<HTMLFieldSetElement>('graph-toolbar')
const scopes = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-scope]'))
let state: GraphTabState | null = null
let highlighted: Set<string> | null = null
let graphToken = 0
let foldersToken = 0
let documentToken = 0

const folder = createSuggestField(byId('graph-folder-template'), 'graph-folder', 'field_folder', (value) => {
  if (!state) return
  state.folder = value
  void render()
})
const graph = createGraphView({
  svg: byId('graph'), legend: byId('graph-legend'), reset: byId('graph-reset'), fullHeight: true,
  async openNode(path) {
    const root = state?.root
    if (!root) return
    feedback.textContent = ''
    try {
      await orca.plugin.request('vault.openInOrca', { root, path })
    } catch (error) {
      if (state?.root === root) feedback.textContent = t(error instanceof Object && 'code' in error && error.code === 'unavailable'
        ? 'open_need_workspace' : 'open_failed')
    }
  },
})

graph.clear()

function normalizeRoot(path: string): string {
  return path.replace(/(?<=.)\/+$/, '')
}

function hasVault(saved: unknown, root: string): boolean {
  if (!saved || typeof saved !== 'object' || !('vaults' in saved) || !Array.isArray(saved.vaults)) return false
  return saved.vaults.some((vault: unknown) =>
    vault !== null && typeof vault === 'object' && 'path' in vault &&
    typeof vault.path === 'string' && normalizeRoot(vault.path) === root)
}

function decode(content: TextContent): GraphTabState | null {
  try {
    const value: Partial<GraphTabState> | null = JSON.parse(content.text)
    if (!value || typeof value.root !== 'string' || !value.root || (value.scope !== 'local' && value.scope !== 'global')) return null
    return {
      root: normalizeRoot(value.root), scope: value.scope,
      focus: typeof value.focus === 'string' ? value.focus : null,
      folder: typeof value.folder === 'string' ? value.folder : null,
      depth: value.depth === 2 ? 2 : 1,
      hideHubs: value.hideHubs !== false,
      colorBy: graphColor(value.colorBy),
      arrows: value.arrows === true,
      unresolved: value.unresolved === true,
      highlight: Array.isArray(value.highlight) ? value.highlight.filter((path) => typeof path === 'string') : undefined,
    }
  } catch {
    return null
  }
}

async function replace(next: GraphTabState | null): Promise<void> {
  const token = ++documentToken
  ++graphToken
  const sameRoot = next !== null && next.root === state?.root
  graph.cancelMotion()
  state = null
  toolbar.disabled = true
  if (!sameRoot) graph.clear()
  hint.textContent = ''
  feedback.textContent = ''
  // Файл может приехать из чужого репозитория. Доступ даёт список подключённых баз, не сам файл.
  if (next) {
    const saved = await orca.storage.get('vaultState').catch(() => undefined)
    if (token !== documentToken) return
    if (!hasVault(saved, next.root)) next = null
  }
  state = next
  toolbar.disabled = !next
  highlighted = next?.highlight ? new Set(next.highlight) : null
  graph.highlight(highlighted, nameFilter.value)
  if (next) {
    depth.value = String(next.depth ?? 1)
    hubs.checked = next.hideHubs !== false
    color.value = graphColor(next.colorBy)
    arrows.checked = next.arrows === true
    unresolved.checked = next.unresolved === true
    graph.style(graphColor(color.value), arrows.checked)
    folder.set(next.folder == null ? null : { value: next.folder, label: next.folder || t('root_folder') })
    folder.setOptions([])
    void loadFolders(next)
  }
  void render()
}

async function loadFolders(current: GraphTabState): Promise<void> {
  const token = ++foldersToken
  try {
    const { topFolders } = await orca.plugin.request('vault.facets', { root: current.root })
    if (state === current && token === foldersToken) folder.setOptions(topFolders.map((value) => ({ value, label: value || t('root_folder') })))
  } catch {
    if (state === current && token === foldersToken) feedback.textContent = t('facets_failed')
  }
}

async function render(): Promise<void> {
  const token = ++graphToken
  const current = state
  for (const button of scopes) {
    button.disabled = button.dataset.scope === 'local' && !current?.focus
    button.setAttribute('aria-checked', String(button.dataset.scope === current?.scope))
  }
  folder.element.hidden = current?.scope !== 'global'
  byId<HTMLElement>('graph-depth-control').hidden = current?.scope !== 'local'
  if (!current || current.scope === 'local' && !current.focus) {
    graph.clear()
    hint.textContent = t(current ? 'graph_pick_note' : 'graph_invalid')
    return
  }
  const { root, scope, focus, depth, folder: selectedFolder, hideHubs } = current
  const input: Input<'vault.graph'> = {
    root, focus: scope === 'local' ? focus ?? null : null,
    depth: depth ?? 1, folder: scope === 'global' ? selectedFolder ?? null : null,
    hideHubs: hideHubs !== false, unresolved: current.unresolved === true,
  }
  try {
    const data = await orca.plugin.request('vault.graph', input)
    if (token !== graphToken) return
    graph.draw(data, JSON.stringify(input), input.focus ? root : undefined)
    hint.textContent = graphHint(data)
  } catch {
    if (token !== graphToken) return
    graph.clear()
    hint.textContent = t('graph_failed')
  }
}

for (const button of scopes) button.addEventListener('click', () => {
  if (!state) return
  state.scope = button.dataset.scope === 'local' ? 'local' : 'global'
  void render()
})
depth.addEventListener('change', () => {
  if (!state) return
  state.depth = depth.value === '2' ? 2 : 1
  void render()
})
hubs.addEventListener('change', () => {
  if (!state) return
  state.hideHubs = hubs.checked
  void render()
})
for (const control of [color, arrows]) control.addEventListener('change', () => {
  if (!state) return
  state.colorBy = graphColor(color.value)
  state.arrows = arrows.checked
  graph.style(state.colorBy, state.arrows)
})
unresolved.addEventListener('change', () => {
  if (!state) return
  state.unresolved = unresolved.checked
  void render()
})
nameFilter.addEventListener('input', () => graph.highlight(highlighted, nameFilter.value))
orca.plugin.on('vault.changed', ({ root }) => {
  if (state?.root !== root) return
  void render()
  void loadFolders(state)
})

void (async () => {
  try {
    const lang = await orca.storage.get('lang').catch(() => undefined)
    if (typeof lang === 'string') setLang(lang)
    else if (orca.locale) setLang(orca.locale.split('-')[0])
    applyLocale()
    // Настройки принадлежат представлению, а не буферу документа Orca.
    if (orca.document.session) {
      const session = await orca.document.session({ decode })
      session.onReplace((value) => void replace(value))
      void replace(session.value)
    } else {
      orca.document.onDidChange(({ content }) => void replace(decode(content)))
      if (!documentToken) {
        const { content } = await orca.document.get()
        if (!documentToken) void replace(decode(content))
      }
    }
  } catch {
    hint.textContent = t('graph_invalid')
  }
})()
