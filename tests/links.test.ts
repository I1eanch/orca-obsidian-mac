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
  assert.deepEqual(graph.edges.map(([from, to]) => `${graph.nodes[from].name}→${graph.nodes[to].name}`).sort(), ['center→out', 'in→center'])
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

test('локальный граф сохраняет направления обеих ссылок и читает первый элемент свойств', () => {
  const index = buildIndex([
    note('A.md', '---\ntype: ["  проект ", другой]\nstatus:\n  - " активно "\n  - архив\n---\n[[B]]'),
    note('B.md', '---\nstatus: "   "\n---\n[[A]]'),
  ])
  const graph = localGraph(index, 0, 10)
  assert.deepEqual(graph.edges, [[0, 1], [1, 0]])
  assert.deepEqual(graph.nodes.map(({ type, status }) => [type, status]), [['проект', 'активно'], [null, null]])
})

test('несозданные узлы объединяются по цели и имеют направленные связи и отдельный лимит', () => {
  const filler = Array.from({ length: 62 }, (_, i) => `[[Недостаёт ${i}]]`).join(' ')
  const index = buildIndex([
    note('Work/A.md', `[[B]] [[Папка/Важное]] [[папка/важное.md]] ![[png.png]] [[manual.pdf]] ${filler}`),
    note('Work/B.md', '[[A]] [[Папка/Важное]] [[Другие/Важное]]'),
    note('Work/C.md', '[[Несозданная]]'),
  ])
  const graph = localGraph(index, 0, 2, { unresolved: true })
  assert.equal(graph.nodes.filter(({ missing }) => missing).length, 60)
  assert.deepEqual(graph.nodes[2], { name: 'Важное', path: '', group: '', type: null, status: null, missing: true, degree: 2 })
  assert.deepEqual(graph.edges.filter(([, to]) => to === 2), [[0, 2], [1, 2]])
  assert.ok(!graph.nodes.some(({ name }) => ['png.png', 'manual.pdf', 'Несозданная'].includes(name)))
  assert.equal(localGraph(index, 0, 2).nodes.length, 2)
  assert.ok(globalGraph(index, 10, { unresolved: true }).nodes.some(({ name }) => name === 'C'))
})
