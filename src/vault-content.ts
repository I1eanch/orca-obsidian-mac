import { statSync } from 'node:fs'
import { join } from 'node:path'
import { ignoredWikiRanges, matchesHealthGlob, readHealthSettings } from './health-settings.ts'
import { ATTACHMENT, noteName, resolveTarget, type LinkIndex } from './links.ts'
import { IMAGE_EXT } from './markdown.ts'
import { frontmatter, inTable, maskCode, sourceLinks } from './markdown-source.ts'
import type { HealthIssue, Output } from './protocol.ts'
import { isInside } from './tree.ts'
import { NOTE_EXT, pathKey, relativeTarget, vaultError } from './vault-files.ts'

const orcaKey = (value: string): string => value.normalize('NFC').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase()

export function vaultHealth(root: string, index: LinkIndex): Output<'vault.health'> {
  const { orphanIgnore, linkIgnoreFiles, linkIgnoreFrontmatter } = readHealthSettings(root)
  const issues: HealthIssue[] = []
  const existing = new Map<string, boolean>()
  const byPath = new Map(index.files.map(({ path }, i) => [pathKey(path), i]))
  const orcaPaths = new Set<string>()
  const orcaNames = new Map<string, boolean>()
  for (const { rel } of index.files) {
    const path = orcaKey(rel)
    const stem = path.replace(NOTE_EXT, '')
    orcaPaths.add(path)
    orcaPaths.add(stem)
    const name = stem.slice(stem.lastIndexOf('/') + 1)
    orcaNames.set(name, !orcaNames.has(name))
  }
  const rootBase = join(root, '_')
  function hasFile(path: string): boolean {
    const key = pathKey(path)
    let found = existing.get(key)
    if (found !== undefined) return found
    found = false
    if (isInside(root, path)) {
      try {
        found = statSync(path, { throwIfNoEntry: false })?.isFile() === true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
      }
    }
    existing.set(key, found)
    return found
  }
  const linked = index.adj.map((neighbors) => neighbors.length > 0)
  index.files.forEach(({ path, rel, text }, i) => {
    const ignoreBroken = matchesHealthGlob(linkIgnoreFiles, rel)
    const ignored = ignoredWikiRanges(text, linkIgnoreFrontmatter)
    let ignoredAt = 0
    let line = 0
    let nextLine = 0
    for (const link of sourceLinks(text)) {
      let kind: HealthIssue['kind'] | undefined
      let target = link.target
      const template = target.includes('{{') || target.includes('<%')
      if (link.kind === 'wiki') {
        while (ignoredAt < ignored.length && link.at >= ignored[ignoredAt][1]) ignoredAt++
        if (ignoredAt < ignored.length && link.at >= ignored[ignoredAt][0]) continue
        if (link.image && (IMAGE_EXT.test(target) || /\.(heic|heif|ico|tiff?)$/i.test(target))) kind = 'wiki-image'
        else if (!ignoreBroken && !template && target && !ATTACHMENT.test(target)) {
          if (resolveTarget(index, target) === undefined) kind = 'broken-link'
          else if (!link.image) {
            const key = orcaKey(target)
            const separator = link.raw.indexOf('|')
            if (!orcaPaths.has(key) && (key.includes('/') || !orcaNames.get(key.replace(NOTE_EXT, '')))) kind = 'orca-link'
            else if (separator > 0 && link.raw[separator - 1] === '\\') {
              const start = link.at === 0 ? 0 : text.lastIndexOf('\n', link.at - 1) + 1
              const end = text.indexOf('\n', link.at)
              if (inTable(text, start, end < 0 ? text.length : end)) kind = 'orca-link'
            }
          }
        }
        target = kind === 'orca-link' ? link.raw.split(/\\?\|/, 1)[0] : link.raw
      } else {
        if (link.image ? ignoreBroken : template) continue
        const resolved = relativeTarget(path, target)
        if (!resolved) continue
        if (!link.image && !NOTE_EXT.test(resolved.path)) continue
        const k = pathKey(resolved.path)
        let other = byPath.get(k)
        let found = other !== undefined || hasFile(resolved.path)
        if (!found) {
          const rootTarget = relativeTarget(rootBase, target)
          if (rootTarget) {
            other = byPath.get(pathKey(rootTarget.path))
            found = other !== undefined || hasFile(rootTarget.path)
          }
        }
        if (!found && !ignoreBroken) kind = link.image ? 'broken-image' : 'broken-link'
        if (!link.image && other !== undefined && other !== i) linked[other] = linked[i] = true
      }
      if (!kind) continue
      while (nextLine >= 0 && nextLine <= link.at) {
        line++
        const newline = text.indexOf('\n', nextLine)
        nextLine = newline < 0 ? -1 : newline + 1
      }
      issues.push({ kind, note: path, line, target })
    }
  })
  index.files.forEach(({ path, rel }, i) => {
    if (!linked[i] && !rel.startsWith('Ежедневник/') && !rel.split('/').some((segment) => segment.startsWith('_')) &&
      !matchesHealthGlob(orphanIgnore, rel)) {
      issues.push({ kind: 'orphan', note: path, line: 0, target: '' })
    }
  })
  return { issues, notes: index.files.length }
}

const EMBED_LIMIT = 200_000
function sectionKey(value: string): string {
  try {
    value = decodeURIComponent(value)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
  }
  return value.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase()
}

function section(body: string, target: string): string | undefined {
  const key = sectionKey(target)
  const headings = /^ {0,3}(?:(#{1,6})(?:[ \t]+[^\r\n]*|(?=\r?$))|[^#>\s][^\r\n]*\r?\n {0,3}(=+|-+)[ \t]*(?=\r?$))/gm
  let start = -1
  let level = 0
  for (const heading of maskCode(body).matchAll(headings)) {
    const depth = heading[1]?.length ?? (heading[2][0] === '=' ? 1 : 2)
    if (start >= 0) {
      if (depth <= level) return body.slice(start, heading.index)
      continue
    }
    const newline = body.indexOf('\n', heading.index)
    const row = body.slice(heading.index, newline < 0 ? body.length : newline)
    const title = heading[1] ? row.trim().replace(/^#{1,6}[ \t]*/, '').replace(/\s+#+\s*$/, '') : row
    if (sectionKey(title) === key) {
      start = heading.index
      level = depth
    }
  }
  if (start >= 0) return body.slice(start)
}

export function embedNote(index: LinkIndex, from: string, target: string): Output<'vault.embed'> {
  const value = target.split(/\\?\|/, 1)[0]
  const hash = value.indexOf('#')
  const name = (hash < 0 ? value : value.slice(0, hash)).trim()
  const i = name ? resolveTarget(index, name) : index.files.findIndex(({ path }) => pathKey(path) === pathKey(from))
  if (i === undefined || i < 0) return { path: null, name, text: '' }
  const file = index.files[i]
  const body = file.text.slice(frontmatter(file.text)?.end ?? 0)
  const text = hash < 0 ? body : section(body, value.slice(hash + 1))
  if (text === undefined) return { path: null, name: noteName(file.rel), text: '' }
  if (Buffer.byteLength(text) > EMBED_LIMIT) throw vaultError('too_large', 'embedded text too large')
  return { path: file.path, name: noteName(file.rel), text }
}
