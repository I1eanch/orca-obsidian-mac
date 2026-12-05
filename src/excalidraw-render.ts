import rough from './vendor/rough.esm.js'
import type { Options } from './vendor/rough.esm.js'
import type { DrawingElement, DrawingScene, Point } from './excalidraw.ts'

const NS = 'http://www.w3.org/2000/svg'
const PADDING = 20
const FONTS = ['Virgil, "Comic Sans MS", system-ui, sans-serif', 'Helvetica, Arial, system-ui, sans-serif', 'ui-monospace, monospace']
const SHAPES = new Set(['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'image'])
const LIMIT = 1_000_000

function element<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, number | string>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(NS, tag)
  for (const key in attrs) node.setAttribute(key, String(attrs[key]))
  return node
}

function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback
}

function color(value: unknown, fallback: string): string {
  // Не пропускаем url(), произвольные CSS-ссылки и внешние ресурсы.
  return typeof value === 'string' && /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d.,% +/\-]+\))$/i.test(value) ? value : fallback
}

function textMetrics(item: DrawingElement): { font: number; line: number } {
  const font = bounded(item.fontSize, 20, 1, 1000)
  return { font, line: font * bounded(item.lineHeight, 1.25, 0.5, 5) }
}

function options(item: DrawingElement): Options {
  const strokeWidth = bounded(item.strokeWidth, 1, 0.25, 32)
  const fill = color(item.backgroundColor, 'transparent')
  const strokeLineDash = item.strokeStyle === 'dashed' ? [strokeWidth * 4, strokeWidth * 4]
    : item.strokeStyle === 'dotted' ? [strokeWidth, strokeWidth * 3] : undefined
  return {
    seed: bounded(item.seed, 1, 1, 2 ** 31 - 1), roughness: bounded(item.roughness, 1, 0, 4), strokeWidth,
    stroke: color(item.strokeColor, '#1e1e1e'), fill: fill === 'transparent' ? undefined : fill,
    fillStyle: item.fillStyle, fillWeight: strokeWidth / 2, strokeLineDash,
    // Ограничиваем число штрихов на аномально больших холстах.
    hachureGap: Math.max(strokeWidth * 4, Math.max(item.width, item.height) / 2048),
    preserveVertices: true, fixedDecimalPlaceDigits: 2,
  }
}

type Box = { x: number; y: number; width: number; height: number }

function polyPath(points: Point[], radius: number, closed: boolean): string {
  if (!radius || points.length < 3) return `M${points.join('L')}${closed ? 'Z' : ''}`
  const towards = (from: Point, to: Point): Point => {
    const dx = to[0] - from[0], dy = to[1] - from[1]
    const t = Math.min(0.5, radius / (Math.hypot(dx, dy) || 1))
    return [from[0] + dx * t, from[1] + dy * t]
  }
  let path = ''
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    if (!closed && (i === 0 || i === points.length - 1)) path += `${i ? 'L' : 'M'}${point}`
    else {
      const before = towards(point, points.at(i - 1)!)
      const after = towards(point, points[(i + 1) % points.length])
      path += `${i ? 'L' : 'M'}${before}Q${point} ${after}`
    }
  }
  return path + (closed ? 'Z' : '')
}

function arrowhead(doc: Document, tip: Point, previous: Point, style: string, ink: Options): SVGElement {
  const size = Math.max(8, ink.strokeWidth! * 4)
  const dx = tip[0] - previous[0], dy = tip[1] - previous[1]
  const unit = Math.hypot(dx, dy) || 1
  const back = style === 'bar' ? 0 : size * 0.85
  const x = tip[0] - dx * back / unit, y = tip[1] - dy * back / unit
  const sideX = -dy * size * 0.48 / unit, sideY = dx * size * 0.48 / unit
  const left: Point = [x + sideX, y + sideY], right: Point = [x - sideX, y - sideY]
  const stroke = ink.stroke!
  const common = { 'data-arrowhead': style, stroke, 'stroke-width': ink.strokeWidth!, 'stroke-linejoin': 'round' }
  if (style === 'dot') return element(doc, 'circle', { ...common, cx: tip[0], cy: tip[1], r: size / 3, fill: stroke })
  const path = style === 'bar' ? `M${left}L${right}` : `M${left}L${tip}L${right}${style === 'triangle' ? 'Z' : ''}`
  return element(doc, 'path', { ...common, d: path, fill: style === 'triangle' ? stroke : 'none', 'stroke-linecap': 'round' })
}

