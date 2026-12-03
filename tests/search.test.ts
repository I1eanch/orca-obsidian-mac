import { test } from 'node:test'
import assert from 'node:assert/strict'
import { switchNotes } from '../src/search.ts'
import { keepEntry } from '../src/tree.ts'

const note = (rel: string) => ({ path: `/v/${rel}`, rel, text: '' })

test('быстрый переход: пробелы в запросе — разделители, «мастер индекс» находит «_Мастер_индекс»', () => {
  const hits = switchNotes([note('Мастер-класс по кино.md'), note('_Мастер_индекс.md')], 'мастер индекс')
  assert.equal(hits[0]?.name, '_Мастер_индекс')
})

test('node_modules скриптов и скрытые папки не попадают в дерево', () => {
  assert.equal(keepEntry({ name: 'node_modules', isDir: true }), false)
  assert.equal(keepEntry({ name: '.obsidian', isDir: true }), false)
  assert.equal(keepEntry({ name: 'Проекты', isDir: true }), true)
})
