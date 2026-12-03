// Парсер Markdown: возвращает текстовые фрагменты, которые панель не интерпретирует как HTML.

export type Inline =
  | { kind: 'text' | 'strong' | 'em' | 'code' | 'wiki' | 'tag'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'embed'; target: string; label: string }
  // Картинка: ![[файл.png|300]] (wiki: true) или ![подпись|300](путь). width — ширина в px из «|300».
  | { kind: 'image'; src: string; alt: string; width: number | null; wiki: boolean }

/** Форматы, которые показывает Chromium; HEIC и прочие остаются ссылкой. */
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i
export type Block =
  | { kind: 'heading'; level: number; text: string; anchor: string; id: string }
  | { kind: 'paragraph'; text: string }
  | Extract<Inline, { kind: 'embed' }>
  | { kind: 'list'; items: ListItem[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; header: string[]; rows: string[][] }
  // Цитата «> …». callout — тип Obsidian callout («> [!note] Заголовок»), иначе null.
  | { kind: 'quote'; callout: string | null; title: string; text: string }

// "| a | b |" 한 줄을 칸 배열로
function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}

// |---|:---:| 같은 구분선인지: 칸마다 :?-{3,}:? 인지 본다 (정규식 중첩 없이 선형으로)
function isSeparator(line: string): boolean {
  if (line.length > 500 || !line.includes('-')) return false
  const row = cells(line)
  return row.length > 0 && row.every((c) => /^:?-{3,}:?$/.test(c))
}
// Номер и исходный текст строки нужны для безопасной записи чекбокса.
export type ListItem = { text: string; checked: boolean | null; line: number; source: string }

const INLINE = /\[\[([^\]]+)\]\]|\*\*([^*]+)\*\*|\*([^*\n]+)\*|`([^`]+)`|(?<=^|\s)#([\p{L}\p{N}_/-]+)|\[([^\]\n]+)\]\(([^)\s]+)\)|!\[\[([^\]]+)\]\]|!\[([^\]\n]*)\]\(([^)\s]+)\)/gu

// «подпись|300» или «подпись|300x200» → подпись и ширина; без «|число» ширины нет.
function sizeSuffix(text: string): { label: string; width: number | null } {
  const m = /^(.*)\|\s*(\d+)(?:x\d+)?\s*$/.exec(text)
  return m ? { label: m[1].trim(), width: Number(m[2]) } : { label: text.trim(), width: null }
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) })
    if (m[1] !== undefined) out.push({ kind: 'wiki', text: m[1] })
    else if (m[2] !== undefined) out.push({ kind: 'strong', text: m[2] })
    else if (m[3] !== undefined) out.push({ kind: 'em', text: m[3] })
    else if (m[5] !== undefined) out.push({ kind: 'tag', text: `#${m[5]}` })
    else if (m[6] !== undefined) out.push({ kind: 'link', text: m[6], href: m[7] ?? '' })
    else if (m[8] !== undefined) {
      const [name, alias] = m[8].split('|', 2)
      const target = name.trim()
      if (IMAGE_EXT.test(target)) out.push({ kind: 'image', src: target, alt: target, width: sizeSuffix(m[8]).width, wiki: true })
      else out.push({ kind: 'embed', target, label: alias?.trim() || target })
    } else if (m[10] !== undefined) {
      const { label, width } = sizeSuffix(m[9] ?? '')
      out.push({ kind: 'image', src: m[10], alt: label, width, wiki: false })
    } else out.push({ kind: 'code', text: m[4] ?? '' })
    last = at + m[0].length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

function listItem(text: string, line: number, source: string): ListItem {
  const task = /^\[([ xX])\](?:[ \t]+|$)/.exec(text)
  return { text: task ? text.slice(task[0].length) : text, checked: task ? task[1] !== ' ' : null, line, source }
}

export type Properties = Record<string, string | string[]>

function frontmatterRange(text: string): { start: number; end: number; body: number } | null {
  const start = /^\uFEFF?---[ \t]*\r?\n/.exec(text)?.[0].length
  if (!start) return null
  const close = /^---[ \t]*(?:\r?\n|$)/gm
  close.lastIndex = start
  const match = close.exec(text)
  return match ? { start, end: match.index, body: close.lastIndex } : null
}

function scalar(raw: string): string {
  const value = raw.trim()
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(["\\nrt])/g, (_, char: string) =>
      char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char)
  }
  return value
}

function flowList(raw: string): string[] {
  const values: string[] = []
  let start = 0
  let quote = ''
  for (let i = 0; i <= raw.length; i++) {
    const char = raw[i]
    if (quote) {
      if (quote === '"' && char === '\\') i++
      else if (quote === "'" && char === "'" && raw[i + 1] === "'") i++
      else if (char === quote) quote = ''
    } else if ((char === "'" || char === '"') && !raw.slice(start, i).trim()) quote = char
    else if (char === ',' || i === raw.length) {
      const value = raw.slice(start, i).trim()
      if (value) values.push(scalar(value))
      start = i + 1
    }
  }
  return values
}