function textElement(doc: Document, item: DrawingElement, box: Box, container?: DrawingElement): SVGTextElement {
  const { font, line } = textMetrics(item)
  const lines = typeof item.text === 'string' ? item.text.split(/\r?\n/) : []
  const padding = container ? 5 : 0
  const vertical = item.verticalAlign ?? (container ? 'middle' : 'top')
  const align = item.textAlign ?? (container ? 'center' : 'left')
  const x = box.x + (align === 'center' ? box.width / 2 : align === 'right' ? box.width - padding : padding)
  const top = box.y + (vertical === 'middle' ? (box.height - line * lines.length) / 2
    : vertical === 'bottom' ? box.height - line * lines.length - padding : padding)
  const node = element(doc, 'text', {
    fill: color(item.strokeColor, '#1e1e1e'), stroke: 'none', 'font-size': font,
    'font-family': FONTS[(item.fontFamily ?? 1) - 1] ?? FONTS[1],
    'text-anchor': align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start',
    'xml:space': 'preserve',
  })
  for (let i = 0; i < lines.length; i++) {
    const span = element(doc, 'tspan', { x, y: top + i * line + (line + font * 0.65) / 2 })
    span.textContent = lines[i]
    node.append(span)
  }
  return node
}

function drawingImage(doc: Document, item: DrawingElement, files: DrawingScene['files']): SVGElement | null {
  const url = typeof item.fileId === 'string' && Object.hasOwn(files, item.fileId) ? files[item.fileId]?.dataURL : null
  if (typeof url !== 'string' || !/^data:image\/(?:png|jpe?g|webp|gif|bmp|avif|svg\+xml)[;,]/i.test(url)) return null
  const { x, y, width, height } = item
  const image = element(doc, 'image', { x, y, width, height, href: url, preserveAspectRatio: 'none' })
  const flipX = item.scale?.[0] === -1, flipY = item.scale?.[1] === -1
  if (flipX || flipY) image.setAttribute('transform', `translate(${flipX ? 2 * x + width : 0} ${flipY ? 2 * y + height : 0}) scale(${flipX ? -1 : 1} ${flipY ? -1 : 1})`)
  return image
}

export type DrawingBounds = [x: number, y: number, width: number, height: number]
export type RenderedDrawing = { svg: SVGSVGElement; viewport: SVGSVGElement; bounds: DrawingBounds }

