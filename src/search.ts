import { noteName, type NoteFile } from './links.ts'
import { frontmatter, maskCode } from './markdown-source.ts'
import { noteProperties } from './note-properties.ts'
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

const WORD = /[\p{L}\p{N}]+/gu
const SOURCE_TOKEN = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
const words = (text: string): string[] => key(text).replace(/ё/g, 'е').match(WORD) ?? []
const BM25_K = 1.5
const BM25_B = 0.75
const NAME_BONUS = 2
const PHRASE_BONUS = 1

type Meta = { tags: Set<string>; status: string }
const metaCache = new WeakMap<NoteFile, Meta>()

function metadata(file: NoteFile): Meta {
  const cached = metaCache.get(file)
  if (cached) return cached
  const tags = new Set<string>()
  const properties = noteProperties(file)
  const status = properties.get('status')?.[0] ?? ''
  const addTags = (value: string) => {
    for (const word of value.split(/[\s,]+/)) {
      const tag = word.replace(/^#/, '')
      if (TAG.test(tag)) tags.add(key(tag))
    }
  }
  for (const tag of properties.get('tags') ?? []) addTags(tag)
  const body = file.text.slice(frontmatter(file.text)?.end ?? 0)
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
  return noteProperties(file).get('status')?.[0] ?? ''
}

export function snippet(body: string, at: number, length: number): string {
  const start = at === 0 ? 0 : body.lastIndexOf('\n', at - 1) + 1
  const newline = body.indexOf('\n', at + Math.max(0, length - 1))
  const end = newline < 0 ? body.length : newline
  if (end - start <= SNIPPET_LIMIT) return body.slice(start, end).trim()
  const window = Math.min(Math.max(start, at - Math.max(0, (SNIPPET_LIMIT - length) >> 1)), end - SNIPPET_LIMIT)
  const lowSurrogate = /[\uDC00-\uDFFF]/.test(body[window])
  const highSurrogate = /[\uD800-\uDBFF]/.test(body[window + SNIPPET_LIMIT - 1])
  return body.slice(window + Number(lowSurrogate), window + SNIPPET_LIMIT - Number(highSurrogate)).trim()
}

type Posting = { frequency: number; name: boolean }
type Document = { length: number; terms: string[]; body: string; title: string }

function phraseText(tokens: string[]): string {
  return ` ${tokens.join(' ')} `
}

function searchSnippet(file: NoteFile, terms: string[], exact: boolean): string | null {
  const body = file.text.slice(frontmatter(file.text)?.end ?? 0)
  let first: { at: number; length: number } | undefined
  const recent: { word: string; at: number }[] = []
  let cursor = 0
  const last = terms.at(-1)
  for (const token of body.matchAll(SOURCE_TOKEN)) {
    const at = token.index!
    for (const word of words(token[0])) {
      if (!first && terms.some((term) => word.startsWith(term))) {
        if (!exact) return snippet(body, at, token[0].length)
        first = { at, length: token[0].length }
      }
      if (!exact) continue
      recent[cursor] = { word, at }
      cursor = (cursor + 1) % terms.length
      if (word === last && recent.length === terms.length &&
        terms.every((term, i) => term === recent[(cursor + i) % terms.length].word)) {
        const start = recent[cursor].at
        return snippet(body, start, at + token[0].length - start)
      }
    }
  }
  return first ? snippet(body, first.at, first.length) : null
}

export class VaultSearch {
  #documents = new Map<NoteFile, Document>()
  #postings = new Map<string, Map<NoteFile, Posting>>()
  #vocabulary?: string[]
  #totalLength = 0

  constructor(files: Iterable<NoteFile>) {
    for (const file of files) this.add(file)
  }

  add(file: NoteFile) {
    const title = words(noteName(file.rel))
    const body = words(file.text.slice(frontmatter(file.text)?.end ?? 0))
    const terms = new Map<string, Posting>()
    for (const name of title) terms.set(name, { frequency: 0, name: true })
    for (const word of body) {
      const term = terms.get(word)
      if (term) term.frequency++
      else terms.set(word, { frequency: 1, name: false })
    }
    this.#documents.set(file, { length: body.length, terms: [...terms.keys()], body: phraseText(body), title: phraseText(title) })
    this.#totalLength += body.length
    for (const [word, posting] of terms) {
      let list = this.#postings.get(word)
      if (!list) {
        list = new Map()
        this.#postings.set(word, list)
        this.#vocabulary = undefined
      }
      list.set(file, posting)
    }
  }

  remove(file: NoteFile) {
    const doc = this.#documents.get(file)
    if (!doc) return
    this.#documents.delete(file)
    this.#totalLength -= doc.length
    for (const word of doc.terms) {
      const list = this.#postings.get(word)!
      list.delete(file)
      if (!list.size) {
        this.#postings.delete(word)
        this.#vocabulary = undefined
      }
    }
  }

  #matching(prefix: string): { docs: Map<NoteFile, Posting>; idf: number } {
    const vocabulary = this.#vocabulary ??= [...this.#postings.keys()].sort()
    let lo = 0
    let hi = vocabulary.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (vocabulary[mid] < prefix) lo = mid + 1
      else hi = mid
    }
    const docs = new Map<NoteFile, Posting>()
    let df = 0
    for (; vocabulary[lo]?.startsWith(prefix); lo++) {
      for (const [file, posting] of this.#postings.get(vocabulary[lo])!) {
        const prev = docs.get(file)
        if (posting.frequency && !prev?.frequency) df++
        if (prev) {
          prev.frequency += posting.frequency
          prev.name ||= posting.name
        } else docs.set(file, { ...posting })
      }
    }
    return { docs, idf: Math.log1p((this.#documents.size - df + 0.5) / (df + 0.5)) }
  }

  search(input: Input<'vault.search'>): SearchHit[] {
    const query = words(input.query)
    const terms = [...new Set(query)]
    const folder = input.folder
    const prefix = folder ? `${folder}/` : ''
    const tag = key(input.tag?.trim().replace(/^#/, '') ?? '')
    const status = key(input.status?.trim() ?? '')
    if (!terms.length && folder == null && !tag && !status) return []
    const matches = terms.map((term) => this.#matching(term)).sort((a, b) => a.docs.size - b.docs.size)
    const average = this.#totalLength / Math.max(1, this.#documents.size) || 1
    const phrase = query.length > 1 ? phraseText(query) : ''
    // tier: 2 — название совпало с запросом целиком, 1 — все слова есть в названии, 0 — остальное.
    // Уровень важнее оценки BM25: заметка «Аудит» не должна тонуть под длинными текстами со словом «аудит».
    const exactTitle = phraseText(query)
    const ranked: { file: NoteFile; score: number; tier: number; bodyPhrase: boolean; allInName: boolean }[] = []
    for (const file of matches[0]?.docs.keys() ?? this.#documents.keys()) {
      if (folder != null && (prefix ? !file.rel.startsWith(prefix) : file.rel.includes('/'))) continue
      if (tag || status) {
        const meta = metadata(file)
        if (tag && !meta.tags.has(tag) || status && key(meta.status) !== status) continue
      }
      const doc = this.#documents.get(file)!
      let score = 0
      let names = 0
      const norm = BM25_K * (1 - BM25_B + BM25_B * doc.length / average)
      let eligible = true
      for (const { docs, idf } of matches) {
        const hit = docs.get(file)
        if (!hit) { eligible = false; break }
        if (hit.name) names++
        if (hit.frequency) score += idf * hit.frequency * (BM25_K + 1) / (hit.frequency + norm)
      }
      if (!eligible) continue
      const bodyPhrase = !!phrase && doc.body.includes(phrase)
      score += NAME_BONUS * names
      if (bodyPhrase || phrase && doc.title.includes(phrase)) score += PHRASE_BONUS
      const allInName = names === terms.length && terms.length > 0
      const tier = allInName ? (doc.title === exactTitle ? 2 : 1) : 0
      ranked.push({ file, score, tier, bodyPhrase, allInName })
      if (!terms.length && ranked.length === SEARCH_LIMIT) break
    }
    ranked.sort((a, b) => b.tier - a.tier || b.score - a.score || SORT(a.file.rel, b.file.rel))
    return ranked.slice(0, SEARCH_LIMIT).map(({ file, allInName, bodyPhrase }) => ({
      ...noteHit(file), snippet: allInName && !bodyPhrase ? null : searchSnippet(file, bodyPhrase ? query : terms, bodyPhrase),
    }))
  }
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