export function parseFrontmatter(text: string): { props: Properties; body: string } {
  const range = frontmatterRange(text)
  if (!range) return { props: {}, body: text }
  const props = new Map<string, string | string[]>()
  let pending: string | null = null
  for (const line of text.slice(range.start, range.end).split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && pending !== null) {
      const list = props.get(pending)
      if (Array.isArray(list)) list.push(scalar(item[1]))
      else props.set(pending, [scalar(item[1])])
      continue
    }
    const field = /^([^\s:#][^:]*):\s*(.*)$/.exec(line)
    pending = null
    if (!field) continue
    const key = scalar(field[1])
    const raw = field[2].trim()
    props.set(key, raw.startsWith('[') && raw.endsWith(']') ? flowList(raw.slice(1, -1)) : scalar(raw))
    if (!raw) pending = key
  }
  return { props: Object.fromEntries(props), body: text.slice(range.body) }
}

export function headingAnchor(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, '')
}

export function parseBlocks(source: string): Block[] {
  const start = frontmatterRange(source)?.body ?? 0
  const lineOffset = start ? (source.slice(0, start).match(/\n/g)?.length ?? 0) : 0
  const lines = source.slice(start).split(/\r?\n/)
  const headingIds = new Set<string>()

  const blocks: Block[] = []
  let para: string[] = []
  let list: ListItem[] | null = null
  let code: string[] | null = null
  let lang = ''

  const flush = () => {
    // 문단은 줄바꿈을 살린다 (Obsidian 처럼 줄마다 줄바꿈)
    if (para.length) blocks.push({ kind: 'paragraph', text: para.join('\n') })
    if (list) blocks.push({ kind: 'list', items: list })
    para = []
    list = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (code) {
      if (line.startsWith('```')) {
        blocks.push({ kind: 'code', lang, text: code.join('\n') })
        code = null
      } else {
        code.push(line)
      }
      continue
    }
    if (line.startsWith('```')) {
      flush()
      code = []
      lang = line.slice(3).trim().toLowerCase()
      continue
    }
    // Цитата: подряд идущие строки «>». Первая строка «[!type] Заголовок» превращает её в callout.
    if (/^\s*>/.test(line)) {
      flush()
      const body: string[] = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, '').trim())
      i--
      const head = /^\[!(\w+)\][+-]?\s*(.*)$/.exec(body[0] ?? '')
      blocks.push({
        kind: 'quote',
        callout: head ? head[1].toLowerCase() : null,
        title: head ? head[2] || head[1].charAt(0).toUpperCase() + head[1].slice(1).toLowerCase() : '',
        text: (head ? body.slice(1) : body).join('\n').trim()
      })
      continue
    }
    // 표: 머리줄 다음에 |---| 구분선이 오면 그 아래 | 로 된 줄을 모두 행으로 본다
    if (line.includes('|') && isSeparator(lines[i + 1] ?? '')) {
      flush()
      const rows = [cells(line)]
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim() !== ''; i++) rows.push(cells(lines[i]))
      i--
      blocks.push({ kind: 'table', header: rows[0], rows: rows.slice(1) })
      continue
    }
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*$/.exec(line)
    const item = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*)$/.exec(line)
    const underline = !heading && !item && /^\s{0,3}[^#>\s]/.test(line)
      ? /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[i + 1] ?? '')
      : null
    if (heading || underline) {
      flush()
      const text = heading ? heading[2].replace(/\s+#+$/, '') : line.trim()
      const label = parseInline(text).map((part) =>
        part.kind === 'embed' ? part.label : part.kind === 'image' ? part.alt
          : part.kind === 'wiki' ? (part.text.split('|')[1] ?? part.text).trim() : part.text
      ).join('')
      const anchor = headingAnchor(label)
      const base = `heading-${anchor || 'section'}`
      let id = base
      for (let n = 2; headingIds.has(id); n++) id = `${base}-${n}`
      headingIds.add(id)
      const level = heading ? heading[1].length : underline?.[1][0] === '=' ? 1 : 2
      blocks.push({ kind: 'heading', level, text, anchor, id })
      if (underline) i++
    } else if (item) {
      if (para.length) flush()
      list = list ?? []
      list.push(listItem(item[1], lineOffset + i + 1, line))
    } else if (line.trim() === '') {
      flush()
    } else if (/^\s*!\[\[[^\]]+\]\]\s*$/.test(line)) {
      const part = parseInline(line.trim())[0]
      if (part?.kind === 'embed') {
        flush()
        blocks.push(part)
      } else {
        if (list) flush()
        para.push(line.trim())
      }
    } else {
      if (list) flush()
      para.push(line.trim())
    }
  }
  if (code) blocks.push({ kind: 'code', lang, text: code.join('\n') })
  flush()
  return blocks
}