export function renderExcalidraw(scene: DrawingScene, doc: Document): RenderedDrawing | null {
  const svg = element(doc, 'svg', { class: 'excalidraw-svg', role: 'img' })
  const viewport = element(doc, 'svg', { width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' })
  const ink = rough.svg(viewport)
  const visible = scene.elements.filter((item) => !item.isDeleted && SHAPES.has(item.type)
    && Math.max(Math.abs(item.x), Math.abs(item.y), item.width, item.height) <= LIMIT && item.width >= 0 && item.height >= 0)
  const containers = new Map(visible.filter((item) => item.type !== 'text').map((item) => [item.id, item]))
  const background = element(doc, 'rect', {
    class: 'excalidraw-surface', width: '100%', height: '100%', stroke: 'none',
    fill: color(scene.appState.viewBackgroundColor, '#fff'),
  })
  svg.append(background, viewport)
  let layer: SVGGElement | null = null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const item of visible) {
    const { type, x, y, width, height } = item
    const container = type === 'text' && typeof item.containerId === 'string' ? containers.get(item.containerId) : undefined
    let box: Box = container && container.type !== 'arrow' ? container : item
    let node: SVGElement | null = null
    const opt = options(item)
    const r = item.roundness ? bounded(item.roundness.value, item.roundness.type === 2 ? 20 : 32, 0, 128) : 0
    if (type === 'text') {
      node = textElement(doc, item, box, container)
      // Подпись на стрелке/линии: как в Excalidraw, линия под текстом скрыта подложкой цвета фона.
      if (container && (container.type === 'arrow' || container.type === 'line')) {
        const label = element(doc, 'g', {})
        label.append(element(doc, 'rect', {
          x: x - 4, y: y - 2, width: width + 8, height: height + 4, rx: 3, stroke: 'none',
          fill: color(scene.appState.viewBackgroundColor, '#fff'),
        }), node)
        node = label
      }
    }
    else if (type === 'image') node = drawingImage(doc, item, scene.files)
    else if (type === 'ellipse') node = ink.ellipse(x + width / 2, y + height / 2, width, height, opt)
    else if (type === 'diamond') {
      const points: Point[] = [[x + width / 2, y], [x + width, y + height / 2], [x + width / 2, y + height], [x, y + height / 2]]
      node = r ? ink.path(polyPath(points, Math.min(r, Math.min(width, height) / 8), true), opt) : ink.polygon(points, opt)
    } else if (type === 'rectangle') {
      const radius = Math.min(r, Math.min(width, height) / 4)
      node = radius ? ink.path(polyPath([[x, y], [x + width, y], [x + width, y + height], [x, y + height]], radius, true), opt)
        : ink.rectangle(x, y, width, height, opt)
    } else if (Array.isArray(item.points)) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
      const points: Point[] = []
      for (const p of item.points) {
        if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.max(Math.abs(p[0]), Math.abs(p[1])) > LIMIT) continue
        const px = p[0] + x, py = p[1] + y
        left = Math.min(left, px); right = Math.max(right, px)
        top = Math.min(top, py); bottom = Math.max(bottom, py)
        if (points.at(-1)?.[0] !== px || points.at(-1)?.[1] !== py) points.push([px, py])
      }
      if (points.length) box = { x: left, y: top, width: right - left, height: bottom - top }
      if (type === 'freedraw' && points.length) {
        node = points.length === 1 ? element(doc, 'circle', { cx: left, cy: top, r: opt.strokeWidth! / 2, fill: opt.stroke!, stroke: 'none' })
          : element(doc, 'path', { d: polyPath(points, 4, false), stroke: opt.stroke!, 'stroke-width': opt.strokeWidth!, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' })
      } else if (points.length >= 2) {
        if (type === 'arrow') opt.fill = undefined
        const closed = type === 'line' && points.length > 3 && points[0][0] === points.at(-1)![0] && points[0][1] === points.at(-1)![1]
        const corners = closed ? points.slice(0, -1) : points
        node = r ? ink.path(polyPath(corners, r, closed), opt) : closed ? ink.polygon(corners, opt) : ink.linearPath(points, opt)
        if (item.startArrowhead) node.append(arrowhead(doc, points[0], points[1], item.startArrowhead, opt))
        const end = item.endArrowhead === undefined && type === 'arrow' ? 'arrow' : item.endArrowhead
        if (end) node.append(arrowhead(doc, points.at(-1)!, points.at(-2)!, end, opt))
      }
    }
    if (!node) continue
    const pivot = container?.type === 'arrow' ? item : box
    const angle = bounded(container?.angle ?? item.angle, 0, -Math.PI * 2, Math.PI * 2)
    const midX = pivot.x + pivot.width / 2, midY = pivot.y + pivot.height / 2
    const group = element(doc, 'g', { 'data-element': type, opacity: bounded(item.opacity, 100, 0, 100) / 100 })
    if (angle) group.setAttribute('transform', `rotate(${angle * 180 / Math.PI} ${midX} ${midY})`)
    group.append(node)
    // Не инвертируем изображения: слои между ними сохраняют исходный порядок наложения.
    if (type === 'image') {
      viewport.append(group)
      layer = null
    } else {
      if (!layer) {
        layer = element(doc, 'g', { class: 'excalidraw-ink' })
        viewport.append(layer)
      }
      layer.append(group)
    }
    const hx = (box.x + box.width / 2) - midX, hy = (box.y + box.height / 2) - midY
    const cos = Math.cos(angle), sin = Math.sin(angle)
    const centerX = midX + hx * cos - hy * sin, centerY = midY + hx * sin + hy * cos
    const rx = (Math.abs(cos) * box.width + Math.abs(sin) * box.height) / 2
    const ry = (Math.abs(sin) * box.width + Math.abs(cos) * box.height) / 2
    const pad = opt.strokeWidth! * (item.startArrowhead || item.endArrowhead ? 4 : 1)
    minX = Math.min(minX, centerX - rx - pad); maxX = Math.max(maxX, centerX + rx + pad)
    minY = Math.min(minY, centerY - ry - pad); maxY = Math.max(maxY, centerY + ry + pad)
  }
  if (minX === Infinity) return null
  const bounds: DrawingBounds = [minX - PADDING, minY - PADDING, maxX - minX + 2 * PADDING, maxY - minY + 2 * PADDING]
  viewport.setAttribute('viewBox', bounds.join(' '))
  svg.setAttribute('width', String(bounds[2]))
  svg.setAttribute('height', String(bounds[3]))
  return { svg, viewport, bounds }
}
