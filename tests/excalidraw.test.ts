import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decompressFromBase64, parseExcalidraw } from '../src/excalidraw.ts'

const json = JSON.stringify({ elements: [{ id: 'a', type: 'text', x: 10, y: 20, width: 80, height: 22, text: 'Схема' }], appState: { viewBackgroundColor: '#abcdef' } })

test('читает JSON и блок Drawing, а не другой блок заметки', () => {
  const text = `---\nexcalidraw-plugin: parsed\n---\n\n\`\`\`json\n{}\n\`\`\`\n# Excalidraw Data\n## Drawing\n\`\`\`json\n${json}\n\`\`\``
  for (const source of [json, text, text.replaceAll('\n', '\r\n')]) {
    const scene = parseExcalidraw(source)
    assert.equal(scene?.elements[0].text, 'Схема')
    assert.equal(scene?.appState.viewBackgroundColor, '#abcdef')
  }
})

test('читает сжатую сцену с кириллицей', () => {
  // lz-string@1.5.0: compressToBase64 для синтетической JSON-сцены.
  const compressed = 'N4IgpgNmC2YHYBcDOIBcBtUBLAJmkCIANAQJ4AOY+CYAHoSbWgIwmloBMJA7rggBZoAzAAYS/MFgDm/Qqg4BWEjXr5AhCCBREECsIIB4QQAwgIAL4BdQ0A=='
  const markdown = `## Drawing\n\n\`\`\`compressed-json\n${compressed.slice(0, 60)}\n${compressed.slice(60)}\n\`\`\``
  assert.equal(parseExcalidraw(markdown)?.elements[0]?.text, 'Схема')
})

test('LZ-String читает base64 с переносами и отклоняет обрезанный или неверный поток', () => {
  // LZString.compressToBase64('Hello world!')
  const encoded = 'BIUwNmD2AEDukCcwBMCEQ==='
  assert.equal(decompressFromBase64(encoded.replace('AED', 'AE\r\nD')), 'Hello world!')
  assert.equal(decompressFromBase64(encoded.slice(0, 8)), null)
  assert.equal(decompressFromBase64('$$$'), null)
  assert.equal(parseExcalidraw('{"elements": [null, {"type":"arrow"}]}')?.elements.length, 0)
  assert.equal(parseExcalidraw('## Drawing\n```json\n{}'), null)
})

if (process.env.EXCALIDRAW_SAMPLE) {
  test('распаковывает реальный файл Obsidian Excalidraw без копирования его в проект', () => {
    const scene = parseExcalidraw(readFileSync(process.env.EXCALIDRAW_SAMPLE!, 'utf8'))
    assert.ok(scene?.elements.some((element) => element.type === 'arrow'))
    assert.ok(scene?.elements.some((element) => element.type === 'text' && element.containerId))
  })
}
