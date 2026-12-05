// Панель работает с файлами только через запросы доверенного воркера.
import { execFile, spawn } from 'node:child_process'
import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { isInside, toEntries, type Entry } from './tree.ts'
import { globalGraph, localGraph, noteName, resolveTarget, type LinkIndex } from './links.ts'
import { IMAGE_EXT } from './markdown.ts'
import { VaultCache } from './vault-cache.ts'
import { embedNote, vaultHealth } from './vault-content.ts'
import { entryStat, existing, NOTE_EXT, pathKey, relativeTarget, vaultError, vaultPath, visiblePath } from './vault-files.ts'
import { captureNote, createEntry, dailyNote, graphTabState, moveFile, toggleTask, writeGraphTab } from './vault-write.ts'
import { noteFacets, switchNotes } from './search.ts'
import { dailyMonth, fromTemplate, listTemplates } from './vault-collections.ts'
import { findMentions, linkMention } from './mentions.ts'
import { checkAgent, scheduleSync, syncAutomation, syncCron, type AutomationHost } from './sync-automation.ts'
import { syncPrompt, VaultSync } from './vault-sync.ts'
import type { AgentKind, Events, Input, Output, RequestName } from './protocol.ts'

type PanelContext = { panel: { id: string } }
type RootRequest = Exclude<RequestName, 'vault.pickFolder'>
type Workspace = { id: string; path: string; hostId: string | null }

const MAX_RESPONSE_BYTES = 1024 * 1024
const GLOBAL_GRAPH_LIMIT = 150
const LOCAL_GRAPH_LIMIT = 80
// Ответ plugin.request — до 1 МиБ JSON: 600 000 байт дают ~800 КБ base64.
const IMAGE_CHUNK_BYTES = 600_000
const MAX_IMAGE_BYTES = 25 * 1024 * 1024
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

const IS_MAC = process.platform === 'darwin'

function noteEntry(index: LinkIndex, i: number): Entry {
  return { name: noteName(index.files[i].rel), path: index.files[i].path, dir: false }
}

function noteInVault(root: string, value: string): string {
  const file = vaultPath(root, value)
  if (!NOTE_EXT.test(file)) throw vaultError('invalid_params', 'not a note in vault')
  return file
}

