import { parseExcalidraw, type DrawingScene } from './excalidraw.ts'
import { renderExcalidraw, type DrawingBounds, type RenderedDrawing } from './excalidraw-render.ts'
import { applyLocale, setLang, t } from './i18n.ts'

type Content = { kind: 'text'; text: string }
type Snapshot = { content: Content }
type Orca = {
  locale?: string
  storage: { get(key: string): Promise<unknown> }
  document: {
    session?<T>(options: { decode(content: Content): T }): Promise<{ value: T; onReplace(handler: (value: T) => void): void }>
    get(): Promise<Snapshot>
    onDidChange(handler: (snapshot: Snapshot) => void): void
  }
}

const { orca } = window as unknown as { orca: Orca }
const stage = document.getElementById('drawing-stage')!
const status = document.getElementById('drawing-status')!
const fit = document.getElementById('drawing-fit') as HTMLButtonElement
const theme = document.getElementById('drawing-theme') as HTMLSelectElement
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
let drawing: RenderedDrawing | null = null
let camera: DrawingBounds = [0, 0, 1, 1]
let frame = 0
let targetWidth: number | null = null
let drag: { id: number; x: number; y: number; units: number } | null = null

function cancelZoom(): void {
  if (frame) window.cancelAnimationFrame(frame)
  frame = 0
  targetWidth = null
}

function setCamera(box: DrawingBounds): void {
  camera = box
  drawing?.viewport.setAttribute('viewBox', box.join(' '))
}

function updateTheme(): void {
  if (!drawing) return
  if (theme.value === 'dark' || theme.value === 'light') drawing.svg.dataset.theme = theme.value
  else drawing.svg.removeAttribute('data-theme')
}

theme.addEventListener('change', updateTheme)
fit.addEventListener('click', () => {
  cancelZoom()
  if (drawing) setCamera(drawing.bounds)
})

stage.addEventListener('wheel', (event) => {
  if (!drawing || drag) return
  const rect = stage.getBoundingClientRect()
  const scale = Math.min(rect.width / camera[2], rect.height / camera[3])
  if (!scale) return
  event.preventDefault()
  const from = camera
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1)
  const base = drawing.bounds[2]
  const width = Math.max(base / 16, Math.min(base * 4, (targetWidth ?? from[2]) * Math.exp(delta / 500)))
  const ratio = width / from[2]
  const x = from[2] / 2 + (event.clientX - rect.left - rect.width / 2) / scale
  const y = from[3] / 2 + (event.clientY - rect.top - rect.height / 2) / scale
  const next: DrawingBounds = [from[0] + x * (1 - ratio), from[1] + y * (1 - ratio), width, from[3] * ratio]
  cancelZoom()
  if (reduced.matches) {
    setCamera(next)
    return
  }
  targetWidth = width
  const start = window.performance.now()
  const step = (now: number) => {
    const elapsed = Math.max(0, now - start) / 180
    if (elapsed >= 1 || reduced.matches) {
      cancelZoom()
      setCamera(next)
    } else {
      const t = 1 - (1 - elapsed) ** 3
      setCamera([from[0] + (next[0] - from[0]) * t, from[1] + (next[1] - from[1]) * t,
        from[2] + (next[2] - from[2]) * t, from[3] + (next[3] - from[3]) * t])
      frame = window.requestAnimationFrame(step)
    }
  }
  frame = window.requestAnimationFrame(step)
}, { passive: false })

stage.addEventListener('pointerdown', (event) => {
  if (!drawing || event.button !== 0 || drag) return
  const rect = stage.getBoundingClientRect()
  const scale = Math.min(rect.width / camera[2], rect.height / camera[3])
  if (!scale) return
  cancelZoom()
  stage.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, units: 1 / scale }
  stage.classList.add('dragging')
})

stage.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId) return
  const dx = (event.clientX - drag.x) * drag.units
  const dy = (event.clientY - drag.y) * drag.units
  drag.x = event.clientX
  drag.y = event.clientY
  setCamera([camera[0] - dx, camera[1] - dy, camera[2], camera[3]])
})
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  stage.addEventListener(type, (event) => {
    if (drag?.id !== event.pointerId) return
    drag = null
    stage.classList.remove('dragging')
  })
}

function show(scene: DrawingScene | null): void {
  cancelZoom()
  drag = null
  stage.classList.remove('dragging')
  drawing = scene ? renderExcalidraw(scene, document) : null
  fit.disabled = stage.hidden = !drawing
  status.textContent = drawing ? '' : t(scene ? 'drawing_empty' : 'drawing_invalid')
  status.hidden = !!drawing
  if (!drawing) {
    stage.replaceChildren()
    return
  }
  drawing.svg.setAttribute('aria-label', t('drawing_label'))
  updateTheme()
  setCamera(drawing.bounds)
  stage.replaceChildren(drawing.svg)
}

void (async () => {
  try {
    const lang = await orca.storage.get('lang').catch(() => undefined)
    if (typeof lang === 'string') setLang(lang)
    else if (orca.locale) setLang(orca.locale.split('-')[0])
    applyLocale()
    const decode = (content: Content) => parseExcalidraw(content.text)
    if (orca.document.session) {
      const session = await orca.document.session({ decode })
      session.onReplace(show)
      show(session.value)
    } else {
      let replaced = false
      orca.document.onDidChange(({ content }) => {
        replaced = true
        show(decode(content))
      })
      const { content } = await orca.document.get()
      if (!replaced) show(decode(content))
    }
  } catch {
    show(null)
  }
})()
