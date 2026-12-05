import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { Window } from 'happy-dom'
import { renderExcalidraw } from '../src/excalidraw-render.ts'
import { parseExcalidraw } from '../src/excalidraw.ts'
import type { DrawingElement } from '../src/excalidraw.ts'

const style = readFileSync(new URL('../panel/style.css', import.meta.url), 'utf8')
const dataURL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII='
const elements: DrawingElement[] = [
  { id: 'box', type: 'rectangle', x: 10, y: 20, width: 100, height: 60, roundness: { type: 3 }, backgroundColor: '#dedede', fillStyle: 'hachure' },
  { id: 'text', type: 'text', x: 0, y: 0, width: 40, height: 30, containerId: 'box', textAlign: 'center', verticalAlign: 'middle', text: 'Раз\nДва', fontSize: 12, fontFamily: 1, lineHeight: 1.4 },
  { id: 'arrow', type: 'arrow', x: 5, y: 120, width: 40, height: 10, points: [[0, 0], [40, 10]], strokeStyle: 'dashed', endArrowhead: 'triangle' },
  { id: 'image', type: 'image', x: -60, y: -20, width: 40, height: 20, fileId: 'pixels', angle: Math.PI / 2, opacity: 50 },
  { id: 'drawn', type: 'freedraw', x: 5, y: 1, width: 10, height: 5, points: [[0, 0], [4, 5], [10, 0]] },
  { id: 'deleted', type: 'ellipse', x: 1000, y: 5, width: 20, height: 20, isDeleted: true },
  { id: 'remote', type: 'image', x: 0, y: 0, width: 20, height: 20, fileId: 'remote' },
]
const source = JSON.stringify({ elements, files: { pixels: { dataURL }, remote: { dataURL: 'https://example.com/a.png' } }, appState: { viewBackgroundColor: '#abcdef' } })

test('SVG сохраняет геометрию, выравнивает текст и не инвертирует картинки', async () => {
  const window = new Window({ settings: { enableJavaScriptEvaluation: false } })
  const { document } = window
  try {
    const css = document.createElement('style')
    css.textContent = style
    document.head.append(css)
    const rendered = renderExcalidraw(parseExcalidraw(source)!, document as unknown as Document)!
    const { svg, bounds } = rendered
    document.body.append(svg as unknown as InstanceType<typeof window.SVGElement>)
    assert.equal(svg.querySelectorAll('[data-element]').length, 5)
    assert.equal(svg.querySelector('.excalidraw-surface')?.getAttribute('fill'), '#abcdef')
    const lines = svg.querySelectorAll('text tspan')
    assert.deepEqual(Array.from(lines, (line) => line.textContent), ['Раз', 'Два'])
    assert.deepEqual(Array.from(lines, (line) => Number(line.getAttribute('x'))), [60, 60])
    assert.equal(lines[0].parentElement?.getAttribute('text-anchor'), 'middle')
    assert.match(lines[0].parentElement?.getAttribute('font-family') ?? '', /^Virgil/)
    const first = Number(lines[0].getAttribute('y'))
    const second = Number(lines[1].getAttribute('y'))
    assert.ok(first < 50 && second > 50 && Math.abs(second - first - 16.8) < 0.01)
    const head = svg.querySelector('[data-arrowhead="triangle"]')!
    assert.match(head.getAttribute('d')!, /L45,130L.*Z$/, 'наконечник касается последней точки')
    assert.ok(svg.querySelector('[data-element="arrow"] [stroke-dasharray]'))
    const image = svg.querySelector('image')!
    assert.equal(image.getAttribute('href'), dataURL)
    assert.equal(image.parentElement?.getAttribute('transform'), 'rotate(90 -40 -10)')
    assert.equal(image.parentElement?.getAttribute('opacity'), '0.5')
    assert.ok(bounds[1] < -40 && bounds[2] < 250, 'границы учитывают поворот, но не удалённые элементы')
    const light = svg.cloneNode(true) as SVGSVGElement
    light.setAttribute('data-theme', 'light')
    document.body.append(light as unknown as InstanceType<typeof window.SVGElement>)
    svg.setAttribute('data-theme', 'dark')
    const shapeLayer = svg.querySelector('.excalidraw-ink')!
    const computed = (el: Element) => window.getComputedStyle(el as unknown as InstanceType<typeof window.Element>).filter
    assert.equal(computed(shapeLayer), 'invert(93%) hue-rotate(180deg)')
    assert.equal(computed(image), '')
    assert.equal(image.closest('.excalidraw-ink'), null)
    assert.equal(computed(light.querySelector('.excalidraw-ink')!), '')
  } finally {
    await window.happyDOM.close()
  }
})

