export type Point = [number, number]
export type DrawingElement = {
  id: string; type: string; x: number; y: number; width: number; height: number
  isDeleted?: boolean; angle?: number; opacity?: number; seed?: number
  roughness?: number; strokeWidth?: number; strokeColor?: string; backgroundColor?: string
  fillStyle?: string; strokeStyle?: string; roundness?: { type: number; value?: number } | null
  points?: Point[]; startArrowhead?: string | null; endArrowhead?: string | null
  text?: string; fontFamily?: number; fontSize?: number; lineHeight?: number
  textAlign?: string; verticalAlign?: string; containerId?: string | null
  fileId?: string | null; scale?: Point
}
export type DrawingScene = {
  elements: DrawingElement[]
  appState: { viewBackgroundColor?: string }
  files: Record<string, { dataURL?: string }>
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const MAX_OUTPUT = 32 * 1024 * 1024
export const DRAWING_PATH = /\.excalidraw(?:\.md)?$/i

// LZ-String: коды читаются младшим битом вперёд из шестибитных символов Base64.
export function decompressFromBase64(source: string): string | null {
  const base64 = source.replace(/\s+/g, '').replace(/=+$/, '')
  if (!base64 || /[^A-Za-z0-9+/]/.test(base64)) return null
  let cursor = 0
  let mask = 32
  let value = ALPHABET.indexOf(base64[0])
  function bits(count: number): number {
    let result = 0
    for (let i = 0; i < count; i++) {
      if (cursor >= base64.length) throw new Error('Truncated LZ-String')
      if (value & mask) result |= 1 << i
      mask >>= 1
      if (!mask) {
        mask = 32
        value = ALPHABET.indexOf(base64[++cursor])
      }
    }
    return result
  }
  try {
    const initial = bits(2)
    if (initial === 2) return ''
    if (initial > 1) return null
    let previous = String.fromCharCode(bits(initial ? 16 : 8))
    const words = ['', '', '', previous]
    const chunks = [previous]
    let size = 1
    let width = 3
    let remaining = 4
    function grow(): void {
      if (--remaining === 0) remaining = 2 ** width++
    }
    while (true) {
      let code = bits(width)
      if (code === 2) return chunks.join('')
      if (code < 2) {
        code = words.push(String.fromCharCode(bits(code ? 16 : 8))) - 1
        grow()
      }
      const word = code === words.length ? previous + previous[0] : words[code]
      if (!word || (size += word.length) > MAX_OUTPUT) return null
      chunks.push(word)
      words.push(previous + word[0])
      grow()
      previous = word
    }
  } catch {
    return null
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseElement(value: unknown): value is DrawingElement {
  return record(value) && typeof value.id === 'string' && typeof value.type === 'string'
    && ['x', 'y', 'width', 'height'].every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))
}

export function parseExcalidraw(source: string): DrawingScene | null {
  let json: string | null = source.trimStart()
  if (!json.startsWith('{')) {
    const block = /^ {0,3}#{1,6}[ \t]+Drawing[ \t]*\r?\n(?:[ \t]*\r?\n)* {0,3}`{3,}(compressed-json|json)[ \t]*\r?\n([\s\S]*?)^ {0,3}`{3,}[ \t]*(?:\r?$)/m.exec(json)
    if (!block) return null
    json = block[1] === 'compressed-json' ? decompressFromBase64(block[2]) : block[2]
  }
  if (!json) return null
  try {
    const scene: unknown = JSON.parse(json)
    if (!record(scene) || !Array.isArray(scene.elements)) return null
    const appState = record(scene.appState) ? scene.appState : {}
    return {
      elements: scene.elements.filter(parseElement),
      appState: { viewBackgroundColor: typeof appState.viewBackgroundColor === 'string' ? appState.viewBackgroundColor : undefined },
      files: record(scene.files) ? scene.files as DrawingScene['files'] : {},
    }
  } catch {
    return null
  }
}
