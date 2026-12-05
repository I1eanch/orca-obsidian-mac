import { layout } from './graph.ts'
import type { Point } from './graph.ts'
import { t } from './i18n.ts'
import type { GraphData } from './links.ts'
import type { GraphColorBy } from './protocol.ts'

const NS = 'http://www.w3.org/2000/svg'
// Цвета групп графа.
const PALETTE = ['#7c5cff', '#2fb5a3', '#f0a020', '#ef6f8a', '#3b9eff', '#84cc16', '#c084fc', '#f97316', '#22d3ee', '#e879f9', '#a3a3a3', '#b45309']
const LABEL_MAX = 28
const MISSING = Symbol('missing')
const MUTED = 'var(--muted)'
const MOTION_TIME = 200
const FOCUS_TIME = 250
type Camera = { x: number; y: number; scale: number }
const HOME: Camera = { x: 0, y: 0, scale: 1 }
const BEND = 0.24
const TANGENT = Math.hypot(0.5, BEND)
type Group = string | null | typeof MISSING

// Цвет группы — от хэша имени (стабилен между графами); занятый цвет уступает следующему свободному,
// чтобы у разных групп одного графа цвета не совпадали (пока групп не больше, чем цветов).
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

export function graphColor(value: unknown): GraphColorBy {
  return value === 'type' || value === 'status' ? value : 'folder'
}

function radialPaint(id: string, color: string, halo: boolean): SVGRadialGradientElement {
  const gradient = document.createElementNS(NS, 'radialGradient')
  gradient.id = id
  if (!halo) {
    gradient.setAttribute('cx', '40%')
    gradient.setAttribute('cy', '33%')
    gradient.setAttribute('r', '67%')
  }
  for (const offset of halo ? [0, 0.45, 1] : [0, 1]) {
    const stop = document.createElementNS(NS, 'stop')
    stop.setAttribute('offset', String(offset))
    stop.setAttribute('stop-color', color)
    if (halo) stop.setAttribute('stop-opacity', offset === 1 ? '0' : offset === 0 ? '1' : '0.5')
    else if (offset === 0) {
      stop.style.setProperty('--node-ink', color)
      stop.setAttribute('class', 'graph-shine')
    }
    gradient.append(stop)
  }
  return gradient
}

function arrowDefinition(id: string, color: string): SVGMarkerElement {
  const marker = document.createElementNS(NS, 'marker')
  marker.id = id
  marker.setAttribute('markerUnits', 'userSpaceOnUse')
  marker.setAttribute('viewBox', '0 0 6 6')
  marker.setAttribute('markerWidth', '6')
  marker.setAttribute('markerHeight', '6')
  marker.setAttribute('refX', '6')
  marker.setAttribute('refY', '3')
  marker.setAttribute('orient', 'auto')
  const arrow = document.createElementNS(NS, 'path')
  arrow.setAttribute('d', 'M0 0 6 3 0 6Z')
  arrow.setAttribute('fill', color)
  marker.append(arrow)
  return marker
}

function sameGraph(a: GraphData, b: GraphData): boolean {
  if (a === b) return true
  return a.focus === b.focus && a.nodes.length === b.nodes.length && a.edges.length === b.edges.length
    && a.nodes.every(({ path, name, group, degree, missing, type, status }, i) => {
      const node = b.nodes[i]
      return node.path === path && node.name === name && node.group === group && node.degree === degree
        && node.missing === missing && node.type === type && node.status === status
    })
    && a.edges.every(([from, to], i) => b.edges[i][0] === from && b.edges[i][1] === to)
}

function edgePath(from: Point, to: Point, start: number, end: number): string {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  if (distance <= Math.max(1, Math.abs(start - end))) return ''
  // Нормаль меняет знак у обратного ребра; наконечник лежит на касательной к кривой.
  // Для близких кругов контрольная точка должна остаться за пределами обоих.
  const gap = Math.max(start, end) + 1
  const base = distance * TANGENT
  const bend = gap > base ? Math.sqrt((gap / distance) ** 2 - 0.25) : BEND
  const vX = dx / 2 - dy * bend
  const vY = dy / 2 + dx * bend
  const uX = dx - vX
  const uY = dy - vY
  const tangent = Math.max(base, gap)
  const s = start / tangent
  const e = end / tangent
  return `M${(from.x + s * vX).toFixed(2)} ${(from.y + s * vY).toFixed(2)}Q${(from.x + vX).toFixed(2)} ${(from.y + vY).toFixed(2)} ${(to.x - e * uX).toFixed(2)} ${(to.y - e * uY).toFixed(2)}`
}

