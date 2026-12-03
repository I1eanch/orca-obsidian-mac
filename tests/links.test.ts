import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, globalGraph, linkTargets, localGraph, resolveTarget, type NoteFile } from '../src/links.ts'

const note = (rel: string, text = ''): NoteFile => ({ path: `/v/${rel}`, rel, text })

test('цели ссылок: без подписи, раздела и вложений; точки в имени заметки сохраняются', () => {
  assert.deepEqual(
    linkTargets('[[План|подпись]] [[Идея#Раздел]] ![[фото.png]] ![[Схема.excalidraw]] [[Релиз v1.2]] [[#локальный]]'),
    ['План', 'Идея', 'Схема.excalidraw', 'Релиз v1.2']
  )
})

test('разрешение как в Obsidian: путь, затем имя с самым коротким путём, регистр не важен', () => {
  const index = buildIndex([note('Archive/Deep/План.md'), note('План.md'), note('Projects/Итоги.md')])
  assert.equal(resolveTarget(index, 'план'), 1)
  assert.equal(resolveTarget(index, 'Archive/Deep/План'), 0)
  assert.equal(resolveTarget(index, 'Other/Итоги.md'), 2)
  assert.equal(resolveTarget(index, 'Нет такой'), undefined)
})

test('ссылки, обратные ссылки и пропавшие заметки; повторы и ссылка на себя не считаются', () => {
  const index = buildIndex([
    note('A.md', '[[B]] [[B|ещё раз]] [[A]] [[Нет такой]]'),
    note('B.md', '[[C]]'),
    note('C.md'),
  ])
  assert.deepEqual(index.out[0], [1])
  assert.deepEqual(index.in[1], [0])
  assert.deepEqual(index.in[2], [1])
  assert.deepEqual(index.missing[0], ['Нет такой'])
  assert.deepEqual(index.adj[1].sort(), [0, 2])
})

test('общий граф: без одиночек, самые связанные первыми, не больше лимита', () => {
  const index = buildIndex([
    note('hub.md', '[[a]] [[b]] [[c]]'),
    note('a.md', '[[b]]'),
    note('b.md'),
    note('c.md'),
    note('lonely.md'),
  ])
  const all = globalGraph(index, 10)
  assert.equal(all.total, 5)
  assert.deepEqual(all.nodes.map((n) => n.name), ['hub', 'a', 'b', 'c'])
  assert.equal(all.edges.length, 4)
  const top = globalGraph(index, 2)
  assert.deepEqual(top.nodes.map((n) => n.name), ['hub', 'a'])
  assert.deepEqual(top.edges, [[0, 1]])
})

test('локальный граф: заметка в центре, соседи в обе стороны, группа — верхняя папка', () => {
  const index = buildIndex([
    note('Work/center.md', '[[out]]'),
    note('Work/out.md'),
    note('Home/in.md', '[[center]]'),
    note('far.md', '[[out]]'),
  ])
  const graph = localGraph(index, 0, 10)
  assert.equal(graph.focus, 0)
  assert.deepEqual(graph.nodes.map((n) => n.name).sort(), ['center', 'in', 'out'])
  assert.equal(graph.nodes[0].group, 'Work')
  for (const [a, b] of graph.edges) assert.ok(a < graph.nodes.length && b < graph.nodes.length)
  assert.equal(graph.edges.length, 2)
})
