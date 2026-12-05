import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { Window } from 'happy-dom'
import type { Events, GraphTabState, Input, Output } from '../src/protocol.ts'

const root = '/test-vault'
const alpha = `${root}/Проекты/Альфа.md`
const plan = `${root}/План.md`

test('редактор строит граф документа, открывает узел в Orca и не меняет документ', async (t) => {
  const window = new Window({ settings: { enableJavaScriptEvaluation: false, disableCSSFileLoading: true } })
  const { document } = window
  Object.assign(window, { matchMedia: () => ({ matches: true }) })
  const globals = Object.entries({ window, document, ResizeObserver: window.ResizeObserver }).map(([name, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    return { name, previous }
  })
  t.after(async () => {
    await window.happyDOM.close()
    for (const { name, previous } of globals) {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  const html = readFileSync(new URL('../panel/graph.html', import.meta.url), 'utf8')
  document.body.innerHTML = /<body>([\s\S]*?)<\/body>/.exec(html)![1]

  type Content = { kind: 'text'; text: string }
  type State = GraphTabState | null
  const initial: GraphTabState = { root, scope: 'local', focus: alpha, depth: 2, hideHubs: true, highlight: [plan], colorBy: 'type', arrows: true }
  const foreign: GraphTabState = { root: `${root}-backup`, scope: 'global' }
  const requestRoots: string[] = []
  const graphCalls: Input<'vault.graph'>[] = []
  const opened: Input<'vault.openInOrca'>[] = []
  let documentWrites = 0
  let changed: ((event: Events['vault.changed']) => void) | undefined
  let replace: ((content: Content) => void) | undefined
  let alphaName = 'Альфа'
  Object.assign(window, { orca: {
    storage: {
      async get(key: string) {
        if (key === 'lang') return 'en'
        assert.equal(key, 'vaultState')
        return { current: '/different-vault', vaults: [{ path: `${root}/`, name: 'Test' }, { path: '/different-vault', name: 'Other' }] }
      },
    },
    document: {
      async session({ decode }: { decode(content: Content): State }) {
        return {
          value: decode({ kind: 'text', text: JSON.stringify(foreign) }),
          onReplace(callback: (value: State) => void) { replace = (content) => callback(decode(content)) },
          change() { documentWrites++ },
          flush() { documentWrites++ },
        }
      },
      applyEdit() { documentWrites++ },
    },
    plugin: {
      on(name: string, callback: (event: Events['vault.changed']) => void) {
        if (name === 'vault.changed') changed = callback
      },
      async request(name: string, input: Input<'vault.graph'> | Input<'vault.openInOrca'>) {
        assert.deepEqual(JSON.parse(JSON.stringify(input)), input, `${name}: вход не JSON`)
        requestRoots.push(input.root)
        if (name === 'vault.facets') return { topFolders: ['Проекты'], folders: ['Проекты'], tags: [], statuses: [] }
        if (name === 'vault.openInOrca' && 'path' in input) {
          opened.push(input)
          return { ok: true }
        }
        if (name === 'vault.graph') {
          graphCalls.push(input)
          const nodes: Output<'vault.graph'>['nodes'] = [
            { path: alpha, name: alphaName, group: 'Проекты', degree: 1, type: 'Проект', status: 'В работе' },
            { path: plan, name: 'План', group: '', degree: 1, type: null, status: null },
          ]
          const edges: Output<'vault.graph'>['edges'] = [[0, 1]]
          if ('unresolved' in input && input.unresolved) {
            nodes.push({ path: '', name: 'Черновик', group: '', degree: 1, type: null, status: null, missing: true })
            edges.push([1, 2])
          }
          return {
            nodes, edges, focus: 'focus' in input && input.focus ? 0 : null, total: 2,
          }
        }
        assert.fail(`Неожиданный запрос ${name}`)
      },
    },
  } })

  const until = async (condition: () => unknown) => {
    const deadline = Date.now() + 2000
    while (!condition() && Date.now() < deadline) await pause(5)
    assert.ok(condition())
  }
  // При импорте редактор получает DOM и window.orca от хоста.
  await import('../src/graph-editor.ts')
  await until(() => document.querySelector('#graph-hint')?.textContent === 'Cannot read the graph settings.')
  assert.deepEqual(requestRoots, [], 'незарегистрированная база не должна запускать запросы')
  assert.ok(replace)
  replace({ kind: 'text', text: JSON.stringify({ ...initial, root: `${root}/` }) })
  await until(() => document.querySelector('.graph-node.matched[aria-label="План"]'))
  assert.deepEqual(graphCalls[0], { root, focus: alpha, depth: 2, folder: null, hideHubs: true, unresolved: false })
  assert.deepEqual(Array.from(document.querySelectorAll('#graph-legend button'), (button) => button.textContent), ['Проект', 'No type'])
  assert.ok(document.querySelector('.graph-edge[marker-end]'))
  assert.ok(document.querySelector('.graph-node.dimmed[aria-label="Альфа"]'))
  document.querySelector('.graph-node[aria-label="План"]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  assert.deepEqual(opened, [{ root, path: plan }])
  const color = document.querySelector<InstanceType<typeof window.HTMLSelectElement>>('#graph-color')!
  color.value = 'status'
  color.dispatchEvent(new window.Event('change'))
  assert.deepEqual(Array.from(document.querySelectorAll('#graph-legend button'), (button) => button.textContent), ['В работе', 'No status'])
  document.querySelector<InstanceType<typeof window.HTMLInputElement>>('#graph-arrows')!.click()
  assert.equal(document.querySelector('.graph-edge[marker-end]'), null)
  document.querySelector<InstanceType<typeof window.HTMLInputElement>>('#graph-unresolved')!.click()
  await until(() => document.querySelector('.graph-node.missing'))
  assert.equal(graphCalls.at(-1)?.unresolved, true)
  document.querySelector('.graph-node.missing')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  assert.deepEqual(opened, [{ root, path: plan }])

  document.querySelector<InstanceType<typeof window.HTMLButtonElement>>('[data-scope="global"]')!.click()
  assert.equal(graphCalls.at(-1)?.focus, null)
  const folder = document.querySelector<InstanceType<typeof window.HTMLInputElement>>('#graph-folder')!
  folder.value = 'ект'
  folder.dispatchEvent(new window.Event('input'))
  assert.equal(document.querySelector('#graph-folder-suggestions mark')?.textContent, 'ект')
  folder.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  assert.equal(graphCalls.at(-1)?.folder, 'Проекты')
  await until(() => !document.querySelector('.graph-node.focus'))

  const stableNode = document.querySelector('.graph-node[aria-label="Альфа"]')
  assert.ok(stableNode)
  const graphHint = document.querySelector('#graph-hint')!
  graphHint.textContent = ''
  changed!({ root, paths: [alpha] })
  await until(() => graphHint.textContent !== '')
  assert.ok(document.querySelector('.graph-node[aria-label="Альфа"]') === stableNode, 'одинаковые данные не заменяют узлы и сохраняют фокус')

  alphaName = 'Альфа новая'
  assert.ok(changed)
  changed({ root, paths: [alpha] })
  await until(() => document.querySelector('.graph-node[aria-label="Альфа новая"]'))
  const highlight = document.querySelector<InstanceType<typeof window.HTMLInputElement>>('#graph-highlight')!
  highlight.value = 'новая'
  highlight.dispatchEvent(new window.Event('input'))
  assert.ok(document.querySelector('.graph-node.matched[aria-label="Альфа новая"]'))
  assert.ok(document.querySelector('.graph-node.dimmed[aria-label="План"]'))

  assert.ok(replace)
  replace({ kind: 'text', text: JSON.stringify({ ...initial, hideHubs: false }) })
  await until(() => graphCalls.at(-1)?.hideHubs === false)
  assert.equal(graphCalls.at(-1)?.focus, alpha)
  const requestsBefore = requestRoots.length
  replace({ kind: 'text', text: JSON.stringify(foreign) })
  await until(() => document.querySelector('#graph-hint')?.textContent === 'Cannot read the graph settings.')
  assert.equal(document.querySelectorAll('.graph-node').length, 0)
  assert.equal(requestRoots.length, requestsBefore, 'замена документа также проверяет базу')
  assert.equal(documentWrites, 0)
})
