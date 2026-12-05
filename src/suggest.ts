export type SuggestOption = { value: string; label: string }
export type Suggestion = SuggestOption & { start: number; end: number }

type Ranked = Suggestion & { rank: number }

const LIMIT = 8
const alphabet = new Intl.Collator('ru', { sensitivity: 'base' })
const boundary = /[/_\s-]/

function rankOrder(a: Ranked, b: Ranked): number {
  return a.rank - b.rank || a.label.length - b.label.length || alphabet.compare(a.label, b.label)
}

// Строчная форма может длиннее исходной (например, «İ» → «i̇»).
function displayRange(label: string, lower: string, start: number, end: number): [number, number] {
  if (label.length === lower.length) return [start, end]
  let at = 0
  let offset = 0
  let from = 0
  for (const char of label) {
    const next = at + char.toLowerCase().length
    if (at <= start && start < next) from = offset
    offset += char.length
    if (end <= next) return [from, offset]
    at = next
  }
  return [from, label.length]
}

export function suggest(options: readonly SuggestOption[], raw: string): { exact: SuggestOption | null; matches: Suggestion[] } {
  const typed = raw.trim().normalize('NFC').toLowerCase()
  if (!typed) return { exact: null, matches: [] }
  const query = typed.replaceAll('ё', 'е')
  const best: Ranked[] = []
  let exact: SuggestOption | null = null
  let exactSpelling = false
  for (const option of options) {
    const label = option.label.normalize('NFC')
    const lower = label.toLowerCase()
    const folded = lower.replaceAll('ё', 'е')
    let hit = folded.indexOf(query)
    if (hit < 0) continue
    if (folded === query && (!exact || (!exactSpelling && lower === typed))) {
      exact = option
      exactSpelling = lower === typed
    }
    let rank = hit === 0 ? 0 : 2
    if (rank === 2) {
      for (let i = hit; i >= 0; i = folded.indexOf(query, i + 1)) {
        if (!boundary.test(folded[i - 1])) continue
        hit = i
        rank = 1
        break
      }
    }
    const [start, end] = displayRange(label, lower, hit, hit + query.length)
    const item = { value: option.value, label, start, end, rank }
    const before = best.findIndex((other) => rankOrder(item, other) < 0)
    if (before >= 0) best.splice(before, 0, item)
    else if (best.length < LIMIT) best.push(item)
    if (best.length > LIMIT) best.pop()
  }
  return { exact, matches: best.map(({ value, label, start, end }) => ({ value, label, start, end })) }
}
