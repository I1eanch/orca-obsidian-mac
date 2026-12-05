import { constants, copyFileSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { ATTACHMENT, noteName, resolveTarget } from './links.ts'
import { IMAGE_EXT } from './markdown.ts'
import { sourceLinks } from './markdown-source.ts'
import type { Input, Output } from './protocol.ts'
import type { VaultCache } from './vault-cache.ts'
import { entryStat, existing, expectedLine, NOTE_EXT, pathKey, relativeHref, relativePath, relativeTarget, replaceNote, stageWrite, vaultError, visiblePath } from './vault-files.ts'
import { isValidName, noteFileName } from './names.ts'

export function createEntry(
  cache: VaultCache, parent: string, kind: 'folder' | 'note', name: string, render?: (title: string) => string,
): { path: string } {
  const dir = visiblePath(cache.root, parent)
  existing(cache.root, dir, 'dir')
  if (!isValidName(name)) throw vaultError('invalid_params', 'invalid name')
  const fileName = kind === 'note' ? noteFileName(name) : name.trim()
  const path = join(dir, fileName)
  if (kind === 'folder') mkdirSync(path)
  else writeFileSync(path, render?.(noteName(fileName)) ?? '', { flag: 'wx' })
  cache.written(path)
  return { path }
}

const GRAPH_TAB_FILE = '.orca-obsidian.orcagraph'

export function graphTabState(root: string, input: Input<'vault.graphTab'>): Input<'vault.graphTab'> {
  const { scope, focus, depth, folder, hideHubs, highlight, colorBy, arrows, unresolved } = input
  if ((scope !== 'local' && scope !== 'global') ||
    (focus != null && typeof focus !== 'string') || (folder != null && typeof folder !== 'string') ||
    (depth !== undefined && depth !== 1 && depth !== 2) ||
    (hideHubs !== undefined && typeof hideHubs !== 'boolean') ||
    (colorBy !== undefined && colorBy !== 'folder' && colorBy !== 'type' && colorBy !== 'status') ||
    (arrows !== undefined && typeof arrows !== 'boolean') || (unresolved !== undefined && typeof unresolved !== 'boolean') ||
    (highlight !== undefined && (!Array.isArray(highlight) || [...highlight].some((path) => typeof path !== 'string')))) {
    throw vaultError('invalid_params', 'invalid graph tab settings')
  }
  return { root, scope, focus, depth, folder, hideHubs, highlight, colorBy, arrows, unresolved }
}

export function writeGraphTab(state: Input<'vault.graphTab'>): string {
  const { root } = state
  const path = join(root, GRAPH_TAB_FILE)
  const ignorePath = join(root, '.gitignore')
  const graph = entryStat(path)
  const ignore = entryStat(ignorePath)
  if (graph) existing(root, path, 'file')
  if (ignore) existing(root, ignorePath, 'file')
  const before = ignore ? readFileSync(ignorePath, 'utf8') : ''
  const listed = before.split(/\r?\n/).some((line) => {
    const rule = line.trimEnd()
    return rule === GRAPH_TAB_FILE || rule === `/${GRAPH_TAB_FILE}`
  })
  if (!listed) {
    const newline = before.includes('\r\n') ? '\r\n' : '\n'
    const separated = before && !before.endsWith('\n') ? before + newline : before
    const text = separated + GRAPH_TAB_FILE + newline
    if (ignore) replaceNote(ignorePath, text, ignore.mode)
    else writeFileSync(ignorePath, text, { flag: 'wx' })
  }
  replaceNote(path, JSON.stringify(state, null, 2) + '\n', graph?.mode ?? 0o600)
  return path
}

function moveRewriter(cache: VaultCache, from: string, to: string, sameSource: (path: string) => boolean) {
  const index = cache.syncIndex()
  const noteMove = NOTE_EXT.test(from)
  const moved = noteMove ? index.files.findIndex(({ path }) => sameSource(path)) : -1
  const newRel = relativePath(cache.root, to)
  const newName = noteMove ? noteName(newRel) : basename(to)
  const oldName = noteMove ? noteName(from) : basename(from)
  const rootBase = join(cache.root, '_')
  const changedFolder = dirname(from) !== dirname(to)
  const checked = new Map<string, boolean>()
  function exists(path: string): boolean {
    let found = checked.get(path)
    if (found === undefined) {
      found = entryStat(path) !== undefined
      checked.set(path, found)
    }
    return found
  }
  return {
    files: index.files,
    rewrite(text: string, note: string, moving: boolean): string {
      let last = 0
      const parts: string[] = []
      for (const link of sourceLinks(text)) {
        let replacement: string | undefined
        if (link.kind === 'markdown') {
          const target = relativeTarget(note, link.target)
          if (!target) continue
          if (sameSource(target.path)) replacement = relativeHref(moving ? to : note, to, target.suffix)
          else if (moving && changedFolder) {
            // Ссылки от корня и уже битые ссылки оставляем как есть.
            if (exists(target.path)) replacement = relativeHref(to, target.path, target.suffix)
          } else {
            const rootTarget = relativeTarget(rootBase, link.target)
            if (rootTarget && sameSource(rootTarget.path) && !exists(target.path)) {
              replacement = relativeHref(note, to, target.suffix)
            }
          }
        } else {
          const target = link.target
          if (!target) continue
          const found = moved >= 0 && !ATTACHMENT.test(target) && resolveTarget(index, target) === moved
          const wikiImage = !noteMove && IMAGE_EXT.test(target) ? cache.wikiImage(target) : undefined
          if (found || wikiImage && sameSource(wikiImage)) {
            if (/[/\\]/.test(target)) replacement = noteMove ? newRel.replace(NOTE_EXT, '') : newRel
            else if (oldName !== newName) replacement = newName
          }
        }
        if (replacement === undefined || (replacement === link.target && link.end - link.start === link.target.length)) continue
        parts.push(text.slice(last, link.start), replacement)
        last = link.end
      }
      if (!parts.length) return text
      parts.push(text.slice(last))
      return parts.join('')
    },
  }
}

function copyWithoutOverwrite(from: string, to: string) {
  try {
    linkSync(from, to)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw error
    copyFileSync(from, to, constants.COPYFILE_EXCL)
  }
}

export function moveFile(cache: VaultCache, input: Input<'vault.move'>): Output<'vault.move'> {
  const { root } = cache
  const from = visiblePath(root, input.from)
  const moveNote = NOTE_EXT.test(from)
  if (!moveNote && !IMAGE_EXT.test(from)) throw vaultError('invalid_params', 'not a note or image')
  if (isAbsolute(input.toDir)) throw vaultError('invalid_params', 'destination must be relative to vault')
  const dir = visiblePath(root, input.toDir)
  const source = existing(root, from, 'file')
  existing(root, dir, 'dir')
  const name = input.name === undefined ? basename(from) : input.name.trim()
  if (!isValidName(name) || !(moveNote ? NOTE_EXT : IMAGE_EXT).test(name)) {
    throw vaultError('invalid_params', 'invalid destination name or extension')
  }
  const to = join(dir, name)
  const sourcePath = realpathSync.native(from)
  const sourceKey = pathKey(from)
  const destination = entryStat(to)
  const sameEntry = destination?.dev === source.dev && destination.ino === source.ino &&
    realpathSync.native(to) === sourcePath
  if (destination && !sameEntry) throw vaultError('conflict', 'destination already exists')
  if (sameEntry && from === to) return { path: to, rewritten: 0 }
  const sameSource = (path: string) => {
    const key = pathKey(path)
    return key === sourceKey || (key.toLowerCase() === sourceKey.toLowerCase() &&
      entryStat(path)?.ino === source.ino && realpathSync.native(path) === sourcePath)
  }
  const { files, rewrite } = moveRewriter(cache, from, to, sameSource)
  const staged: { target: string; path: string; backup?: string; keep?: boolean; close: () => void }[] = []
  const applied: typeof staged = []
  let linked = false
  let renamed = false
  try {
    for (const { path, text } of files) {
      const moving = sameSource(path)
      const planned = rewrite(text, path, moving)
      if (!moving && planned === text) continue
      const stat = existing(root, path, 'file')
      const onDisk = readFileSync(path, 'utf8')
      const rewritten = onDisk === text ? planned : rewrite(onDisk, path, moving)
      if (rewritten === onDisk) continue
      const target = moving ? to : path
      const step: (typeof staged)[number] = { ...stageWrite(target, rewritten, stat.mode), target }
      staged.push(step)
      if (!moving) {
        const backup = join(dirname(step.path), 'original')
        copyWithoutOverwrite(path, backup)
        step.backup = backup
      }
    }
    // Не перезаписываем цель, даже если она появилась после проверки.
    if (!sameEntry) {
      copyWithoutOverwrite(from, to)
      linked = true
    }
    for (const step of staged) {
      if (sameEntry && !step.backup) continue
      renameSync(step.path, step.target)
      applied.push(step)
    }
    if (sameEntry) {
      renameSync(from, to)
      renamed = true
      const stagedSource = staged.find(({ backup }) => !backup)
      if (stagedSource) renameSync(stagedSource.path, to)
    } else unlinkSync(from)
  } catch (error) {
    const preserved: string[] = []
    for (const step of applied.reverse()) {
      if (!step.backup) continue
      try {
        renameSync(step.backup, step.target)
      } catch {
        // Не удаляем оригинал, если вернуть его на место не удалось.
        step.keep = true
        preserved.push(step.backup)
      }
    }
    if (linked) unlinkSync(to)
    if (renamed) renameSync(to, from)
    if (preserved.length) throw vaultError('unavailable', `move rollback failed; originals saved at ${preserved.join(', ')}`)
    throw error
  } finally {
    for (const step of staged) if (!step.keep) step.close()
  }
  cache.written(from, to, ...staged.filter(({ backup }) => backup).map(({ target }) => target))
  return { path: to, rewritten: staged.length }
}

function ensureFolder(root: string, name: string): string {
  const dir = join(root, name)
  try {
    mkdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    existing(root, dir, 'dir')
  }
  return dir
}

const localDate = (now: Date): string => [
  String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'),
].join('-')

export function captureNote(cache: VaultCache, { title, text }: Input<'vault.capture'>): Output<'vault.capture'> {
  if (/[\r\n]/.test(title)) throw vaultError('invalid_params', 'title must be one line')
  const today = localDate(new Date())
  const slug = title.trim().toLowerCase().replace(/ё/g, 'е').replace(/[^0-9a-zа-я]+/g, '_')
    .replace(/^_|_$/g, '').slice(0, 90).replace(/_$/, '') || 'untitled'
  const inbox = ensureFolder(cache.root, 'Входящие')
  const index = join(inbox, '_Индекс_входящих.md')
  const indexStat = entryStat(index)
  if (indexStat) existing(cache.root, index, 'file')
  const contents = `---
title: ${JSON.stringify(title)}
date: ${today}
source: "orca"
content_type: "note"
status: необработано
channel: "Orca"
telegram_topic: "Inbox"
tags: [inbox, capture]
---

# ${title}

## Raw content

${text}

## Attachments

- Нет

## Processing hints

- Capture source: orca
- Content type: note
- Next step: classify and move to knowledge/project/daily layer.
`
  let stem = `${today}_${slug}`
  let path = join(inbox, `${stem}.md`)
  for (let i = 2;; i++) {
    try {
      writeFileSync(path, contents, { flag: 'wx' })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      stem = `${today}_${slug}_${i}`
      path = join(inbox, `${stem}.md`)
    }
  }
  const alias = title.replace(/\|/g, '\\|').replace(/\]/g, '').trimEnd()
  const line = `- [ ] [[Входящие/${stem}|${alias}]] — raw capture from orca`
  const fallback = `---
title: "Индекс входящих заметок"
updated: ${today}
total: 0
processed: 0
pending: 0
---

# Индекс входящих заметок

## Статистика

- **Всего:** 0
- **Обработано:** 0
- **Ожидают:** 0

---

## Ожидают обработки

- Нет ожидающих обработки.

---

## Последние обработанные
`
  try {
    let updated = (indexStat ? readFileSync(index, 'utf8').replace(/\r\n/g, '\n') : fallback)
      .replace(/updated: .*/, `updated: ${today}`)
    for (const pattern of [/^(total: )(\d+)/m, /^(pending: )(\d+)/m, /^(- \*\*Всего:\*\* )(\d+)/m, /^(- \*\*Ожидают(?: обработки)?:\*\* )(\d+)/gm]) {
      updated = updated.replace(pattern, (_, label: string, count: string) => `${label}${Number(count) + 1}`)
    }
    updated = updated.replace(/^## Ожидают обработки[ \t]*\n(?:[ \t]*\n)*(?:(?:- Нет ожидающих обработки\.|Нет\.)[ \t]*(?:\n|$))?/m, (heading, at: number) => {
      const rest = updated.slice(at + heading.length)
      const gap = rest.startsWith('- [') || rest.startsWith('\n') ? '' : '\n'
      return `## Ожидают обработки\n\n${line}\n${gap}`
    })
    if (indexStat) replaceNote(index, updated, indexStat.mode)
    else writeFileSync(index, updated, { flag: 'wx' })
  } catch (error) {
    unlinkSync(path)
    throw error
  }
  cache.written(path, index)
  return { path }
}

