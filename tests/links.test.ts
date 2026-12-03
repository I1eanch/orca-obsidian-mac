import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, globalGraph, linkTargets, localGraph, resolveTarget, type GraphData, type NoteFile } from '../src/links.ts'

const note = (rel: string, text = ''): NoteFile => ({ path: `/v/${rel}`, rel, text })

test('цели ссылок: без подписи, раздела и вложений; точки в имени заметки сохраняются', () => {
  assert.deepEqual(
    linkTargets('[[План|подпись]] [[Идея#Раздел]] ![[фото.png]] ![[Схема.excalidraw]] [[Релиз v1.2]] [[#локальный]]'),
    ['План', 'Идея', 'Схема.excalidraw', 'Релиз v1.2']
  )
})

test('wikilinks внутри кода не создают связи', () => {
  const source = '[[A]] `[[inline]]` ``x ` [[long]]``\n```md\n[[fenced]]\n```\n[[B\\|подпись]]'
  assert.deepEqual(linkTargets(source), ['A', 'B'])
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

test('локальный граф: на глубине 2 ближние идут перед дальними, скрытые хабы не соединяют', () => {
  const index = buildIndex([
    note('_center.md', '[[near]] [[_bridge]]'),
    note('near.md', '[[far]]'),
    note('_bridge.md', '[[hidden]]'),
    note('far.md', '[[third]]'),
    note('hidden.md'),
    note('third.md'),
  ])
  const names = (graph: GraphData) => graph.nodes.map(({ name }) => name)
  assert.deepEqual(names(localGraph(index, 0, 10, { depth: 2, hideHubs: true })), ['_center', 'near', 'far'])
  assert.deepEqual(names(localGraph(index, 0, 2, { depth: 2, hideHubs: true })), ['_center', 'near'])
})

test('общий граф: папка и скрытые хабы ограничивают граф вместе с его связями', () => {
  const index = buildIndex([
    note('Work/_index.md', '[[isolated]] [[b]]'),
    note('Work/isolated.md', '[[Home/a]]'),
    note('Home/a.md'),
    note('Work/b.md', '[[Work/Sub/c]]'),
    note('Work/Sub/c.md'),
  ])
  const graph = globalGraph(index, 10, { folder: 'Work', hideHubs: true })
  assert.deepEqual(graph.nodes.map(({ name, degree }) => [name, degree]), [['b', 1], ['c', 1]])
  assert.deepEqual(graph.edges, [[0, 1]])
})