function entranceDelay(degree: number): number {
  return Math.max(0, 56 - Math.sqrt(degree) * 7)
}

function enter(element: SVGElement, delay: number): void {
  element.classList.add('enter')
  element.style.animationDelay = `${delay}ms`
}

export function createGraphView({ svg: graphSvg, legend, reset: resetButton, openNode, fullHeight = false }: {
  svg: SVGSVGElement; legend: HTMLElement; reset: HTMLButtonElement; openNode(path: string): void; fullHeight?: boolean
}) {
  let snapshot: { data: GraphData; key: string; localRoot: string | undefined } | null = null
  let rendered: SVGGElement[] = []
  let edges: (SVGPathElement | null)[] = []
  let groups: Group[] = []
  let colors = new Map<Group, string>()
  let groupFilter: Group | undefined
  let colorBy: GraphColorBy = 'folder'
  let arrows = false
  let paths: ReadonlySet<string> | null = null
  let query = ''
  const defs = document.createElementNS(NS, 'defs')
  const paints = new Map<string, { dot: string; halo: string; arrow: string }>()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  function paint(color: string) {
    let result = paints.get(color)
    if (!result) {
      const id = `${graphSvg.id}-paint-${paints.size}`
      defs.append(radialPaint(id, color, false), radialPaint(`${id}-halo`, color, true), arrowDefinition(`${id}-arrow`, color))
      result = { dot: `url(#${id})`, halo: `url(#${id}-halo)`, arrow: `url(#${id}-arrow)` }
      paints.set(color, result)
    }
    return result
  }

  let size: { width: number; height: number } | null = null
  let positions: Point[] = []
  const camera = { ...HOME }
  type Flight = { path?: string; zoom?: number }
  let motion: (Flight & { frame: number; until: number }) | null = null
  let clearHover = () => {}
  let drag: { id: number; x: number; y: number; units: number } | null = null
  let dragged = false

  function applyCamera(x: number, y: number, scale: number): void {
    if (!size) return
    camera.x = x
    camera.y = y
    camera.scale = scale
    graphSvg.setAttribute('viewBox', `${x} ${y} ${size.width * scale} ${size.height * scale}`)
  }

  function cancelMotion(openPending = false): void {
    if (!motion) return
    const { frame, path } = motion
    motion = null
    window.cancelAnimationFrame(frame)
    if (openPending && path) openNode(path)
  }

  function fly(target: Camera, duration: number, { path, zoom }: Flight = {}): void {
    cancelMotion()
    const { x, y, scale } = camera
    if (!duration || reduced.matches || (x === target.x && y === target.y && scale === target.scale)) {
      if (x !== target.x || y !== target.y || scale !== target.scale) applyCamera(target.x, target.y, target.scale)
      if (path) openNode(path)
      return
    }
    const start = window.performance.now()
    const step = (now: number) => {
      const progress = Math.max(0, (now - start) / duration)
      if (progress >= 1 || reduced.matches) {
        motion = null
        applyCamera(target.x, target.y, target.scale)
        if (path) openNode(path)
      } else {
        const t = 1 - (1 - progress) ** 3
        applyCamera(x + (target.x - x) * t, y + (target.y - y) * t, scale + (target.scale - scale) * t)
        motion!.frame = window.requestAnimationFrame(step)
      }
    }
    motion = { frame: window.requestAnimationFrame(step), until: start + duration, path, zoom }
  }

  function center(point: Point): Camera {
    return { x: point.x - size!.width * camera.scale / 2, y: point.y - size!.height * camera.scale / 2, scale: camera.scale }
  }

  resetButton.addEventListener('click', () => {
    if (!size) return
    cancelMotion(true)
    fly(HOME, MOTION_TIME)
  })

  graphSvg.addEventListener('wheel', (event) => {
    if (!size || drag) return
    const rect = graphSvg.getBoundingClientRect()
    const pixels = Math.min(rect.width / size.width, rect.height / size.height)
    if (!pixels) return
    event.preventDefault()
    // Ручной зум прерывает перелёт, но не отменяет выбор заметки.
    if (motion?.path) cancelMotion(true)
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1)
    const scale = Math.min(2, Math.max(0.125, (motion?.zoom ?? camera.scale) * Math.exp(delta / 500)))
    const shift = camera.scale - scale
    const x = (event.clientX - rect.left - rect.width / 2) / pixels + size.width / 2
    const y = (event.clientY - rect.top - rect.height / 2) / pixels + size.height / 2
    fly({ x: camera.x + x * shift, y: camera.y + y * shift, scale }, MOTION_TIME, { zoom: scale })
  }, { passive: false })

  graphSvg.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0) return
    if (!motion?.path) cancelMotion()
    dragged = false
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, units: 0 }
  })
  graphSvg.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id || !size) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.units) {
      if (Math.hypot(dx, dy) < 4) return
      const rect = graphSvg.getBoundingClientRect()
      const pixels = Math.min(rect.width / size.width, rect.height / size.height)
      if (!pixels) return
      cancelMotion(true)
      drag.units = camera.scale / pixels
      graphSvg.setPointerCapture(event.pointerId)
      graphSvg.classList.add('dragging')
      clearHover()
    }
    drag.x = event.clientX
    drag.y = event.clientY
    applyCamera(camera.x - dx * drag.units, camera.y - dy * drag.units, camera.scale)
  })
  function stopDrag(event: PointerEvent): void {
    if (drag?.id !== event.pointerId) return
    dragged = drag.units !== 0
    drag = null
    graphSvg.classList.remove('dragging')
  }
  window.addEventListener('pointerup', stopDrag)
  graphSvg.addEventListener('pointercancel', stopDrag)
  graphSvg.addEventListener('lostpointercapture', stopDrag)

  function drawGraph(data: GraphData, key: string, localRoot?: string, rect = graphSvg.getBoundingClientRect()): void {
    const width = Math.max(200, Math.round(rect.width) || 300)
    const height = fullHeight ? Math.max(200, Math.round(rect.height) || 400)
      : Math.round(Math.min(560, Math.max(260, width * 0.95)))
    const sameKey = snapshot?.key === key
    const sameSize = size?.width === width && size.height === height
    if (sameKey && sameSize && sameGraph(snapshot!.data, data)) return
    const pending = sameKey ? motion : null
    const animate = !sameKey && !reduced.matches
    const old = snapshot?.data
    const oldFocus = old?.focus == null ? null : old.nodes[old.focus].path
    const newFocus = data.focus === null ? null : data.nodes[data.focus].path
    const refocus = oldFocus && newFocus && oldFocus !== newFocus && localRoot !== undefined && snapshot?.localRoot === localRoot
    if (!sameKey && !refocus) groupFilter = undefined
    const pos = layout(data.nodes.length, data.edges, { width, height, focus: data.focus, margin: 24 })
    let start = HOME
    if (refocus) {
      // Переносим камеру между раскладками, сохраняя на экране общий узел.
      const previousTarget = old!.nodes.findIndex((node) => node.path === newFocus)
      const nextSource = data.nodes.findIndex((node) => node.path === oldFocus)
      const before = positions[previousTarget >= 0 ? previousTarget : old!.focus!]
      const after = pos[previousTarget >= 0 ? data.focus! : nextSource >= 0 ? nextSource : data.focus!]
      start = { x: camera.x + after.x - before.x, y: camera.y + after.y - before.y, scale: camera.scale }
    } else if (sameKey && size) {
      start = sameSize ? camera : { x: camera.x * width / size.width, y: camera.y * height / size.height, scale: camera.scale }
    }
    cancelMotion()
    size = { width, height }
    snapshot = { data, key, localRoot }
    positions = pos
    applyCamera(start.x, start.y, start.scale)
    if (!fullHeight && !sameSize) graphSvg.style.height = `${height}px`
    groups = collectGroups(data)
    drawLegend()

    const neighbors = data.nodes.map(() => new Set<number>())
    const incident = data.nodes.map(() => [] as SVGPathElement[])
    const radius = data.nodes.map((n, i) => Math.min(14, Math.max(i === data.focus ? 7 : 3.4,
      3 + 1.3 * Math.sqrt(Math.max(0, n.degree - 1)))))
    const hubs = radius.map((r) => r >= 8.5)
    const labels = data.nodes.map((node, i) => {
      const max = Math.min(LABEL_MAX, Math.floor((width - 6) / (hubs[i] ? 7.4 : 6.2)))
      return node.name.length > max ? `${node.name.slice(0, max - 1)}…` : node.name
    })
    // Половина ширины подписи; центр подписи сдвигается внутрь рамки, чтобы текст не обрезался у краёв.
    const halfWidth = labels.map((text, i) => (text.length * (hubs[i] ? 7.4 : 6.2)) / 2 + 2)
    const labelX = pos.map((p, i) => Math.min(Math.max(p.x, halfWidth[i]), width - halfWidth[i]))
    const labelY = pos.map((p, i) => Math.max(hubs[i] ? 13 : 11, p.y - radius[i] - 4))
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
      const y = labelY[i]
      const box = { x1: labelX[i] - halfWidth[i], y1: y - (hubs[i] ? 14 : 12), x2: labelX[i] + halfWidth[i], y2: y + 3 }
      if (boxes.some((b) => b.x1 < box.x2 && box.x1 < b.x2 && b.y1 < box.y2 && box.y1 < b.y2)) continue
      boxes.push(box)
      shown.add(i)
    }

    const scene = document.createDocumentFragment()
    // Анимируем до пяти слоёв рёбер, а не сотни отдельных путей.
    const edgeLayers: SVGGElement[] = []
    edges = data.edges.map(([a, b]) => {
      const d = edgePath(pos[a], pos[b], radius[a] + 1, radius[b] + 1)
      if (!d) return null
      const edge = document.createElementNS(NS, 'path')
      const missing = data.nodes[a].missing || data.nodes[b].missing
      edge.setAttribute('class', missing ? 'graph-edge missing' : 'graph-edge')
      edge.setAttribute('d', d)
      let layer: DocumentFragment | SVGGElement = scene
      if (animate) {
        const band = Math.round(entranceDelay(Math.max(data.nodes[a].degree, data.nodes[b].degree)) / 14)
        let group = edgeLayers[band]
        if (!group) {
          group = document.createElementNS(NS, 'g')
          group.setAttribute('class', 'graph-edge-layer')
          enter(group, band * 14)
          edgeLayers[band] = group
          scene.append(group)
        }
        layer = group
      }
      neighbors[a].add(b)
      neighbors[b].add(a)
      incident[a].push(edge)
      incident[b].push(edge)
      layer.append(edge)
      return edge
    })
    let active: number | null = null
    function hover(i: number | null): void {
      if (i === active) return
      if (active !== null) {
        nodeEls[active].classList.remove('hi', 'active')
        for (const n of neighbors[active]) nodeEls[n].classList.remove('hi', 'hi-label')
        for (const edge of incident[active]) edge.classList.remove('hi')
      }
      active = i
      graphSvg.classList.toggle('hovering', i !== null)
      if (i === null) return
      nodeEls[i].classList.add('hi', 'active')
      const showLabels = neighbors[i].size <= 15
      for (const n of neighbors[i]) {
        nodeEls[n].classList.add('hi')
        if (showLabels) nodeEls[n].classList.add('hi-label')
      }
      for (const edge of incident[i]) edge.classList.add('hi')
    }
    clearHover = () => hover(null)
    const nodeEls = data.nodes.map((node, i) => {
      const g = document.createElementNS(NS, 'g')
      const show = shown.has(i)
      g.setAttribute('class', `graph-node${i === data.focus ? ' focus' : ''}${show ? ' show' : ''}${hubs[i] ? ' hub' : ''}${node.missing ? ' missing' : ''}`)
      if (animate) {
        g.style.transformOrigin = `${pos[i].x}px ${pos[i].y}px`
        enter(g, entranceDelay(node.degree))
      }
      const r = radius[i]
      const dot = document.createElementNS(NS, 'circle')
      dot.setAttribute('cx', pos[i].x.toFixed(1))
      dot.setAttribute('cy', pos[i].y.toFixed(1))
      dot.setAttribute('r', r.toFixed(1))
      const label = document.createElementNS(NS, 'text')
      label.setAttribute('x', labelX[i].toFixed(1))
      label.setAttribute('y', labelY[i].toFixed(1))
      label.setAttribute('text-anchor', 'middle')
      label.textContent = labels[i]
      // Невидимая мишень: по маленькому кружку легко промахнуться.
      const hit = document.createElementNS(NS, 'circle')
      hit.setAttribute('cx', pos[i].x.toFixed(1))
      hit.setAttribute('cy', pos[i].y.toFixed(1))
      hit.setAttribute('r', Math.max(8, r + 3).toFixed(1))
      hit.setAttribute('class', 'hit')
      if (node.missing) {
        hit.setAttribute('fill', 'transparent')
        dot.setAttribute('fill', 'none')
      }
      g.append(hit, dot, label)
      if (node.missing) {
        g.setAttribute('aria-label', node.name)
        const tooltip = document.createElementNS(NS, 'title')
        tooltip.textContent = `${node.name} — ${t('link_missing')}`
        g.append(tooltip)
      } else {
        g.setAttribute('role', 'button')
        g.setAttribute('tabindex', '0')
        g.setAttribute('aria-label', node.name)
        g.addEventListener('click', (event) => {
          if (event.detail > 0 && (dragged || drag?.units)) return
          fly(center(pos[i]), event.detail > 0 ? FOCUS_TIME : 0, { path: node.path })
        })
        g.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            fly(center(pos[i]), 0, { path: node.path })
          }
        })
      }
      g.addEventListener('pointerenter', (event) => {
        if (event.pointerType !== 'touch' && !drag?.units) hover(i)
      })
      g.addEventListener('pointerleave', () => { if (active === i) hover(null) })
      return g
    })
    // Узлы с постоянными подписями — последними, чтобы их подписи были поверх других кружков.
    for (let i = 0; i < nodeEls.length; i++) if (!shown.has(i)) scene.append(nodeEls[i])
    for (const i of shown) scene.append(nodeEls[i])
    graphSvg.classList.remove('hovering')
    rendered = nodeEls
    paintNodes()
    paintEdges(true)
    graphSvg.replaceChildren(defs, scene)
    highlight()
    if (pending?.path) {
      const { path, until } = pending
      const next = data.nodes.findIndex((node) => node.path === path)
      if (next >= 0) fly(center(pos[next]), Math.max(0, until - window.performance.now()), { path })
    } else if (refocus && !drag?.units) fly(center(pos[data.focus!]), FOCUS_TIME)
  }

  function finishEntrance(event: AnimationEvent): void {
    if (event.animationName === 'graph-node-in' || event.animationName === 'graph-edge-in') {
      (event.target as SVGElement).classList.remove('enter')
    }
  }
  graphSvg.addEventListener('animationend', finishEntrance)
  graphSvg.addEventListener('animationcancel', finishEntrance)

  function highlight(): void {
    if (!snapshot) return
    const filtering = paths !== null || query !== '' || groupFilter !== undefined
    graphSvg.classList.toggle('filtering', filtering)
    snapshot.data.nodes.forEach((node, i) => {
      const nameOrPath = query ? nameKey(node.name).includes(query) : paths === null || paths.has(node.path)
      const matches = filtering && nameOrPath && (groupFilter === undefined || groupFilter === groups[i])
      rendered[i].classList.toggle('matched', matches)
      rendered[i].classList.toggle('dimmed', filtering && !matches)
    })
  }

  function collectGroups(data: GraphData): Group[] {
    return data.nodes.map((node) => node.missing ? MISSING : colorBy === 'folder' ? node.group : node[colorBy] ?? null)
  }

  function colorsForGroups(): Map<Group, string> {
    const colors: Map<Group, string> = groupColors(groups.filter((group): group is string => typeof group === 'string'))
    colors.set(null, MUTED)
    colors.set(MISSING, 'none')
    return colors
  }

  function drawLegend(): void {
    colors = colorsForGroups()
    const names = [...new Set(groups)].sort((a, b) =>
      typeof a === 'string' ? (typeof b === 'string' ? a.localeCompare(b) : -1) : typeof b === 'string' ? 1 : 0)
    if (groupFilter !== undefined && !names.includes(groupFilter)) groupFilter = undefined
    legend.replaceChildren(...names.map((group) => {
      const button = document.createElement('button')
      const dot = document.createElement('span')
      button.type = 'button'
      button.className = group === MISSING ? 'graph-group missing' : 'graph-group'
      button.setAttribute('aria-pressed', String(group === groupFilter))
      dot.style.setProperty('--group-color', colors.get(group)!)
      button.append(dot, group === MISSING ? t('graph_unresolved') : group === null
        ? t(colorBy === 'type' ? 'graph_no_type' : 'graph_no_status') : group || t('root_folder'))
      button.addEventListener('click', () => {
        groupFilter = groupFilter === group ? undefined : group
        for (const child of legend.children) child.setAttribute('aria-pressed', 'false')
        button.setAttribute('aria-pressed', String(groupFilter === group))
        highlight()
      })
      return button
    }))
  }

  function paintNodes(): void {
    rendered.forEach((node, i) => {
      if (groups[i] === MISSING) return
      const { dot, halo } = paint(colors.get(groups[i])!)
      node.children[0].setAttribute('fill', halo)
      node.children[1].setAttribute('fill', dot)
    })
  }

  function paintEdges(recolor: boolean): void {
    if (!snapshot) return
    edges.forEach((edge, i) => {
      if (!edge) return
      const [a, b] = snapshot!.data.edges[i]
      const color = groups[a] === MISSING || groups[b] === MISSING ? MUTED : colors.get(groups[a])!
      if (recolor) edge.setAttribute('stroke', color)
      if (arrows) edge.setAttribute('marker-end', paint(color).arrow)
      else edge.removeAttribute('marker-end')
    })
  }

  new ResizeObserver(() => {
    if (!snapshot) return
    const rect = graphSvg.getBoundingClientRect()
    if (rect.width) drawGraph(snapshot.data, snapshot.key, snapshot.localRoot, rect)
  }).observe(graphSvg)

  return {
    cancelMotion,
    clear() {
      cancelMotion()
      snapshot = size = null
      positions = []
      Object.assign(camera, HOME)
      clearHover = () => {}
      groupFilter = undefined
      groups = []
      colors.clear()
      edges = []
      drag = null
      dragged = false
      graphSvg.classList.remove('dragging', 'hovering', 'filtering')
      rendered = []
      graphSvg.replaceChildren()
      graphSvg.style.display = 'none'
      legend.replaceChildren()
      resetButton.disabled = true
    },
    draw(data: GraphData, key: string, localRoot?: string) {
      graphSvg.style.display = ''
      resetButton.disabled = false
      drawGraph(data, key, localRoot)
    },
    style(nextColor: GraphColorBy, nextArrows: boolean) {
      if (colorBy !== nextColor) {
        colorBy = nextColor
        groupFilter = undefined
        if (snapshot) {
          groups = collectGroups(snapshot.data)
          drawLegend()
          paintNodes()
          paintEdges(true)
          highlight()
        }
      }
      if (arrows !== nextArrows) {
        arrows = nextArrows
        paintEdges(false)
      }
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
  const shown = data.nodes.reduce((count, node) => count + Number(!node.missing), 0)
  return data.focus === null
    ? t('graph_global_hint', { shown: String(shown), total: String(data.total) })
    : t('graph_local_hint', { shown: String(shown - 1) })
}
