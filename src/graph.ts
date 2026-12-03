// Раскладка графа заметок (Fruchterman–Reingold). Без DOM, поэтому проверяется node --test.
// Узлы отталкиваются, связи притягивают, слабая гравитация держит всё в рамке.
// Старт — спираль «подсолнуха», а не случайные точки: одна и та же база рисуется одинаково.

export type Point = { x: number; y: number }
export type LayoutOptions = {
  width: number
  height: number
  /** Узел, закреплённый в центре (текущая заметка в локальном графе). */
  focus?: number | null
  iterations?: number
  /** Отступ от краёв, чтобы кружки и подписи не обрезались. */
  margin?: number
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

export function layout(count: number, edges: readonly (readonly [number, number])[], options: LayoutOptions): Point[] {
  const { width, height, focus = null, iterations = 300, margin = 16 } = options
  const cx = width / 2
  const cy = height / 2
  if (count === 0) return []
  if (count === 1) return [{ x: cx, y: cy }]

  const innerW = Math.max(1, width - 2 * margin)
  const innerH = Math.max(1, height - 2 * margin)
  // k — желаемое расстояние между соседями: площадь делится поровну на все узлы.
  const k = 0.9 * Math.sqrt((innerW * innerH) / count)
  const spread = Math.min(innerW, innerH) / 2
  const pos: Point[] = Array.from({ length: count }, (_, i) => {
    const r = spread * Math.sqrt((i + 0.5) / count)
    return { x: cx + r * Math.cos(i * GOLDEN_ANGLE), y: cy + r * Math.sin(i * GOLDEN_ANGLE) }
  })
  if (focus !== null && focus >= 0 && focus < count) pos[focus] = { x: cx, y: cy }

  const dx = new Float64Array(count)
  const dy = new Float64Array(count)
  let temperature = spread / 4
  const cooling = temperature / (iterations + 1)
  // Хаб (индекс, MOC) связан с десятками заметок: полная сила рёбер стянула бы всё в один ком.
  // Делим притяжение на √степени хаба — соседи остаются рядом, но не налезают друг на друга.
  const degree = new Array<number>(count).fill(0)
  for (const [a, b] of edges) {
    degree[a]++
    degree[b]++
  }

  for (let step = 0; step < iterations; step++) {
    dx.fill(0)
    dy.fill(0)
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let ex = pos[i].x - pos[j].x
        let ey = pos[i].y - pos[j].y
        let d2 = ex * ex + ey * ey
        if (d2 < 0.01) {
          // Совпавшие точки разводим детерминированно, иначе направление не определено.
          ex = 0.1 * ((i % 7) - 3 || 1)
          ey = 0.1 * ((j % 5) - 2 || 1)
          d2 = ex * ex + ey * ey
        }
        const force = (k * k) / d2
        dx[i] += ex * force
        dy[i] += ey * force
        dx[j] -= ex * force
        dy[j] -= ey * force
      }
    }
    for (const [a, b] of edges) {
      const ex = pos[a].x - pos[b].x
      const ey = pos[a].y - pos[b].y
      const d = Math.sqrt(ex * ex + ey * ey) || 0.01
      const force = d / k / Math.sqrt(Math.max(degree[a], degree[b]))
      dx[a] -= ex * force
      dy[a] -= ey * force
      dx[b] += ex * force
      dy[b] += ey * force
    }
    for (let i = 0; i < count; i++) {
      if (i === focus) continue
      // Гравитация к центру: одиночные кусочки графа не улетают к краям.
      dx[i] += (cx - pos[i].x) * 0.05 * (k / spread) * count
      dy[i] += (cy - pos[i].y) * 0.05 * (k / spread) * count
      const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i])
      if (len > 0) {
        const move = Math.min(len, temperature)
        pos[i].x = clamp(pos[i].x + (dx[i] / len) * move, margin, width - margin)
        pos[i].y = clamp(pos[i].y + (dy[i] / len) * move, margin, height - margin)
      }
    }
    temperature -= cooling
  }
  return pos
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}