const MONTH = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const WEEKDAY = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', timeZone: 'UTC' })

export function dailyNote(cache: VaultCache, date: string): Output<'vault.daily'> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw vaultError('invalid_params', 'expected YYYY-MM-DD')
  const day = new Date(`${date}T12:00:00Z`)
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date || date.startsWith('0000-')) {
    throw vaultError('invalid_params', 'invalid calendar date')
  }
  const dir = ensureFolder(cache.root, 'Ежедневник')
  const path = join(dir, `${date}.md`)
  const month = MONTH.formatToParts(day).find(({ type }) => type === 'month')?.value
  const contents = `---
title: "Ежедневник — ${date}"
date: ${date}
status: активно
tags: [daily, dashboard]
---

# ${day.getUTCDate()} ${month} ${day.getUTCFullYear()}, ${WEEKDAY.format(day)}

## 🎯 Фокус дня

`
  try {
    writeFileSync(path, contents, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    existing(cache.root, path, 'file')
    return { path, created: false }
  }
  cache.written(path)
  return { path, created: true }
}

export function toggleTask(cache: VaultCache, path: string, { line, expected, checked }: Input<'vault.toggleTask'>): Output<'vault.toggleTask'> {
  const stat = existing(cache.root, path, 'file')
  const text = readFileSync(path, 'utf8')
  const start = expectedLine(text, line, expected)
  const task = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])\](?=[ \t]|$)/.exec(expected)
  if (!task) throw vaultError('invalid_params', 'line is not a task')
  if ((task[2] !== ' ') !== checked) {
    const marker = start + task[1].length
    replaceNote(path, text.slice(0, marker) + (checked ? 'x' : ' ') + text.slice(marker + 1), stat.mode)
    cache.written(path)
  }
  return { ok: true }
}
