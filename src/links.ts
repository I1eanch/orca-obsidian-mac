// Индекс ссылок хранилища: кто на кого ссылается через [[wikilinks]]. Без ввода-вывода,
// поэтому проверяется node --test. Воркер читает файлы и передаёт сюда только тексты.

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

export type GraphNode = { name: string; path: string; group: string; degree: number }
export type GraphData = { nodes: GraphNode[]; edges: [number, number][]; focus: number | null; total: number }

// Встраивания вложений (![[photo.png]]) — не заметки, их не считаем ни ссылками, ни «пропавшими».
const ATTACHMENT = /\.(png|jpe?g|gif|svg|webp|bmp|heic|pdf|mp3|mp4|m4a|wav|ogg|webm|mov|canvas|base)$/i
const WIKI = /\[\[([^\]\n]+)\]\]/g

const key = (s: string): string => s.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.md$/i, '').toLowerCase()
const baseName = (k: string): string => k.slice(k.lastIndexOf('/') + 1)

/** Цели ссылок из текста: без псевдонима (|), заголовка (#) и блока (^). */
export function linkTargets(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(WIKI)) {
    const target = m[1].split('|')[0].split('#')[0].trim()
    if (target && !ATTACHMENT.test(target)) out.push(target)
  }
  return out
}

/** Имя заметки для показа: имя файла без .md. */
export function noteName(rel: string): string {
  return baseName(rel.replace(/\\/g, '/')).replace(/\.md$/i, '')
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
    const seen = new Set<number>()
    const lost = new Set<string>()
    for (const target of linkTargets(f.text)) {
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

function graphOf(index: LinkIndex, picked: number[], focus: number | null): GraphData {
  const local = new Map(picked.map((g, l) => [g, l]))
  const edges: [number, number][] = []
  picked.forEach((g, l) => {
    for (const n of index.adj[g]) {
      const m = local.get(n)
      if (m !== undefined && m > l) edges.push([l, m])
    }
  })
  const nodes = picked.map((g) => {
    const rel = index.files[g].rel.replace(/\\/g, '/')
    const slash = rel.indexOf('/')
    return {
      name: noteName(rel),
      path: index.files[g].path,
      group: slash > 0 ? rel.slice(0, slash) : '',
      degree: index.adj[g].length
    }
  })
  return { nodes, edges, focus: focus === null ? null : (local.get(focus) ?? null), total: index.files.length }
}

const byDegree = (index: LinkIndex) => (a: number, b: number) => index.adj[b].length - index.adj[a].length || a - b

/** Общий граф: самые связанные заметки (без одиночек), не больше limit. */
export function globalGraph(index: LinkIndex, limit: number): GraphData {
  const picked = index.files
    .map((_, i) => i)
    .filter((i) => index.adj[i].length > 0)
    .sort(byDegree(index))
    .slice(0, limit)
  return graphOf(index, picked, null)
}

/** Локальный граф: заметка и её соседи (ссылки и обратные ссылки), самые связанные первыми. */
export function localGraph(index: LinkIndex, focus: number, limit: number): GraphData {
  const neighbors = [...index.adj[focus]].sort(byDegree(index)).slice(0, Math.max(0, limit - 1))
  return graphOf(index, [focus, ...neighbors], focus)
}
