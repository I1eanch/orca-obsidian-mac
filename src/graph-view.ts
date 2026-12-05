import { layout } from './graph.ts'
import { t } from './i18n.ts'
import type { GraphData } from './links.ts'

const NS = 'http://www.w3.org/2000/svg'
// Цвета групп графа (группа — папка верхнего уровня).
const PALETTE = ['#7c5cff', '#2fb5a3', '#f0a020', '#ef6f8a', '#3b9eff', '#84cc16', '#c084fc', '#f97316', '#22d3ee', '#e879f9', '#a3a3a3', '#b45309']
const LABEL_MAX = 28

// Цвет группы — от хэша имени (стабилен между графами); занятый цвет уступает следующему свободному,
// чтобы у разных папок одного графа цвета не совпадали (пока групп не больше, чем цветов).
function groupColors(groups: Iterable<string>): Map<string, string> {
  const colors = new Map<string, string>()
  const used = new Set<number>()
  for (const group of Array.from(new Set(groups)).sort((a, b) => a.localeCompare(b))) {
    let hash = 0
    for (const ch of group) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
    let index = hash % PALETTE.length
    for (let step = 0; step < PALETTE.length && used.has(index); step++) index = (index + 1) % PALETTE.length
    used.add(index)
    colors.set(group, PALETTE[index])
  }
  return colors
}

function nameKey(value: string): string {
  return value.normalize('NFC').toLowerCase().replaceAll('ё', 'е')
}

