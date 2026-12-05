// Замена кода пробелами сохраняет позиции ссылок и номера строк исходника.
const FENCE = /^[ \t]*(?:> ?[ \t]*)*(`{3,}|~{3,})(.*)/gm
const escaped = (text: string, position: number): boolean => {
  let start = position
  while (start > 0 && text[start - 1] === '\\') start--
  return (position - start) % 2 !== 0
}

export function maskCode(text: string, fill: ' ' | '\0' = ' '): string {
  if (!text.includes('`') && !text.includes('~~~')) return text
  const chunks: string[] = []
  let last = 0
  const mask = (start: number, end: number) => {
    chunks.push(text.slice(last, start), text.slice(start, end).replace(/[^\r\n]/g, fill))
    last = end
  }
  const inline = (start: number, end: number) => {
    const chunk = text.slice(start, end)
    if (!chunk.includes('`')) return
    const ticks = [...chunk.matchAll(/`+|\r?\n[ \t]*\r?\n/g)]
    const next: (number | undefined)[] = []
    const byLength = new Map<number, number>()
    for (let i = ticks.length - 1; i >= 0; i--) {
      const run = ticks[i][0]
      if (run[0] !== '`') byLength.clear()
      else {
        next[i] = byLength.get(run.length)
        byLength.set(run.length, i)
      }
    }
    for (let i = 0; i < ticks.length; i++) {
      const close = next[i]
      if (close === undefined || escaped(text, start + ticks[i].index)) continue
      mask(start + ticks[i].index, start + ticks[close].index + ticks[close][0].length)
      i = close
    }
  }
  let start = 0
  let open: RegExpExecArray | undefined
  for (const line of text.matchAll(FENCE)) {
    if (open) {
      if (line[1][0] !== open[1][0] || line[1].length < open[1].length || line[2].trim()) continue
      start = line.index + line[0].length
      mask(open.index, start)
      open = undefined
    } else if (line[1][0] !== '`' || !line[2].includes('`')) {
      inline(start, line.index)
      open = line
    }
  }
  if (open) mask(open.index, text.length)
  else inline(start, text.length)
  if (!chunks.length) return text
  chunks.push(text.slice(last))
  return chunks.join('')
}

export function frontmatter(text: string): { yaml: string; end: number } | undefined {
  if (!/^(?:\uFEFF)?---[ \t]*\r?\n/.test(text)) return undefined
  const opener = text.indexOf('\n') + 1
  const close = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm
  close.lastIndex = opener
  const match = close.exec(text)
  if (match) return { yaml: text.slice(opener, match.index), end: close.lastIndex }
}

export type WikiLink = { kind: 'wiki'; image: boolean; at: number; start: number; end: number; after: number; target: string; raw: string }
export type MarkdownLink = { kind: 'markdown'; image: boolean; at: number; start: number; end: number; after: number; target: string }
const WIKI = /(!?)\[\[([^\]\r\n]+)\]\]/g
const LINK_TOKEN = /(!?)\[\[([^\]\r\n]+)\]\]|!?\[|\]|[\r\n]/g
const WIKI_SUFFIX = /\\?\||#/

function wiki(text: string, match: RegExpExecArray): WikiLink {
  const [, bang, content] = match
  const at = match.index
  const valueAt = at + bang.length + 2
  const raw = text.slice(valueAt, valueAt + content.length)
  const path = raw.split(WIKI_SUFFIX, 1)[0]
  const target = path.trim()
  const start = valueAt + path.length - path.trimStart().length
  return { kind: 'wiki', image: !!bang, at, start, end: start + target.length, after: at + match[0].length, target, raw }
}

export function* wikiLinks(text: string): IterableIterator<WikiLink> {
  if (!text.includes('[[')) return
  for (const match of maskCode(text).matchAll(WIKI)) {
    if (!escaped(text, match.index)) yield wiki(text, match)
  }
}

// Поддерживаем скобки в путях, угловые скобки и необязательный Markdown title.
const LINK_TAIL = /[ \t]*(?:(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\([^\r\n)]*\))[ \t]*)?\)/y

function destination(text: string, at: number): { after: number; end: number; target: string } | undefined {
  const angle = text[at] === '<'
  const start = at + Number(angle)
  let depth = 0
  let end = start
  for (; end < text.length; end++) {
    const c = text[end]
    if (c === '\r' || c === '\n') return
    if (c === '\\' && /[\\()<> ]/.test(text[end + 1] ?? '')) end++
    else if (angle) {
      if (c === '>') break
    } else if (c === '(') depth++
    else if (c === ')') {
      if (!depth) break
      depth--
    } else if (!depth && (c === ' ' || c === '\t')) break
  }
  if (angle && text[end] !== '>') return
  LINK_TAIL.lastIndex = end + Number(angle)
  if (!LINK_TAIL.test(text)) return
  return { after: LINK_TAIL.lastIndex, end: end + Number(angle), target: text.slice(start, end) }
}

export function* sourceLinks(text: string): IterableIterator<WikiLink | MarkdownLink> {
  if (!text.includes('[')) return
  const visible = maskCode(text)
  const tokens = new RegExp(LINK_TOKEN)
  const brackets: { at: number; image: boolean }[] = []
  let match: RegExpExecArray | null
  while ((match = tokens.exec(visible))) {
    const at = match.index
    if (escaped(text, at)) continue
    if (match[1] !== undefined) yield wiki(text, match)
    else if (match[0] === '\r' || match[0] === '\n') brackets.length = 0
    else if (match[0] !== ']') brackets.push({ at, image: match[0] === '![' })
    else {
      const open = brackets.pop()
      if (!open || visible[at + 1] !== '(') continue
      let pos = at + 2
      while (visible[pos] === ' ' || visible[pos] === '\t') pos++
      const dest = destination(text, pos)
      if (!dest) continue
      tokens.lastIndex = dest.after
      yield { kind: 'markdown', ...open, start: pos, ...dest }
    }
  }
}

const PIPE = /(?<!\\)\|/
const TABLE_DIVIDER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t\r]*$/

export function inTable(text: string, start: number, end: number): boolean {
  if (!PIPE.test(text.slice(start, end))) return false
  const next = text.indexOf('\n', end)
  if (next >= 0) {
    const after = text.indexOf('\n', next + 1)
    const row = text.slice(next + 1, after < 0 ? text.length : after)
    if (PIPE.test(row) && TABLE_DIVIDER.test(row)) return true
  }
  while (start > 0) {
    const last = start - 1
    start = text.lastIndexOf('\n', last - 1) + 1
    const row = text.slice(start, last)
    if (!PIPE.test(row)) break
    if (TABLE_DIVIDER.test(row)) return true
  }
  return false
}