test('вкладка только читает документ и позволяет менять тему, масштаб и положение', async (t) => {
  const window = new Window({ settings: { enableJavaScriptEvaluation: false, disableCSSFileLoading: true } })
  const { document } = window
  const globals = Object.entries({ window, document }).map(([key, value]) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    return { key, before }
  })
  t.after(async () => {
    await window.happyDOM.close()
    for (const { key, before } of globals) {
      if (before) Object.defineProperty(globalThis, key, before)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const html = readFileSync(new URL('../panel/excalidraw.html', import.meta.url), 'utf8')
  document.body.innerHTML = /<body>([\s\S]*?)<\/body>/.exec(html)![1]
  const stage = document.getElementById('drawing-stage')!
  stage.getBoundingClientRect = () => new window.DOMRect(0, 0, 600, 400)
  let captured = 0
  Object.assign(stage, { setPointerCapture(id: number) { captured = id } })
  let reducedMotion = true
  let now = 0
  let nextFrame: FrameRequestCallback | undefined
  Object.defineProperty(window, 'performance', { value: { now: () => now } })
  Object.assign(window, {
    matchMedia: () => ({ get matches() { return reducedMotion } }),
    requestAnimationFrame(callback: FrameRequestCallback) { nextFrame = callback; return 1 },
    cancelAnimationFrame() { nextFrame = undefined },
  })
  function tick(elapsed: number): void {
    now += elapsed
    const callback = nextFrame
    nextFrame = undefined
    callback?.(now)
  }
  type State = ReturnType<typeof parseExcalidraw>
  type Text = { kind: 'text'; text: string }
  let replace: (text: string) => void
  let edits = 0
  Object.assign(window, { orca: {
    storage: { async get() { return 'en' } },
    document: {
      async session({ decode }: { decode(content: Text): State }) {
        return {
          value: decode({ kind: 'text', text: source }),
          onReplace(handler: (scene: State) => void) { replace = (text) => handler(decode({ kind: 'text', text })) },
          change() { edits++ }, flush() { edits++ },
        }
      },
      applyEdit() { edits++ },
    },
  } })
  await import('../src/excalidraw-editor.ts')
  for (let i = 0; i < 100 && !stage.querySelector('svg svg'); i++) await pause(5)
  const svg = stage.querySelector('svg')!
  const viewport = svg.querySelector('svg')!
  const box = () => viewport.getAttribute('viewBox')!.split(' ').map(Number)
  const initial = box()
  const theme = document.querySelector<InstanceType<typeof window.HTMLSelectElement>>('#drawing-theme')!
  theme.value = 'dark'
  theme.dispatchEvent(new window.Event('change'))
  assert.equal(svg.getAttribute('data-theme'), 'dark')
  const scroll = new window.WheelEvent('wheel', { deltaY: -75, cancelable: true })
  Object.assign(scroll, { clientX: 300, clientY: 200 })
  stage.dispatchEvent(scroll)
  const zoom = box()
  assert.ok(zoom[2] < initial[2])
  assert.ok(Math.abs(zoom[0] + zoom[2] / 2 - initial[0] - initial[2] / 2) < 1e-6, 'зум сохраняет точку под курсором')
  stage.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 20, clientY: 30 }))
  stage.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 2, clientX: 40, clientY: 30 }))
  stage.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 2 }))
  assert.equal(captured, 2)
  assert.ok(box()[0] < zoom[0])
  document.querySelector<InstanceType<typeof window.HTMLButtonElement>>('#drawing-fit')!.click()
  assert.deepEqual(box(), initial)
  reducedMotion = false
  stage.dispatchEvent(scroll)
  assert.deepEqual(box(), initial)
  tick(70)
  assert.ok(box()[2] < initial[2] && box()[2] > zoom[2], 'есть промежуточный масштаб')
  tick(110)
  assert.deepEqual(box(), zoom)
  replace!('{"elements":[]}')
  assert.equal(document.querySelector('#drawing-status')?.textContent, 'The drawing is empty.')
  replace!('not json')
  assert.equal(document.querySelector('#drawing-status')?.textContent, 'Cannot read the Excalidraw drawing.')
  replace!(source)
  assert.equal(stage.querySelector('svg')?.getAttribute('data-theme'), 'dark')
  assert.equal(edits, 0)
})
