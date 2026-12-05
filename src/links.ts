// Индекс ссылок хранилища: кто на кого ссылается через [[wikilinks]]. Без ввода-вывода,
// поэтому проверяется node --test. Воркер читает файлы и передаёт сюда только тексты.
import { wikiLinks } from './markdown-source.ts'
import { noteProperties } from './note-properties.ts'

/** Заметка хранилища: абсолютный путь, путь внутри хранилища через '/', текст. */
export type NoteFile = { path: string; rel: string; text: string }

export type LinkIndex = {
  files: NoteFile[]
  /** Исходящие ссылки на найденные заметки, без повторов и без ссылки на себя. */
  out: number[][]
  /** Входящие ссылки (обратные). */
  in: number[][]
  /** Соседи без учёта направления: для графа. */
  adj: number[][]
  /** Имена из [[...]], для которых заметки нет. */
  missing: string[][]
  byPath: Map<string, number>
  byName: Map<string, number>
}

export type GraphNode = { name: string; path: string; group: string; degree: number; type: string | null; status: string | null; missing?: true }
export type GraphData = { nodes: GraphNode[]; edges: [number, number][]; focus: number | null; total: number }

// Вложения не считаем ни заметками, ни «пропавшими» ссылками.
export const ATTACHMENT = /\.(png|jpe?g|gif|svg|webp|bmp|avif|heic|heif|ico|tiff?|pdf|zip|mp3|flac|mp4|m4a|wav|ogg|webm|mov|canvas|base|csv|txt|docx?|xlsx?|pptx?|epub)$/i

const key = (s: string): string => s.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.md$/i, '').normalize('NFC').toLowerCase()
const baseName = (k: string): string => k.slice(k.lastIndexOf('/') + 1)
const cachedTargets = new WeakMap<NoteFile, string[]>()

/** Цели ссылок из текста: без псевдонима (|), заголовка (#) и блока (^). */
export function linkTargets(text: string): string[] {
  const out: string[] = []
  for (const { target } of wikiLinks(text)) {
    if (target && !ATTACHMENT.test(target)) out.push(target)
  }
  return out
}

/** Имя заметки для показа: имя файла без .md. */
export function noteName(rel: string): string {
  return baseName(rel.replace(/\\/g, '/')).replace(/\.md$/i, '')
}

export function topFolder(rel: string): string {
  const slash = rel.search(/[/\\]/)
  return slash > 0 ? rel.slice(0, slash) : ''
}

export function buildIndex(files: NoteFile[]): LinkIndex {
  const byPath = new Map<string, number>()
  const byName = new Map<string, number>()
  files.forEach((f, i) => {
    const k = key(f.rel)
    byPath.set(k, i)
    // Как в Obsidian: при одинаковых именах побеждает заметка с самым коротким путём.
    const prev = byName.get(baseName(k))
    if (prev === undefined || files[prev].rel.length > f.rel.length) byName.set(baseName(k), i)
  })
  const index: LinkIndex = {
    files,
    out: files.map(() => []),
    in: files.map(() => []),
    adj: files.map(() => []),
    missing: files.map(() => []),
    byPath,
    byName
  }
  const adjSets = files.map(() => new Set<number>())
  files.forEach((f, i) => {
    let targets = cachedTargets.get(f)
    if (!targets) {
      targets = linkTargets(f.text)
      cachedTargets.set(f, targets)
    }
    if (!targets.length) return
    const seen = new Set<number>()
    const lost = new Set<string>()
    for (const target of targets) {
      const j = resolveTarget(index, target)
      if (j === undefined) lost.add(target)
      else if (j !== i && !seen.has(j)) {
        seen.add(j)
        index.out[i].push(j)
        index.in[j].push(i)
        adjSets[i].add(j)
        adjSets[j].add(i)
      }
    }
    index.missing[i] = [...lost]
  })
  index.adj = adjSets.map((s) => [...s])
  return index
}

/** Находит заметку по тексту ссылки: сначала по пути внутри хранилища, потом по имени. */
export function resolveTarget(index: Pick<LinkIndex, 'byPath' | 'byName'>, target: string): number | undefined {
  const k = key(target)
  if (!k) return undefined
  return index.byPath.get(k) ?? index.byName.get(baseName(k))
}

