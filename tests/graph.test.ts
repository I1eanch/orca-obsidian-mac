import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, type Point } from '../src/graph.ts'

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

// Две «звезды» по 10 узлов без связей между собой.
const clusters = (() => {
  const edges: [number, number][] = []
  for (let i = 1; i < 10; i++) edges.push([0, i], [10, 10 + i])
  return edges
})()

test('все точки внутри рамки с отступом, без NaN, и раскладка повторяется', () => {
  const opts = { width: 300, height: 260, margin: 20 }
  const a = layout(20, clusters, opts)
  const b = layout(20, clusters, opts)
  assert.deepEqual(a, b)
  for (const p of a) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y))
    assert.ok(p.x >= 20 && p.x <= 280 && p.y >= 20 && p.y <= 240, JSON.stringify(p))
  }
})

test('связанные узлы ближе друг к другу, чем узлы разных групп', () => {
  const pos = layout(20, clusters, { width: 400, height: 400 })
  const linked = clusters.reduce((sum, [a, b]) => sum + dist(pos[a], pos[b]), 0) / clusters.length
  let across = 0
  for (let i = 0; i < 10; i++) for (let j = 10; j < 20; j++) across += dist(pos[i], pos[j])
  assert.ok(linked < (across / 100) * 0.7, `linked ${linked.toFixed(1)} vs across ${(across / 100).toFixed(1)}`)
})

test('узлы не слипаются в одну точку', () => {
  const pos = layout(40, [], { width: 300, height: 300 })
  let closest = Infinity
  for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) closest = Math.min(closest, dist(pos[i], pos[j]))
  assert.ok(closest > 8, `closest ${closest.toFixed(1)}`)
})

test('текущая заметка закреплена в центре', () => {
  const pos = layout(8, [[0, 1], [0, 2], [0, 3]], { width: 300, height: 200, focus: 0 })
  assert.deepEqual(pos[0], { x: 150, y: 100 })
})
