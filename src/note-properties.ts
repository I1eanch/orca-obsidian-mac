import type { NoteFile } from './links.ts'
import { frontmatter } from './markdown-source.ts'

const cached = new WeakMap<NoteFile, Map<string, string[]>>()

function scalar(raw: string): string | undefined {
  const value = raw.trim()
  if (value.startsWith('"')) {
    const quoted = /^"(?:\\.|[^"\\])*"/.exec(value)?.[0]
    if (quoted) {
      try { return (JSON.parse(quoted) as string).trim() }
      catch { return quoted.slice(1, -1).trim() }
    }
  }
  if (value.startsWith("'")) {
    const quoted = /^'(?:''|[^'])*'/.exec(value)?.[0]
    if (quoted) return quoted.slice(1, -1).replace(/''/g, "'").trim()
  }
  const clean = value.replace(/\s+#.*$/, '').trimEnd()
  if (/^(?:null|~|\{\s*\}|#(?:\s.*)?)$/i.test(clean)) return undefined
  return clean
}

export function noteProperties(file: NoteFile): Map<string, string[]> {
  const prev = cached.get(file)
  if (prev) return prev
  const properties = new Map<string, string[]>()
  const yaml = frontmatter(file.text)?.yaml
  let indent: number | undefined
  let list: string[] | undefined
  let block: string[] | undefined
  let flow: { values: string[]; text: string } | undefined
  function setValue(values: string[], raw: string) {
    const array = /^\[([\s\S]*)\]\s*(?:#.*)?$/.exec(raw)
    if (array) {
      for (const [item] of array[1].matchAll(/(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,'"])+/g)) {
        if (item.trim()) values.push(scalar(item) ?? '')
      }
    } else if (raw) values.push(scalar(raw) ?? '')
  }
  for (const line of yaml?.split(/\r?\n/) ?? []) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const property = /^([ \t]*)("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|(?![-?][ \t])[^"'#:\s][^:\r\n]*?)[ \t]*:(?=[ \t]|$)[ \t]*(.*)$/.exec(line)
    if (property && (indent === undefined || property[1].length === indent)) {
      if (flow) setValue(flow.values, flow.text)
      flow = undefined
      indent ??= property[1].length
      const name = scalar(property[2])
      list = block = undefined
      if (!name) continue
      const values: string[] = []
      properties.set(name, values)
      const raw = property[3].trim()
      if (!raw || /^#(?:\s|$)/.test(raw)) list = values
      else if (/^[|>][-+\d]*(?:\s*#.*)?$/.test(raw)) block = values
      else if (raw.startsWith('[') && !raw.startsWith('[[') && !/\]\s*(?:#.*)?$/.test(raw)) flow = { values, text: raw }
      else setValue(values, raw)
    } else if (flow) {
      flow.text += '\n' + line
      if (/\]\s*(?:#.*)?$/.test(line)) {
        setValue(flow.values, flow.text)
        flow = undefined
      }
    } else if (block && /^[ \t]+/.test(line)) {
      block[0] = block[0] ? `${block[0]}\n${line.trim()}` : line.trim()
    } else if (list) {
      const item = /^[ \t]*-[ \t]+(.+)$/.exec(line)
      if (item) list.push(scalar(item[1]) ?? '')
    }
  }
  if (flow) setValue(flow.values, flow.text)
  cached.set(file, properties)
  return properties
}
