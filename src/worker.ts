// trusted-worker: читает папки хранилища, создаёт папки и заметки, отдаёт картинки,
// открывает заметки в редакторе Orca и показывает файлы в Finder.
// Панель к файловой системе не прикасается: всё идёт через orca.panels.handle.
import { execFile, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { isValidName, noteFileName } from './names.ts'
import { isInside, toEntries, type Entry } from './tree.ts'
import { buildIndex, globalGraph, localGraph, noteName, resolveTarget, type LinkIndex, type NoteFile } from './links.ts'
import { IMAGE_EXT } from './markdown.ts'

type ListInput = { root: string; dir?: string }
type CreateInput = { root: string; dir: string; kind: 'folder' | 'note'; name: string }
type NoteInput = { root: string; path: string }
type Workspace = { id: string; path: string; hostId: string | null }

const MAX_NOTE_BYTES = 1024 * 1024
const SEARCH_LIMIT = 50
const GLOBAL_GRAPH_LIMIT = 150
const LOCAL_GRAPH_LIMIT = 80
// Индекс всей базы строится ~0,3 с на 1700 заметок; держим его, пока пользователь листает.
const INDEX_TTL_MS = 30_000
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

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

// Заметки (.md) и картинки хранилища, кроме скрытых папок (.obsidian, .trash, .git).
// Большие заметки — без текста. Картинки — по имени файла: так Obsidian находит ![[photo.png]].
function readVault(root: string): { notes: NoteFile[]; images: Map<string, string> } {
  const notes: NoteFile[] = []
  const images = new Map<string, string>()
  const queue = [root]
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.')) continue
      const full = join(dir, d.name)
      if (d.isDirectory()) queue.push(full)
      else if (!d.isFile()) continue
      else if (d.name.toLowerCase().endsWith('.md')) {
        const text = statSync(full).size <= MAX_NOTE_BYTES ? readFileSync(full, 'utf8') : ''
        notes.push({ path: full, rel: relative(root, full), text })
      } else if (IMAGE_EXT.test(d.name)) {
        // Одинаковые имена: как в Obsidian, берём файл с самым коротким путём.
        const name = d.name.toLowerCase()
        const prev = images.get(name)
        if (prev === undefined || prev.length > full.length) images.set(name, full)
      }
    }
  }
  return { notes, images }
}

type VaultData = { at: number; index: LinkIndex; images: Map<string, string> }
const vaults = new Map<string, VaultData>()

function vaultData(root: string): VaultData {
  const hit = vaults.get(root)
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit
  const { notes, images } = readVault(root)
  const data = { at: Date.now(), index: buildIndex(notes), images }
  vaults.set(root, data)
  return data
}

function noteEntry(index: LinkIndex, i: number): Entry {
  return { name: noteName(index.files[i].rel), path: index.files[i].path, dir: false }
}

function noteInVault(input: NoteInput): { root: string; file: string } {
  const root = resolve(input.root)
  const file = resolve(root, input.path)
  if (!isInside(root, file) || !file.toLowerCase().endsWith('.md')) throw invalid('not a note in vault')
  return { root, file }
}

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile()

// Картинка из заметки: путь рядом с заметкой (только для ![](…)), путь от корня, затем имя файла.
function resolveImage(root: string, note: string, src: string, wiki: boolean): string | null {
  let rel = src.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!wiki) {
    try {
      rel = decodeURIComponent(rel)
    } catch (error) {
      // Битый %-код: ищем по пути как он есть.
      if (!(error instanceof URIError)) throw error
    }
  }
  const candidates = wiki ? [join(root, rel)] : [join(dirname(note), rel), join(root, rel)]
  const found = candidates.find((c) => isInside(root, c) && IMAGE_EXT.test(c) && isFile(c))
  return found ?? vaultData(root).images.get(basename(rel).toLowerCase()) ?? null
}

