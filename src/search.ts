import { noteName, type NoteFile } from './links.ts'
import { frontmatter, maskCode } from './markdown-source.ts'
import type { Input, NoteHit, Output, SearchHit } from './protocol.ts'

const SEARCH_LIMIT = 50
const SWITCHER_LIMIT = 30
const SNIPPET_LIMIT = 160
const TAG = /^[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*$/u
const INLINE_TAG = /(?:^|[\s([{])#([\p{L}\p{N}_/-]+)/gu
const SORT = new Intl.Collator().compare
const key = (value: string): string => value.normalize('NFC').toLowerCase()

export function noteHit(file: NoteFile): NoteHit {
  const slash = file.rel.lastIndexOf('/')
  return { name: noteName(file.rel), path: file.path, folder: slash < 0 ? '' : file.rel.slice(0, slash) }
}

function scalar(raw: string): string {
  const value = raw.trim()
  if (value.startsWith('"')) {
    const quoted = /^"(?:\\.|[^"\\])*"/.exec(value)?.[0]
    if (quoted) {
      try {
        return JSON.parse(quoted) as string
      } catch {
        return quoted.slice(1, -1)
      }
    }
  }
  if (value.startsWith("'")) {
    const quoted = /^'(?:''|[^'])*'/.exec(value)?.[0]
    if (quoted) return quoted.slice(1, -1).replace(/''/g, "'")
  }
  return value.replace(/\s+#.*$/, '').trimEnd()
}

type Meta = { tags: Set<string>; status: string }
const metaCache = new WeakMap<NoteFile, Meta>()

function metadata(file: NoteFile): Meta {
  const cached = metaCache.get(file)
  if (cached) return cached
  const tags = new Set<string>()
  let status = ''
  const matter = frontmatter(file.text)
  const addTags = (value: string) => {
    for (const word of scalar(value).split(/[\s,]+/)) {
      const tag = word.replace(/^#/, '')
      if (TAG.test(tag)) tags.add(key(tag))
    }
  }
  let list = false
  for (const line of matter?.yaml.split(/\r?\n/) ?? []) {
    const item = /^\s*-\s+(.+)$/.exec(line)
    if (list && item) {
      addTags(item[1])
      continue
    }
    const property = /^([\w-]+):[ \t]*(.*)$/.exec(line)
    if (!property) continue
    const [, name, value] = property
    list = name === 'tags' && (!value || value.startsWith('#') && /^#\s/.test(value))
    if (name === 'tags' && !list) {
      const array = /^\[(.*)\]\s*(?:#.*)?$/.exec(value)
      if (array) {
        for (const [part] of array[1].matchAll(/(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,'"])+/g)) addTags(part)
      } else addTags(value)
    } else if (name === 'status') status = scalar(value)
  }
  const body = file.text.slice(matter?.end ?? 0)
  if (body.includes('#')) {
    for (const [, tag] of maskCode(body).matchAll(INLINE_TAG)) {
      if (TAG.test(tag)) tags.add(key(tag))
    }
  }
  const meta = { tags, status }
  metaCache.set(file, meta)
  return meta
}

export function noteStatus(file: NoteFile): string {
  return metadata(file).status
}

export function snippet(body: string, at: number, length: number): string {
  const start = at === 0 ? 0 : body.lastIndexOf('\n', at - 1) + 1
  const newline = body.indexOf('\n', at)
  const end = newline < 0 ? body.length : newline
  if (end - start <= SNIPPET_LIMIT) return body.slice(start, end).trim()
  const window = Math.min(Math.max(start, at - Math.max(0, (SNIPPET_LIMIT - length) >> 1)), end - SNIPPET_LIMIT)
  const lowSurrogate = /[\uDC00-\uDFFF]/.test(body[window])
  const highSurrogate = /[\uD800-\uDBFF]/.test(body[window + SNIPPET_LIMIT - 1])
  return body.slice(window + Number(lowSurrogate), window + SNIPPET_LIMIT - Number(highSurrogate)).trim()
}

export function searchNotes(files: NoteFile[], input: Input<'vault.search'>): SearchHit[] {
  const query = input.query.trim().toLowerCase()
  const folder = input.folder
  const tag = key(input.tag?.trim().replace(/^#/, '') ?? '')
  const status = key(input.status?.trim() ?? '')
  if (!query && folder == null && !tag && !status) return []
  const byName: SearchHit[] = []
  const byText: SearchHit[] = []
  for (const file of files) {
    if (folder != null && (folder ? !file.rel.startsWith(`${folder}/`) : file.rel.includes('/'))) continue
    if (tag || status) {
      const meta = metadata(file)
      if (tag && !meta.tags.has(tag) || status && key(meta.status) !== status) continue
    }
    if (!query || noteName(file.rel).toLowerCase().includes(query)) {
      byName.push({ ...noteHit(file), snippet: null })
      if (byName.length === SEARCH_LIMIT) break
    } else if (byText.length < SEARCH_LIMIT) {
      const body = file.text.slice(frontmatter(file.text)?.end ?? 0)
      const lower = body.toLowerCase()
      const at = lower.indexOf(query)
      if (at < 0) continue
      let sourceAt = at
      if (lower.length !== body.length) {
        sourceAt = 0
        for (let folded = 0; folded < at;) {
          const c = String.fromCodePoint(body.codePointAt(sourceAt)!)
          const next = folded + c.toLowerCase().length
          if (next > at) break
          sourceAt += c.length
          folded = next
        }
      }
      byText.push({ ...noteHit(file), snippet: snippet(body, sourceAt, query.length) })
    }
  }
  byName.push(...byText.slice(0, SEARCH_LIMIT - byName.length))
  return byName
}

export function noteFacets(files: NoteFile[], dirs: Iterable<string>): Output<'vault.facets'> {
  const folders = [...dirs].sort(SORT)
  const topFolders = folders.filter((folder) => !folder.includes('/'))
  const tags = new Set<string>()
  const statuses = new Set<string>()
  for (const file of files) {
    const meta = metadata(file)
    for (const tag of meta.tags) tags.add(tag)
    if (meta.status) statuses.add(meta.status)
  }
  return { topFolders, folders, tags: [...tags].sort(SORT), statuses: [...statuses].sort(SORT) }
}

export function switchNotes(files: NoteFile[], rawQuery: string): NoteHit[] {
  // Пробелы в запросе — просто разделители слов: «мастер индекс» находит «_Мастер_индекс».
  const query = key(rawQuery).replace(/\s+/g, '').replace(/ё/g, 'е')
  const names: { file: NoteFile; name: string; score: number }[] = []
  const best = new Float64Array(query.length)
  const consecutive = new Float64Array(query.length)
  const word = /[\p{L}\p{N}]/u
  for (const file of files) {
    const name = noteName(file.rel)
    if (!query) {
      names.push({ file, name, score: -name.length })
      continue
    }
    const candidate = key(name).replace(/ё/g, 'е')
    if (candidate.length < query.length || !candidate.includes(query[0])) continue
    best.fill(-Infinity)
    consecutive.fill(-Infinity)
    let prevWord = false
    for (let i = 0; i < candidate.length; i++) {
      const c = candidate[i]
      const inWord = word.test(c)
      const boundary = i === 0 ? 12 : inWord && !prevWord ? 8 : 0
      for (let j = Math.min(i, query.length - 1); j >= 0; j--) {
        const score = c !== query[j] ? -Infinity : boundary + (
          j === 0 ? 0 : Math.max(best[j - 1], consecutive[j - 1] + 10)
        )
        if (score > best[j]) best[j] = score
        consecutive[j] = score
      }
      prevWord = inWord
    }
    const score = best[query.length - 1]
    if (score > -Infinity) names.push({ file, name, score: score - name.length / 4 })
  }
  names.sort((a, b) => b.score - a.score || SORT(a.name, b.name) || SORT(a.file.rel, b.file.rel))
  return names.slice(0, SWITCHER_LIMIT).map(({ file }) => noteHit(file))
}
