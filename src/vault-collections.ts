import { isAbsolute } from 'node:path'
import { readFileSync } from 'node:fs'
import type { NoteFile } from './links.ts'
import { noteHit, noteStatus } from './search.ts'
import type { Input, NoteHit, Output } from './protocol.ts'
import type { VaultCache } from './vault-cache.ts'
import { existing, NOTE_EXT, relativePath, vaultError, visiblePath } from './vault-files.ts'
import { createEntry } from './vault-write.ts'

const WEEKDAY_FORMAT = new Intl.DateTimeFormat('ru-RU', { weekday: 'long' })
const MONTH_FORMAT = new Intl.DateTimeFormat('ru-RU', { month: 'long' })
const DATE_TOKENS = /YYYY|MMMM|MM|DD|dddd|HH|mm|ss/g
const DATE_IN_NAME = /^\d{4}-\d{2}-\d{2}(?=[ _.-]|$)/

export function collectInbox(files: Iterable<{ note?: NoteFile; stat: { mtimeMs: number } }>): NoteHit[] {
  const pending: { hit: NoteHit; since: number }[] = []
  for (const { note, stat } of files) {
    if (!note?.rel.startsWith('Входящие/')) continue
    const name = note.rel.slice('Входящие/'.length)
    if (name.startsWith('_') || name.includes('/') || noteStatus(note) !== 'необработано') continue
    const hit = noteHit(note)
    const date = DATE_IN_NAME.exec(hit.name)?.[0]
    const since = date ? Date.parse(`${date}T00:00:00`) : stat.mtimeMs
    pending.push({ hit, since: Number.isFinite(since) ? since : stat.mtimeMs })
  }
  pending.sort((a, b) => b.since - a.since || b.hit.name.localeCompare(a.hit.name, 'ru', { numeric: true }))
  return pending.map(({ hit }) => hit)
}

function isTemplate(note: NoteHit): boolean {
  return /^_?шаблон/iu.test(note.name) || note.folder.split('/').some((part) => /^(шаблоны|templates)$/iu.test(part))
}

export function listTemplates(cache: VaultCache): NoteHit[] {
  return cache.index.files.map(noteHit).filter(isTemplate)
    .sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.folder.localeCompare(b.folder, 'ru'))
}

export function fromTemplate(cache: VaultCache, input: Input<'vault.createFromTemplate'>): Output<'vault.createFromTemplate'> {
  if (isAbsolute(input.dir)) throw vaultError('invalid_params', 'destination must be relative to vault')
  const path = visiblePath(cache.root, input.template)
  const rel = relativePath(cache.root, path)
  if (!NOTE_EXT.test(rel) || !isTemplate(noteHit({ path, rel, text: '' }))) {
    throw vaultError('invalid_params', 'not a template in vault')
  }
  existing(cache.root, path, 'file')
  return createEntry(cache, input.dir, 'note', input.name, (title) => {
    const now = new Date()
    const parts = {
      YYYY: String(now.getFullYear()).padStart(4, '0'), MM: String(now.getMonth() + 1).padStart(2, '0'),
      DD: String(now.getDate()).padStart(2, '0'), HH: String(now.getHours()).padStart(2, '0'),
      mm: String(now.getMinutes()).padStart(2, '0'), ss: String(now.getSeconds()).padStart(2, '0'),
    }
    let weekday: string | undefined
    let month: string | undefined
    return readFileSync(path, 'utf8').replace(/\{\{(title|date|time|date:([^{}]+))\}\}/g, (match, token: string, format: string) => {
      if (token === 'title') return title
      if (token === 'date') return `${parts.YYYY}-${parts.MM}-${parts.DD}`
      if (token === 'time') return `${parts.HH}:${parts.mm}`
      if (/[a-z]/i.test(format.replace(DATE_TOKENS, ''))) return match
      return format.replace(DATE_TOKENS, (part) => {
        if (part === 'dddd') return weekday ??= WEEKDAY_FORMAT.format(now)
        if (part === 'MMMM') return month ??= MONTH_FORMAT.format(now)
        return parts[part as keyof typeof parts]
      })
    })
  })
}

export function dailyMonth(cache: VaultCache, month: string): string[] {
  if (!/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw vaultError('invalid_params', 'expected YYYY-MM')
  const days = new Set<string>()
  const prefix = `Ежедневник/${month}-`
  for (const { rel } of cache.index.files) {
    if (!rel.startsWith(prefix) || !NOTE_EXT.test(rel)) continue
    const date = rel.slice('Ежедневник/'.length, -3)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const day = new Date(`${date}T00:00:00Z`)
    if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) days.add(date)
  }
  return [...days].sort()
}