const UNRESOLVED_LIMIT = 60
const countableMissing = (target: string): boolean => !target.includes('{{') && !target.includes('<%')

function graphOf(index: LinkIndex, picked: number[], focus: number | null, degree: number[], unresolved?: boolean): GraphData {
  const local = new Map(picked.map((g, l) => [g, l]))
  const edges: [number, number][] = []
  const nodes: GraphNode[] = picked.map((g) => {
    const file = index.files[g]
    const { rel } = file
    const properties = noteProperties(file)
    return {
      name: noteName(rel),
      path: index.files[g].path,
      group: topFolder(rel),
      degree: degree[g],
      type: properties.get('type')?.[0] || null,
      status: properties.get('status')?.[0] || null,
    }
  })
  const missing = unresolved ? new Map<string, number>() : undefined
  picked.forEach((g, from) => {
    for (const target of index.out[g]) {
      const to = local.get(target)
      if (to !== undefined) edges.push([from, to])
    }
    if (!missing) return
    const seen = new Set<number>()
    for (const target of index.missing[g]) {
      if (!countableMissing(target)) continue
      const normalized = key(target).replace(/^(?:\.\/)+/, '')
      let to = missing.get(normalized)
      if (to === undefined) {
        if (missing.size >= UNRESOLVED_LIMIT) continue
        to = nodes.length
        missing.set(normalized, to)
        nodes.push({ name: noteName(target), path: '', group: '', degree: 0, type: null, status: null, missing: true })
      }
      if (seen.has(to)) continue
      seen.add(to)
      nodes[from].degree++
      nodes[to].degree++
      edges.push([from, to])
    }
  })
  return { nodes, edges, focus: focus === null ? null : (local.get(focus) ?? null), total: index.files.length }
}

function graphDegrees(index: LinkIndex, allowed: boolean[]): number[] {
  return index.adj.map((neighbors, i) => {
    if (!allowed[i]) return 0
    let degree = 0
    for (const neighbor of neighbors) if (allowed[neighbor]) degree++
    return degree
  })
}

const byDegree = (degree: number[]) => (a: number, b: number) => degree[b] - degree[a] || a - b
const isHub = (file: NoteFile): boolean => noteName(file.rel).startsWith('_')

/** Общий граф: самые связанные заметки (без одиночек), не больше limit. */
export function globalGraph(index: LinkIndex, limit: number, { folder, hideHubs, unresolved }: {
  folder?: string | null
  hideHubs?: boolean
  unresolved?: boolean
} = {}): GraphData {
  const allowed = index.files.map((file) =>
    (folder == null || topFolder(file.rel) === folder) && (!hideHubs || !isHub(file))
  )
  const degree = graphDegrees(index, allowed)
  const picked = index.files
    .map((_, i) => i)
    .filter((i) => degree[i] > 0 || unresolved && allowed[i] && index.missing[i].some(countableMissing))
    .sort(byDegree(degree))
    .slice(0, limit)
  return graphOf(index, picked, null, degree, unresolved)
}

/** Сначала ближайшие соседи, затем их соседи; внутри слоя — по числу связей. */
export function localGraph(index: LinkIndex, focus: number, limit: number, { depth = 1, hideHubs, unresolved }: {
  depth?: 1 | 2
  hideHubs?: boolean
  unresolved?: boolean
} = {}): GraphData {
  const allowed = index.files.map((file, i) => i === focus || !hideHubs || !isHub(file))
  const degree = graphDegrees(index, allowed)
  const compare = byDegree(degree)
  const picked = [focus]
  const seen = new Set(picked)
  let layer = picked
  for (let distance = 0; distance < depth && picked.length < limit; distance++) {
    const next: number[] = []
    for (const node of layer) {
      for (const neighbor of index.adj[node]) {
        if (!allowed[neighbor] || seen.has(neighbor)) continue
        seen.add(neighbor)
        next.push(neighbor)
      }
    }
    if (!next.length) break
    next.sort(compare)
    layer = next.slice(0, limit - picked.length)
    picked.push(...layer)
  }
  return graphOf(index, picked, focus, degree, unresolved)
}