export default function activate(orca: {
  panels: {
    handle(name: string, handler: (input: never, ctx: { panel: { id: string } }) => unknown): unknown
    post(event: string, payload: unknown, options?: { panel?: string }): void
  }
  host: {
    call(method: 'workspace.list', params: Record<string, never>): Promise<{ workspaces: Workspace[] }>
    call(method: 'workspace.open', params: { workspaceId: string }): Promise<unknown>
    call(method: 'editor.open', params: { workspaceId: string; path: string }): Promise<unknown>
  }
}): void {
  orca.panels.handle('vault.list', (input: ListInput) => {
    const root = resolve(input.root)
    const dir = resolve(root, input.dir ?? '.')
    if (!isInside(root, dir)) throw invalid('outside vault')
    const raw = readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }))
    return toEntries(dir, raw, join)
  })

  // Одноимённое не перезаписываем: 'wx' и mkdir падают на существующем, отдаём conflict.
  orca.panels.handle('vault.create', (input: CreateInput) => {
    const root = resolve(input.root)
    const dir = resolve(root, input.dir)
    if (!isInside(root, dir) || !statSync(dir).isDirectory()) throw invalid('not a folder in vault')
    if (!isValidName(input.name)) throw invalid('invalid name')
    const target = join(dir, input.kind === 'note' ? noteFileName(input.name) : input.name.trim())
    try {
      if (input.kind === 'folder') mkdirSync(target)
      else writeFileSync(target, '', { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw Object.assign(new Error('already exists'), { code: 'conflict' })
      }
      throw error
    }
    vaults.delete(root)
    return { path: target }
  })

  // Поиск по имени и тексту; совпадения в имени выше. Тексты уже лежат в индексе.
  orca.panels.handle('vault.search', (input: { root: string; query: string }) => {
    const q = input.query.trim().toLowerCase()
    if (!q) return { results: [] }
    const { index } = vaultData(resolve(input.root))
    const byName: Entry[] = []
    const byText: Entry[] = []
    index.files.forEach((f, i) => {
      if (byName.length >= SEARCH_LIMIT) return
      if (noteName(f.rel).toLowerCase().includes(q)) byName.push(noteEntry(index, i))
      else if (byName.length + byText.length < SEARCH_LIMIT && f.text.toLowerCase().includes(q)) byText.push(noteEntry(index, i))
    })
    return { results: [...byName, ...byText].slice(0, SEARCH_LIMIT) }
  })

  // focus — путь заметки: тогда локальный граф вокруг неё, иначе самые связанные заметки базы.
  orca.panels.handle('vault.graph', (input: { root: string; focus?: string | null }) => {
    const { index } = vaultData(resolve(input.root))
    const focus = input.focus ? index.files.findIndex((f) => f.path === input.focus) : -1
    return focus >= 0 ? localGraph(index, focus, LOCAL_GRAPH_LIMIT) : globalGraph(index, GLOBAL_GRAPH_LIMIT)
  })

  // Ссылки заметки, обратные ссылки и имена ещё не созданных заметок.
  orca.panels.handle('vault.links', (input: NoteInput) => {
    const { root, file } = noteInVault(input)
    const { index } = vaultData(root)
    const i = index.files.findIndex((f) => f.path === file)
    if (i < 0) return { outgoing: [], backlinks: [], missing: [] }
    return {
      outgoing: index.out[i].map((j) => noteEntry(index, j)),
      backlinks: index.in[i].map((j) => noteEntry(index, j)),
      missing: index.missing[i]
    }
  })

  // [[имя]] или [[папка/имя]] — как разрешает Obsidian: путь, затем имя с самым коротким путём.
  orca.panels.handle('vault.findNote', (input: { root: string; name: string }) => {
    const { index } = vaultData(resolve(input.root))
    const i = resolveTarget(index, input.name)
    return { path: i === undefined ? null : index.files[i].path }
  })

  // Только чтение: только .md, только внутри хранилища, до 1 МБ.
  orca.panels.handle('vault.read', (input: NoteInput) => {
    const { file } = noteInVault(input)
    const stat = statSync(file)
    if (!stat.isFile()) throw invalid('not a file')
    if (stat.size > MAX_NOTE_BYTES) throw Object.assign(new Error('note too large'), { code: 'too_large' })
    return { text: readFileSync(file, 'utf8') }
  })

  // Картинка заметки: где она лежит, её размер и тип. path: null — не нашли.
  orca.panels.handle('vault.image', (input: { root: string; note: string; src: string; wiki: boolean }) => {
    const { root, file } = noteInVault({ root: input.root, path: input.note })
    const path = resolveImage(root, file, input.src, input.wiki)
    if (!path) return { path: null }
    const size = statSync(path).size
    if (size > MAX_IMAGE_BYTES) throw Object.assign(new Error('image too large'), { code: 'too_large' })
    return { path, size, mime: IMAGE_MIME[extname(path).toLowerCase()] }
  })

  // Кусок картинки в base64: ответ ограничен 1 МиБ, поэтому большие файлы панель собирает по частям.
  orca.panels.handle('vault.imageChunk', (input: { root: string; path: string; offset: number }) => {
    const root = resolve(input.root)
    const path = resolve(root, input.path)
    if (!isInside(root, path) || !IMAGE_EXT.test(path)) throw invalid('not an image in vault')
    const buffer = Buffer.alloc(IMAGE_CHUNK_BYTES)
    const fd = openSync(path, 'r')
    try {
      const read = readSync(fd, buffer, 0, IMAGE_CHUNK_BYTES, input.offset)
      return { data: buffer.subarray(0, read).toString('base64'), next: read === IMAGE_CHUNK_BYTES ? input.offset + read : null }
    } finally {
      closeSync(fd)
    }
  })

  // Открыть заметку во вкладке Orca: нужен workspace, внутри которого лежит заметка (самый глубокий).
  orca.panels.handle('vault.openInOrca', async (input: NoteInput) => {
    const { file } = noteInVault(input)
    const { workspaces } = await orca.host.call('workspace.list', {})
    const workspace = workspaces
      .filter((w) => (w.hostId === null || w.hostId === 'local') && isInside(w.path, file))
      .sort((a, b) => b.path.length - a.path.length)[0]
    if (!workspace) throw Object.assign(new Error('no workspace contains this note'), { code: 'unavailable' })
    await orca.host.call('workspace.open', { workspaceId: workspace.id })
    // editor.open принимает только путь относительно workspace.
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: relative(workspace.path, file) })
    return { ok: true }
  })

  // Показать файл или папку в Finder (в Проводнике на Windows) с выделением.
  orca.panels.handle('vault.reveal', (input: { root: string; path: string }) => {
    const root = resolve(input.root)
    const target = resolve(root, input.path)
    if (!isInside(root, target) || !existsSync(target)) throw invalid('not in vault')
    if (IS_MAC) spawn('open', ['-R', target], { detached: true, stdio: 'ignore' }).unref()
    else spawn('explorer.exe', [`/select,${target}`], { detached: true, stdio: 'ignore' }).unref()
    return { ok: true }
  })

  // Выбор папки: путь или null при отмене. Как только окно открыто, шлём панели picker.opened.
  orca.panels.handle('vault.pickFolder', (_input: never, ctx: { panel: { id: string } }) => new Promise((done, fail) => {
    // macOS: системный диалог choose folder через osascript; activate выводит его поверх окон.
    // Отмена (-128) — не ошибка. POSIX path заканчивается на '/', срезаем его.
    if (IS_MAC) {
      const script = ['-e', 'activate', '-e', 'POSIX path of (choose folder with prompt "Obsidian vault")']
      execFile('osascript', script, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (!error) done({ path: stdout.trim().replace(/(.)\/+$/, '$1') || null })
        else if (stderr.includes('-128')) done({ path: null })
        else fail(error)
      })
      orca.panels.post('picker.opened', {}, { panel: ctx.panel.id })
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
        orca.panels.post('picker.opened', {}, { panel: ctx.panel.id })
      }
    })
    child.on('error', fail)
    child.on('close', () => done({ path: out.replace('OPEN', '').trim() || null }))
  }))
}