// Markdown сначала ищет рядом с заметкой, wikilink — от корня, затем по имени.
function resolveImage(cache: VaultCache, note: string, src: string, wiki: boolean): string | null {
  if (wiki) return cache.wikiImage(src) ?? null
  const { root } = cache
  const href = src.replace(/\\/g, '/').replace(/^\/+/, '')
  const near = relativeTarget(note, href)?.path
  if (near && isInside(root, near) && IMAGE_EXT.test(near) && entryStat(near)?.isFile()) return near
  let rel = href.split(/[?#]/, 1)[0]
  try {
    rel = decodeURIComponent(rel)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
  }
  return cache.wikiImage(rel) ?? null
}

export default function activate(orca: {
  panels: {
    handle(name: string, handler: (input: never, ctx: PanelContext) => unknown): unknown
    post(event: string, payload: unknown, options?: { panel?: string }): void
  }
  host: AutomationHost & {
    call(method: 'workspace.list', params: Record<string, never>): Promise<{ workspaces: Workspace[] }>
    call(method: 'workspace.open', params: { workspaceId: string }): Promise<unknown>
    call(method: 'editor.open', params: { workspaceId: string; path: string }): Promise<unknown>
    call(method: 'agent.launch', params: { workspaceId: string; agent: AgentKind; prompt: string }): Promise<{ terminalId: string }>
    call(method: 'statusBar.update', params: { id: string; text: string; visible: boolean; tone: 'warning' | 'neutral' }): Promise<unknown>
  }
}): void {
  const vaults = new Map<string, VaultCache>()
  const sync = new VaultSync()
  const post = <K extends keyof Events>(event: K, payload: Events[K], options?: { panel?: string }) =>
    orca.panels.post(event, payload, options)
  let activeInbox: string | undefined
  async function updateInboxBar(count?: number) {
    try {
      const visible = count !== undefined && count > 0
      const text = count === undefined ? '' : `Входящие: ${count}`
      await orca.host.call('statusBar.update', { id: 'inbox', text, visible, tone: visible ? 'warning' : 'neutral' })
    } catch {
      // Строка состояния может быть недоступна вне desktop.
    }
  }
  void updateInboxBar()

  async function containingWorkspace(path: string): Promise<Workspace> {
    const { workspaces } = await orca.host.call('workspace.list', {})
    let nearest: Workspace | undefined
    for (const workspace of workspaces) {
      if ((workspace.hostId === null || workspace.hostId === 'local') && isInside(workspace.path, path) &&
        (!nearest || workspace.path.length > nearest.path.length)) nearest = workspace
    }
    if (!nearest) throw vaultError('unavailable', 'no workspace contains this vault path')
    return nearest
  }

  async function openEditor(workspace: Workspace, path: string): Promise<{ ok: true }> {
    await orca.host.call('workspace.open', { workspaceId: workspace.id })
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: relative(workspace.path, path) })
    return { ok: true }
  }
  const bounded = <T>(value: T): T => {
    if (Buffer.byteLength(JSON.stringify(value)) > MAX_RESPONSE_BYTES) {
      throw vaultError('too_large', 'response too large')
    }
    return value
  }
  function filesystemError(error: unknown): never {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw vaultError('conflict', 'already exists')
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') throw vaultError('invalid_params', 'path is missing or inaccessible')
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EXDEV') {
      throw vaultError('unavailable', 'filesystem operation unavailable')
    }
    throw error
  }
  function register<K extends RequestName>(
    name: K,
    handler: (input: Input<K>, ctx: PanelContext) => Output<K> | Promise<Output<K>>,
  ) {
    orca.panels.handle(name, (input: Input<K>, ctx) => {
      try {
        const value = handler(input, ctx)
        if (name === 'vault.imageChunk') return value
        return value instanceof Promise ? value.then(bounded, filesystemError) : bounded(value)
      } catch (error) {
        filesystemError(error)
      }
    })
  }
  function rooted<K extends RootRequest>(name: K, handler: (input: Input<K>, cache: VaultCache) => Output<K> | Promise<Output<K>>) {
    register(name, (input) => {
      if (typeof input?.root !== 'string' || !input.root.trim()) throw vaultError('invalid_params', 'expected vault root')
      const root = resolve(input.root)
      const key = pathKey(root)
      let cache = vaults.get(key)
      if (!cache) {
        existing(root, root, 'dir')
        cache = new VaultCache(root, (payload) => post('vault.changed', payload), (count) => {
          post('vault.inboxCount', { root, count })
          activeInbox ??= key
          if (activeInbox === key) void updateInboxBar(count)
        })
        vaults.set(key, cache)
      }
      return handler(input, cache)
    })
  }

  rooted('vault.list', (input, cache) => {
    const { root } = cache
    const dir = vaultPath(root, input.dir ?? '.')
    existing(root, dir, 'dir')
    void cache.index
    const raw = readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }))
    return toEntries(dir, raw, join)
  })

  rooted('vault.create', (input, cache) => createEntry(cache, input.dir, input.kind, input.name))
  rooted('vault.inbox', (_, cache) => {
    const inbox = cache.inbox
    activeInbox = pathKey(cache.root)
    void updateInboxBar(inbox.count)
    return inbox
  })
  rooted('vault.mentions', (input, cache) => ({ mentions: findMentions(cache, noteInVault(cache.root, input.path)) }))
  rooted('vault.linkMention', (input, cache) => linkMention(cache, input))
  rooted('vault.templates', (_, cache) => ({ templates: listTemplates(cache) }))
  rooted('vault.createFromTemplate', (input, cache) => fromTemplate(cache, input))
  rooted('vault.dailyMonth', (input, cache) => ({ days: dailyMonth(cache, input.month) }))

  rooted('vault.graphTab', async (input, { root }) => {
    const state = graphTabState(root, input)
    const workspace = await containingWorkspace(root)
    return openEditor(workspace, writeGraphTab(state))
  })

  rooted('vault.processInbox', async ({ agent }, { root }) => {
    checkAgent(agent)
    const workspace = await containingWorkspace(root)
    const folder = relative(workspace.path, root)
    const context = folder ? `Работай в папке хранилища ${JSON.stringify(folder)} относительно workspace.\n` : ''
    const prompt = context + 'Открой и прочитай `_Гайд_ведения_базы_для_агента.md` и `AGENTS.md`. ' +
      'Разбери «Входящие»: не больше 10 заметок за проход. ' +
      'Обнови `Входящие/_Индекс_входящих.md` и `База знаний/_Поисковый_индекс.md`. ' +
      'Оформляй картинки в формате из гайда. В конце коротко отчитайся о результате.'
    const { terminalId } = await orca.host.call('agent.launch', { workspaceId: workspace.id, agent, prompt })
    return { terminalId }
  })

  rooted('vault.syncStatus', async (input, { root }) => {
    const status = await sync.status(root, input.fetch === true)
    return { ...status, automation: await syncAutomation(orca.host, root) }
  })
  rooted('vault.syncNow', (_, { root }) => sync.run(root))
  rooted('vault.syncResolve', async ({ agent }, { root }) => {
    checkAgent(agent)
    const workspace = await containingWorkspace(root)
    return orca.host.call('agent.launch', { workspaceId: workspace.id, agent, prompt: syncPrompt(root) })
  })
  rooted('vault.syncSchedule', async (input, { root }) => {
    const cron = syncCron(input)
    const workspace = await containingWorkspace(root)
    return scheduleSync(orca.host, root, workspace.id, input, cron)
  })

  rooted('vault.search', (input, cache) => ({ results: cache.search.search(input) }))
  rooted('vault.switcher', (input, cache) => ({ results: switchNotes(cache.index.files, input.query) }))
  rooted('vault.facets', (_, cache) => noteFacets(cache.index.files, cache.folders))
  rooted('vault.health', (_, cache) => vaultHealth(cache.root, cache.index))
  rooted('vault.move', (input, cache) => moveFile(cache, input))
  rooted('vault.capture', (input, cache) => captureNote(cache, input))
  rooted('vault.daily', (input, cache) => dailyNote(cache, input.date))
  rooted('vault.toggleTask', (input, cache) => {
    const path = visiblePath(cache.root, input.path)
    if (!NOTE_EXT.test(path)) throw vaultError('invalid_params', 'not a note in vault')
    return toggleTask(cache, path, input)
  })
  rooted('vault.embed', (input, cache) => embedNote(cache.index, noteInVault(cache.root, input.from), input.target))

  rooted('vault.graph', (input, cache) => {
    const { index } = cache
    const focused = input.focus ? pathKey(noteInVault(cache.root, input.focus)) : null
    const focus = focused === null ? -1 : index.files.findIndex(({ path }) => pathKey(path) === focused)
    return focus >= 0 ? localGraph(index, focus, LOCAL_GRAPH_LIMIT, input) : globalGraph(index, GLOBAL_GRAPH_LIMIT, input)
  })

  // Ссылки заметки, обратные ссылки и имена ещё не созданных заметок.
  rooted('vault.links', (input, cache) => {
    const file = pathKey(noteInVault(cache.root, input.path))
    const { index } = cache
    const i = index.files.findIndex(({ path }) => pathKey(path) === file)
    if (i < 0) return { outgoing: [], backlinks: [], missing: [] }
    return {
      outgoing: index.out[i].map((j) => noteEntry(index, j)),
      backlinks: index.in[i].map((j) => noteEntry(index, j)),
      missing: index.missing[i]
    }
  })

  // [[имя]] или [[папка/имя]] — как разрешает Obsidian: путь, затем имя с самым коротким путём.
  rooted('vault.findNote', (input, { index }) => {
    const i = resolveTarget(index, input.name)
    return { path: i === undefined ? null : index.files[i].path }
  })

  rooted('vault.read', (input, { root }) => {
    const file = noteInVault(root, input.path)
    const stat = existing(root, file, 'file')
    if (stat.size > MAX_RESPONSE_BYTES) throw vaultError('too_large', 'note too large')
    return { text: readFileSync(file, 'utf8') }
  })

  // Картинка заметки: где она лежит, её размер и тип. path: null — не нашли.
  rooted('vault.image', (input, cache) => {
    const file = noteInVault(cache.root, input.note)
    const path = resolveImage(cache, file, input.src, input.wiki)
    if (!path) return { path: null }
    const { size } = existing(cache.root, path, 'file')
    if (size > MAX_IMAGE_BYTES) throw vaultError('too_large', 'image too large')
    return { path, size, mime: IMAGE_MIME[extname(path).toLowerCase()] }
  })

  // Кусок картинки в base64: ответ ограничен 1 МиБ, поэтому большие файлы панель собирает по частям.
  rooted('vault.imageChunk', (input, { root }) => {
    const path = vaultPath(root, input.path)
    if (!IMAGE_EXT.test(path) || !Number.isSafeInteger(input.offset) || input.offset < 0) {
      throw vaultError('invalid_params', 'invalid image or offset')
    }
    existing(root, path, 'file')
    const buffer = Buffer.allocUnsafe(IMAGE_CHUNK_BYTES)
    const fd = openSync(path, 'r')
    try {
      const read = readSync(fd, buffer, 0, IMAGE_CHUNK_BYTES, input.offset)
      return { data: buffer.subarray(0, read).toString('base64'), next: read === IMAGE_CHUNK_BYTES ? input.offset + read : null }
    } finally {
      closeSync(fd)
    }
  })

  // Открыть заметку во вкладке Orca: нужен workspace, внутри которого лежит заметка (самый глубокий).
  rooted('vault.openInOrca', async (input, { root }) => {
    const file = noteInVault(root, input.path)
    existing(root, file, 'file')
    return openEditor(await containingWorkspace(file), file)
  })

  // Показать файл или папку в Finder (в Проводнике на Windows) с выделением.
  rooted('vault.reveal', (input, { root }) => {
    const target = vaultPath(root, input.path)
    existing(root, target)
    if (IS_MAC) spawn('open', ['-R', target], { detached: true, stdio: 'ignore' }).unref()
    else spawn('explorer.exe', [`/select,${target}`], { detached: true, stdio: 'ignore' }).unref()
    return { ok: true }
  })

  // Выбор папки: путь или null при отмене. Как только окно открыто, шлём панели picker.opened.
  register('vault.pickFolder', (_input, ctx) => new Promise((done, fail) => {
    // macOS: системный диалог choose folder через osascript; activate выводит его поверх окон.
    // Отмена (-128) — не ошибка. POSIX path заканчивается на '/', срезаем его.
    if (IS_MAC) {
      const script = ['-e', 'activate', '-e', 'POSIX path of (choose folder with prompt "Obsidian vault")']
      execFile('osascript', script, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (!error) done({ path: stdout.trim().replace(/(.)\/+$/, '$1') || null })
        else if (stderr.includes('-128')) done({ path: null })
        else fail(error)
      })
      post('picker.opened', {}, { panel: ctx.panel.id })
      return
    }
    // Windows: скрытое верхнее окно-владелец, чтобы диалог не ушёл за Orca; вывод в UTF-8 для не-ASCII путей.
    const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); $f.Activate(); $d = New-Object System.Windows.Forms.FolderBrowserDialog; [Console]::Out.WriteLine('OPEN'); [Console]::Out.Flush(); if ($d.ShowDialog($f) -eq 'OK') { $d.SelectedPath }; $f.Close()"
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true })
    let out = ''
    let opened = false
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      if (!opened && out.includes('OPEN')) {
        opened = true
        post('picker.opened', {}, { panel: ctx.panel.id })
      }
    })
    child.on('error', fail)
    child.on('close', () => done({ path: out.replace('OPEN', '').trim() || null }))
  }))
}
