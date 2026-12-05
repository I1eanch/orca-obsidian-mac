import { readdirSync, readFileSync, realpathSync, watch, type FSWatcher, type Stats } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { buildIndex, type LinkIndex, type NoteFile } from './links.ts'
import { IMAGE_EXT } from './markdown.ts'
import type { Events, NoteHit, Output } from './protocol.ts'
import { ignoredName, isInside } from './tree.ts'
import { entryStat, hidden, NOTE_EXT, pathKey, relativePath } from './vault-files.ts'
import { collectInbox } from './vault-collections.ts'
import { VaultSearch } from './search.ts'

const DEBOUNCE_MS = 300
const MAX_DEBOUNCE_MS = 2_000
const FALLBACK_TTL_MS = 30_000

type File = { path: string; stat: Stats; note?: NoteFile }

function disappeared(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function sameVersion(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

export class VaultCache {
  readonly root: string
  readonly #realRoot: string
  readonly #post: (payload: Events['vault.changed']) => void
  readonly #postInbox: (count: number) => void
  readonly #files = new Map<string, File>()
  readonly #folders = new Map<string, string>()
  readonly #pending = new Set<string>()
  readonly #changed = new Set<string>()
  #rescan = false
  #folderChanged = false
  #index?: LinkIndex
  #search?: VaultSearch
  #inbox?: NoteHit[]
  #images?: Map<string, string>
  #timer?: NodeJS.Timeout
  #maxTimer?: NodeJS.Timeout
  #watcher?: FSWatcher
  #scanned = false
  #scannedAt = 0

  constructor(root: string, post: (payload: Events['vault.changed']) => void, postInbox: (count: number) => void) {
    this.root = root
    this.#realRoot = realpathSync.native(root)
    this.#post = post
    this.#postInbox = postInbox
    try {
      this.#watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        if (filename === null) {
          this.#rescan = true
          this.#schedule()
          return
        }
        const path = resolve(root, filename)
        if (isInside(root, path) && !hidden(relativePath(root, path))) {
          this.#pending.add(path)
          this.#schedule()
        }
      })
      this.#watcher.on('error', () => this.#watchFailed())
    } catch {
      // Без watch переходим на обновление по TTL.
    }
  }

  get index(): LinkIndex {
    this.#ensureScan()
    if (this.#index) return this.#index
    const notes: NoteFile[] = []
    for (const { note } of this.#files.values()) if (note) notes.push(note)
    this.#index = buildIndex(notes)
    const previous = this.#inbox?.length
    this.#inbox = collectInbox(this.#files.values())
    if (this.#inbox.length !== previous) this.#postInbox(this.#inbox.length)
    return this.#index
  }

  get search(): VaultSearch {
    const { files } = this.index
    return this.#search ??= new VaultSearch(files)
  }

  get inbox(): Output<'vault.inbox'> {
    void this.index
    return { items: this.#inbox!, count: this.#inbox!.length }
  }

  syncIndex(): LinkIndex {
    // Перенос должен видеть ссылки, для которых watch ещё ждёт debounce.
    if (this.#scanned) {
      this.#scanTree(this.root)
      this.#scannedAt = Date.now()
      if (this.#changed.size || this.#folderChanged) this.#schedule()
    }
    return this.index
  }

  get folders(): Iterable<string> {
    this.#ensureScan()
    return this.#folders.values()
  }

  wikiImage(src: string): string | undefined {
    const rel = src.replace(/\\/g, '/').replace(/^\/+/, '')
    const direct = join(this.root, rel)
    if (isInside(this.root, direct) && IMAGE_EXT.test(direct) && entryStat(direct)?.isFile()) return direct
    return this.#imageNames().get(basename(rel).normalize('NFC').toLowerCase())
  }

  #imageNames(): Map<string, string> {
    this.#ensureScan()
    if (this.#images) return this.#images
    const images = new Map<string, string>()
    for (const { path, note } of this.#files.values()) {
      if (note) continue
      const name = basename(path).normalize('NFC').toLowerCase()
      const previous = images.get(name)
      if (previous === undefined || previous.length > path.length) images.set(name, path)
    }
    return this.#images = images
  }

  // Свои записи видны запросам сразу; событие остаётся общим и с debounce.
  written(...paths: string[]) {
    if (!this.#scanned) this.#ensureScan()
    for (const path of paths) {
      if (hidden(relativePath(this.root, path))) continue
      this.#refresh(path)
      if (NOTE_EXT.test(path) || IMAGE_EXT.test(path)) this.#changed.add(path)
      else this.#folderChanged = true
    }
    void this.index
    this.#schedule()
  }

  #watchFailed() {
    this.#watcher?.close()
    this.#watcher = undefined
    this.#scannedAt = 0
    this.#folderChanged = true
    this.#schedule()
  }

  #schedule() {
    if (this.#timer) this.#timer.refresh()
    else {
      this.#timer = setTimeout(() => this.#flush(), DEBOUNCE_MS).unref()
      this.#maxTimer = setTimeout(() => this.#flush(), MAX_DEBOUNCE_MS).unref()
    }
  }

  #flush() {
    clearTimeout(this.#timer)
    clearTimeout(this.#maxTimer)
    this.#timer = this.#maxTimer = undefined
    if (this.#rescan) {
      this.#rescan = false
      this.#scanTree(this.root)
      this.#scanned = true
      this.#scannedAt = Date.now()
    } else if (!this.#scanned && this.#pending.size) this.#ensureScan()
    for (const path of this.#pending) {
      try {
        this.#refresh(path)
      } catch (error) {
        if (!disappeared(error)) continue
        const key = pathKey(path)
        const file = this.#files.get(key)
        if (file) this.#remove(key, file)
      }
      if (NOTE_EXT.test(path) || IMAGE_EXT.test(path)) {
        // Событие могло прийти до первой загрузки индекса.
        const file = this.#files.get(pathKey(path))
        if (file || !this.#folders.has(pathKey(path))) this.#changed.add(file?.path ?? path)
      }
    }
    this.#pending.clear()
    if (this.#scanned && !this.#index) void this.index
    if (!this.#changed.size && !this.#folderChanged) return
    const paths = [...this.#changed]
    this.#changed.clear()
    this.#folderChanged = false
    this.#post({ root: this.root, paths })
  }

  #ensureScan() {
    if (this.#scanned && (this.#watcher || Date.now() - this.#scannedAt < FALLBACK_TTL_MS)) return
    this.#scanTree(this.root)
    if (this.#scanned && (this.#changed.size || this.#folderChanged)) this.#schedule()
    this.#scanned = true
    this.#scannedAt = Date.now()
  }

  #upsert(path: string, stat: Stats) {
    const key = pathKey(path)
    const previous = this.#files.get(key)
    if (previous && sameVersion(previous.stat, stat)) return
    const note = NOTE_EXT.test(path)
      ? { path, rel: relativePath(this.root, path), text: readFileSync(path, 'utf8') }
      : undefined
    this.#files.set(key, { path, stat, note })
    if (note) {
      this.#index = undefined
      if (this.#search) {
        if (previous?.note) this.#search.remove(previous.note)
        this.#search.add(note)
      }
    } else this.#images = undefined
    if (this.#scanned) this.#changed.add(path)
  }

  #remove(key: string, file: File) {
    this.#files.delete(key)
    if (file.note) {
      this.#index = undefined
      this.#search?.remove(file.note)
    } else this.#images = undefined
    if (this.#scanned) this.#changed.add(file.path)
  }

  #scanTree(start: string) {
    const seenFiles = new Set<string>()
    const seenFolders = new Set<string>()
    const inaccessible: string[] = []
    const stack = [start]
    while (stack.length) {
      const dir = stack.pop()!
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch (error) {
        if (!disappeared(error)) inaccessible.push(pathKey(dir))
        continue
      }
      if (dir !== this.root) {
        const key = pathKey(dir)
        seenFolders.add(key)
        if (!this.#folders.has(key)) {
          this.#folders.set(key, relativePath(this.root, dir))
          if (this.#scanned) this.#folderChanged = true
        }
      }
      for (const entry of entries) {
        if (ignoredName(entry.name)) continue
        const path = join(dir, entry.name)
        if (entry.isDirectory()) stack.push(path)
        else if (entry.isFile() && (NOTE_EXT.test(path) || IMAGE_EXT.test(path))) {
          try {
            const stat = entryStat(path)
            if (!stat?.isFile()) continue
            this.#upsert(path, stat)
          } catch (error) {
            if (disappeared(error)) continue
          }
          seenFiles.add(pathKey(path))
        }
      }
    }
    this.#prune(start, seenFiles, seenFolders, inaccessible)
  }

  #prune(start: string, seenFiles?: Set<string>, seenFolders?: Set<string>, inaccessible: string[] = []) {
    const key = pathKey(start)
    const prefix = key.endsWith(sep) ? key : key + sep
    const skipped = (path: string) => inaccessible.some((dir) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep))
    for (const [fileKey, file] of this.#files) {
      if ((fileKey === key || fileKey.startsWith(prefix)) && !seenFiles?.has(fileKey) && !skipped(fileKey)) this.#remove(fileKey, file)
    }
    for (const folderKey of this.#folders.keys()) {
      if ((folderKey === key || folderKey.startsWith(prefix)) && !seenFolders?.has(folderKey) && !skipped(folderKey)) {
        this.#folders.delete(folderKey)
        this.#folderChanged = true
      }
    }
  }

  #rememberParents(path: string) {
    for (let dir = dirname(path); dir !== this.root; dir = dirname(dir)) {
      const key = pathKey(dir)
      if (this.#folders.has(key)) break
      this.#folders.set(key, relativePath(this.root, dir))
      this.#folderChanged = true
    }
  }

  #refresh(path: string) {
    let key = pathKey(path)
    const stat = entryStat(path)
    if (stat?.isSymbolicLink() && key !== pathKey(this.root)) {
      if (this.#folders.has(key)) this.#prune(path)
      const prior = this.#files.get(key)
      if (prior) this.#remove(key, prior)
      return
    }
    if (stat) {
      const canonical = realpathSync.native(path)
      if (!isInside(this.#realRoot, canonical) || hidden(relativePath(this.#realRoot, canonical))) return
      const known = resolve(this.root, relativePath(this.#realRoot, canonical))
      if (pathKey(known) !== key) {
        // На нечувствительной к регистру ФС старый путь всё ещё открывает новый файл.
        const stale = this.#files.get(key)
        if (stale) this.#remove(key, stale)
        if (this.#folders.has(key)) this.#prune(path)
        path = known
        key = pathKey(path)
      }
    }
    if (stat?.isDirectory() || stat?.isSymbolicLink()) this.#scanTree(path)
    else {
      if (this.#folders.has(key)) this.#prune(path)
      if (stat?.isFile() && (NOTE_EXT.test(path) || IMAGE_EXT.test(path))) {
        this.#rememberParents(path)
        this.#upsert(path, stat)
      } else {
        const file = this.#files.get(key)
        if (file) this.#remove(key, file)
      }
    }
  }
}
