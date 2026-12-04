import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { frontmatter } from './markdown-source.ts'
import { entryStat, vaultError } from './vault-files.ts'

const FILE = '.orca-obsidian.json'
type Glob = string[]

function object(value: unknown, key: string): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  throw vaultError('invalid_params', `${FILE}: ${key} must be an object`)
}

function strings(settings: Record<string, unknown>, key: string): string[] {
  const value = settings[key]
  if (value === undefined) return []
  if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) return value
  throw vaultError('invalid_params', `${FILE}: health.${key} must be an array of strings`)
}

export function readHealthSettings(root: string): {
  orphanIgnore: Glob[]
  linkIgnoreFiles: Glob[]
  linkIgnoreFrontmatter: Set<string>
} {
  const path = join(root, FILE)
  const stat = entryStat(path)
  let settings: Record<string, unknown> = {}
  if (stat) {
    if (!stat.isFile()) throw vaultError('invalid_params', `${FILE}: expected a regular file`)
    let source: string | undefined
    try {
      source = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (source !== undefined) {
      let parsed: unknown
      try {
        parsed = JSON.parse(source)
      } catch {
        throw vaultError('invalid_params', `${FILE}: invalid JSON`)
      }
      const config = object(parsed, 'configuration')
      if (config.health !== undefined) settings = object(config.health, 'health')
    }
  }
  return {
    orphanIgnore: strings(settings, 'orphanIgnore').map((pattern) => pattern.normalize('NFC').split('/')),
    linkIgnoreFiles: strings(settings, 'linkIgnoreFiles').map((pattern) => pattern.normalize('NFC').split('/')),
    linkIgnoreFrontmatter: new Set(strings(settings, 'linkIgnoreFrontmatter')),
  }
}

// Повторяем только последнюю «звёздочку»: не перебираем все комбинации длины.
function matchSegment(pattern: string, name: string): boolean {
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === name
  let p = 0
  let n = 0
  let star = -1
  let consumed = 0
  while (n < name.length) {
    const char = name.codePointAt(n)!
    if (pattern[p] === '*') {
      star = p++
      consumed = n
    } else if (pattern[p] === '?' || pattern.codePointAt(p) === char) {
      p += pattern[p] === '?' || char <= 0xffff ? 1 : 2
      n += char <= 0xffff ? 1 : 2
    } else if (star >= 0) {
      consumed += name.codePointAt(consumed)! <= 0xffff ? 1 : 2
      n = consumed
      p = star + 1
    } else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

export function matchesHealthGlob(patterns: Glob[], rel: string): boolean {
  if (!patterns.length) return false
  const names = rel.normalize('NFC').split('/')
  return patterns.some((pattern) => {
    if (pattern.length === 1) return names.length === 1 && matchSegment(pattern[0], names[0])
    let p = 0
    let n = 0
    let star = -1
    let consumed = 0
    while (n < names.length) {
      if (pattern[p] === '**') {
        star = p++
        consumed = n
      } else if (p < pattern.length && matchSegment(pattern[p], names[n])) {
        p++
        n++
      } else if (star >= 0) {
        n = ++consumed
        p = star + 1
      } else return false
    }
    while (pattern[p] === '**') p++
    return p === pattern.length
  })
}

type WikiRange = [start: number, end: number]
const NO_RANGES: readonly WikiRange[] = []

export function ignoredWikiRanges(text: string, keys: Set<string>): readonly WikiRange[] {
  if (!keys.size) return NO_RANGES
  const matter = frontmatter(text)
  if (!matter?.yaml.includes('[[')) return NO_RANGES
  const ranges: WikiRange[] = []
  const offset = text.indexOf('\n') + 1
  const properties = /^([ \t]*)(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\r\n]|'')*)'|((?![-?][ \t])[^"'#:\s][^:\r\n]*?))[ \t]*:(?=[ \t]|\r?$)/gm
  let indent: number | undefined
  let start: number | undefined
  for (const match of matter.yaml.matchAll(properties)) {
    const [, space, double, single, plain] = match
    indent ??= space.length
    if (space.length !== indent) continue
    if (start !== undefined) ranges.push([start, offset + match.index])
    const key = double?.replace(/\\(["\\])/g, '$1') ?? single?.replace(/''/g, "'") ?? plain.trimEnd()
    start = keys.has(key) ? offset + match.index + match[0].length : undefined
  }
  if (start !== undefined) ranges.push([start, offset + matter.yaml.length])
  return ranges
}