export function createGraphView({ svg: graphSvg, legend, reset: resetButton, openNode, fullHeight = false }: {
  svg: SVGSVGElement; legend: HTMLElement; reset: HTMLButtonElement; openNode(path: string): void; fullHeight?: boolean
}) {
  let snapshot: { data: GraphData; key: string } | null = null
  let rendered: SVGGElement[] = []
  let groupFilter: string | null = null
  let paths: ReadonlySet<string> | null = null
  let query = ''

  type View = { width: number; height: number; x: number; y: number; zoom: number; key: string }
  let graphView: View | null = null
  let drag: { id: number; x: number; y: number; moved: boolean } | null = null
  let dragged = false

  function applyGraphView(view: View): void {
    graphSvg.setAttribute('viewBox', `${view.x} ${view.y} ${view.width / view.zoom} ${view.height / view.zoom}`)
  }

  function reset(): void {
    if (!graphView) return
    graphView.x = graphView.y = 0
    graphView.zoom = 1
    applyGraphView(graphView)
  }
  resetButton.addEventListener('click', reset)

  graphSvg.addEventListener('wheel', (event) => {
    const view = graphView
    if (!view || drag) return
    const rect = graphSvg.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    event.preventDefault()
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1)
    const zoom = Math.min(8, Math.max(0.5, view.zoom * Math.exp(-delta / 500)))
    const shift = 1 / view.zoom - 1 / zoom
    view.x += ((event.clientX - rect.left) / rect.width) * view.width * shift
    view.y += ((event.clientY - rect.top) / rect.height) * view.height * shift
    view.zoom = zoom
    applyGraphView(view)
  }, { passive: false })

  graphSvg.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0) return
    dragged = false
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
  })
  graphSvg.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id || !graphView) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    const rect = graphSvg.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    if (!drag.moved) {
      drag.moved = true
      graphSvg.setPointerCapture(event.pointerId)
      graphSvg.classList.add('dragging')
    }
    drag.x = event.clientX
    drag.y = event.clientY
    graphView.x -= dx * graphView.width / (rect.width * graphView.zoom)
    graphView.y -= dy * graphView.height / (rect.height * graphView.zoom)
    applyGraphView(graphView)
  })
  function stopDrag(event: PointerEvent): void {
    if (drag?.id !== event.pointerId) return
    dragged = drag.moved
    drag = null
    graphSvg.classList.remove('dragging')
  }
  window.addEventListener('pointerup', stopDrag)
  graphSvg.addEventListener('pointercancel', stopDrag)
  graphSvg.addEventListener('lostpointercapture', stopDrag)

  function drawGraph(data: GraphData, key: string): void {
    const width = Math.max(200, Math.round(graphSvg.getBoundingClientRect().width) || 300)
    const height = fullHeight ? Math.max(200, Math.round(graphSvg.getBoundingClientRect().height) || 400)
      : Math.round(Math.min(560, Math.max(260, width * 0.95)))
    if (graphView?.key !== key || graphView.width !== width || graphView.height !== height) {
      graphView = { width, height, x: 0, y: 0, zoom: 1, key }
    }
    applyGraphView(graphView)
    if (!fullHeight) graphSvg.style.height = `${height}px`
    const pos = layout(data.nodes.length, data.edges, { width, height, focus: data.focus, margin: 20 })

    const neighbors = data.nodes.map(() => new Set<number>())
    for (const [a, b] of data.edges) {
      neighbors[a].add(b)
      neighbors[b].add(a)
    }
    const radius = data.nodes.map((n, i) => (i === data.focus ? 7 : 2.5 + Math.min(3.5, Math.sqrt(n.degree) / 2)))
    const labels = data.nodes.map((n) => (n.name.length > LABEL_MAX ? `${n.name.slice(0, LABEL_MAX - 1)}…` : n.name))
    // Половина ширины подписи; центр подписи сдвигается внутрь рамки, чтобы текст не обрезался у краёв.
    const halfWidth = labels.map((text) => (text.length * 6.2) / 2 + 2)
    const labelX = pos.map((p, i) => Math.min(Math.max(p.x, halfWidth[i]), width - halfWidth[i]))
    // Постоянные подписи: текущая заметка, затем самые связанные узлы — пока подписи не налезают
    // друг на друга (кириллица ~6,2 px на символ при шрифте 10 px). Остальные — при наведении.
    const shown = new Set<number>()
    const boxes: { x1: number; y1: number; x2: number; y2: number }[] = []
    const limit = data.nodes.length <= 12 ? data.nodes.length : 8
    const order = data.nodes
      .map((_, i) => i)
      .sort((a, b) => (a === data.focus ? -1 : b === data.focus ? 1 : data.nodes[b].degree - data.nodes[a].degree))
    for (const i of order) {
      if (shown.size >= limit) break
      const y = pos[i].y - radius[i] - 4
      const box = { x1: labelX[i] - halfWidth[i], y1: y - 12, x2: labelX[i] + halfWidth[i], y2: y + 3 }
      if (boxes.some((b) => b.x1 < box.x2 && box.x1 < b.x2 && b.y1 < box.y2 && box.y1 < b.y2)) continue
      boxes.push(box)
      shown.add(i)
    }

    const edgeEls = data.edges.map(([a, b]) => {
      const line = document.createElementNS(NS, 'line')
      line.setAttribute('x1', pos[a].x.toFixed(1))
      line.setAttribute('y1', pos[a].y.toFixed(1))
      line.setAttribute('x2', pos[b].x.toFixed(1))
      line.setAttribute('y2', pos[b].y.toFixed(1))
      line.setAttribute('class', 'graph-edge')
      return line
    })
    const colors = groupColors(data.nodes.map(({ group }) => group))
    const nodeEls = data.nodes.map((node, i) => {
      const g = document.createElementNS(NS, 'g')
      const show = shown.has(i)
      g.setAttribute('class', `graph-node${i === data.focus ? ' focus' : ''}${show ? ' show' : ''}`)
      const r = radius[i]
      const dot = document.createElementNS(NS, 'circle')
      dot.setAttribute('cx', pos[i].x.toFixed(1))
      dot.setAttribute('cy', pos[i].y.toFixed(1))
      dot.setAttribute('r', r.toFixed(1))
      dot.setAttribute('fill', colors.get(node.group)!)
      const label = document.createElementNS(NS, 'text')
      label.setAttribute('x', labelX[i].toFixed(1))
      label.setAttribute('y', (pos[i].y - r - 4).toFixed(1))
      label.setAttribute('text-anchor', 'middle')
      label.textContent = labels[i]
      // Невидимая мишень: по маленькому кружку легко промахнуться.
      const hit = document.createElementNS(NS, 'circle')
      hit.setAttribute('cx', pos[i].x.toFixed(1))
      hit.setAttribute('cy', pos[i].y.toFixed(1))
      hit.setAttribute('r', Math.max(8, r + 3).toFixed(1))
      hit.setAttribute('class', 'hit')
      g.append(hit, dot, label)
      g.setAttribute('role', 'button')
      g.setAttribute('tabindex', '0')
      g.setAttribute('aria-label', node.name)
      const open = () => openNode(node.path)
      g.addEventListener('click', (event) => { if (event.detail === 0 || (!dragged && !drag?.moved)) open() })
      g.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      })
      // Наведение: узел, его соседи и их связи ярче, остальное приглушено.
      g.addEventListener('mouseenter', () => {
        graphSvg.classList.add('hovering')
        g.classList.add('hi')
        // Подписи соседей — только если их немного; у хаба они слились бы в кашу.
        const labelNeighbors = neighbors[i].size <= 15
        for (const n of neighbors[i]) nodeEls[n].classList.add('hi', ...(labelNeighbors ? ['hi-label'] : []))
        data.edges.forEach(([a, b], e) => edgeEls[e].classList.toggle('hi', a === i || b === i))
      })
      g.addEventListener('mouseleave', () => {
        graphSvg.classList.remove('hovering')
        for (const el of nodeEls) el.classList.remove('hi', 'hi-label')
      })
      return g
    })
    // Узлы с постоянными подписями — последними, чтобы их подписи были поверх других кружков.
    const layered = [...nodeEls.filter((_, i) => !shown.has(i)), ...nodeEls.filter((_, i) => shown.has(i))]
    graphSvg.classList.remove('hovering')
    graphSvg.replaceChildren(...edgeEls, ...layered)
    rendered = nodeEls
    highlight()
  }

  function highlight(): void {
    if (!snapshot) return
    const filtering = paths !== null || query !== '' || groupFilter !== null
    graphSvg.classList.toggle('filtering', filtering)
    snapshot.data.nodes.forEach((node, i) => {
      const nameOrPath = query ? nameKey(node.name).includes(query) : paths === null || paths.has(node.path)
      const matches = filtering && nameOrPath && (groupFilter === null || groupFilter === node.group)
      rendered[i].classList.toggle('matched', matches)
      rendered[i].classList.toggle('dimmed', filtering && !matches)
    })
  }

  function drawLegend(data: GraphData): void {
    const groups = Array.from(new Set(data.nodes.map(({ group }) => group))).sort((a, b) => a.localeCompare(b))
    const colors = groupColors(groups)
    if (groupFilter !== null && !groups.includes(groupFilter)) groupFilter = null
    legend.replaceChildren(...groups.map((group) => {
      const button = document.createElement('button')
      const dot = document.createElement('span')
      button.type = 'button'
      button.className = 'graph-group'
      button.setAttribute('aria-pressed', String(group === groupFilter))
      dot.style.backgroundColor = colors.get(group)!
      button.append(dot, group || t('root_folder'))
      button.addEventListener('click', () => {
        groupFilter = groupFilter === group ? null : group
        for (const child of legend.children) child.setAttribute('aria-pressed', 'false')
        button.setAttribute('aria-pressed', String(groupFilter === group))
        highlight()
      })
      return button
    }))
  }

  new ResizeObserver(() => {
    if (!snapshot || !graphView) return
    const rect = graphSvg.getBoundingClientRect()
    if (!rect.width) return
    const width = Math.max(200, Math.round(rect.width))
    const height = Math.max(200, Math.round(rect.height))
    if (width !== graphView.width || fullHeight && height !== graphView.height) drawGraph(snapshot.data, snapshot.key)
  }).observe(graphSvg)

  return {
    clear() {
      snapshot = graphView = null
      groupFilter = null
      drag = null
      dragged = false
      graphSvg.classList.remove('dragging', 'hovering', 'filtering')
      rendered = []
      graphSvg.replaceChildren()
      graphSvg.style.display = 'none'
      legend.replaceChildren()
      resetButton.disabled = true
    },
    draw(data: GraphData, key: string) {
      if (snapshot?.key !== key) groupFilter = null
      snapshot = { data, key }
      graphSvg.style.display = ''
      resetButton.disabled = false
      drawLegend(data)
      drawGraph(data, key)
    },
    highlight(nextPaths: ReadonlySet<string> | null, name = '') {
      paths = nextPaths
      query = nameKey(name.trim())
      highlight()
    },
  }
}

export function graphHint(data: GraphData): string {
  if (!data.edges.length) return t('graph_empty')
  return data.focus === null
    ? t('graph_global_hint', { shown: String(data.nodes.length), total: String(data.total) })
    : t('graph_local_hint', { shown: String(data.nodes.length - 1) })
}
