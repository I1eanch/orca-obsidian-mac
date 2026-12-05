import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { Window } from 'happy-dom'
import type { Events, Input, NoteHit, Output, RequestName } from '../src/protocol.ts'

const ROOT = '/vault'
const OTHER_ROOT = '/other-vault'
const PROJECTS = `${ROOT}/Проекты`
const ALPHA = `${PROJECTS}/Альфа.md`
const PLAN = `${ROOT}/План.md`
const PROJECT_PLAN = `${PROJECTS}/Проектный план.md`
const INBOX = `${ROOT}/Входящие`
const INBOX_ITEM = `${INBOX}/Разобрать.md`
const TEMPLATE = `${ROOT}/Шаблоны/План проекта.md`
const DRAWING = `${ROOT}/Схема.excalidraw.md`
const DRAWING_TEXT = [
  '---', 'excalidraw-plugin: parsed', '---', '# Excalidraw Data', '## Text Elements', 'Тест схемы ^a', '## Drawing', '```json',
  JSON.stringify({ elements: [{ id: 'a', type: 'text', x: 10, y: 20, width: 100, height: 26, text: 'Тест схемы' }] }), '```',
].join('\n')
const projectText = [
  '---', 'tags: [work, planning]', 'status: active', 'date: 2026-04-01', 'owner: Maria', '---',
  '# Альфа', '  - [ ] проверить  ', '## Сроки', 'НЕТОЧНО, но ТОЧНО <img src=x> СРОКИ СВЕРЕНЫ',
  '### Последние изменения', '[[План#ВСЕ СРОКИ|Перейти к срокам]]', '![[План#Все сроки]]', '![[Альфа]]',
].join('\r\n')
const planExcerpt = '## Все сроки\nСроки уточнены.\n- [ ] подтвердить\n![[Альфа]]'

async function until(predicate: () => unknown, context: string): Promise<void> {
  const end = Date.now() + 2000
  while (!predicate() && Date.now() < end) await pause(5)
  assert.ok(predicate(), context)
}

const asHit = (path: string): NoteHit => ({ name: path.slice(path.lastIndexOf('/') + 1, -3), path, folder: path.slice(ROOT.length + 1, path.lastIndexOf('/')) })
type Handlers = { [K in RequestName]?: (input: Input<K>) => Output<K> | Promise<Output<K>> }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((complete) => { resolve = complete })
  return { promise, resolve }
}

test('панель открывает и редактирует заметки, ищет, перемещает и обновляется по событию', async (t) => {
  const window = new Window({ settings: { enableJavaScriptEvaluation: false, disableCSSFileLoading: true } })
  const { document } = window
  let reducedMotion = true
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  let frameTime = 0
  Object.defineProperty(window, 'performance', { value: { now: () => frameTime } })
  Object.assign(window, {
    matchMedia: () => ({ get matches() { return reducedMotion } }),
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++frameId, callback); return frameId },
    cancelAnimationFrame(id: number) { frames.delete(id) },
  })
  const tick = (elapsed: number) => {
    frameTime += elapsed
    const pending = [...frames.values()]
    frames.clear()
    for (const frame of pending) frame(frameTime)
  }
  const undoGlobals: Array<() => void> = []
  // happy-dom реализует элемент option, но не его глобальный конструктор.
  function Option(text: string, value: string, defaultSelected = false, selected = false) {
    const option = document.createElement('option')
    option.textContent = text
    option.value = value
    if (defaultSelected) option.setAttribute('selected', '')
    option.selected = selected
    return option
  }
  for (const [name, value] of Object.entries({ window, document, Option, ResizeObserver: window.ResizeObserver })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    undoGlobals.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  t.after(async () => {
    await window.happyDOM.close()
    for (const undo of undoGlobals) undo()
  })
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  document.body.innerHTML = /<body>([\s\S]*?)<\/body>/.exec(html)![1]

  const element = <T extends HTMLElement = HTMLElement>(selector: string) => {
    const found = document.querySelector(selector)
    assert.ok(found, selector)
    return found as unknown as T
  }
  const click = (selector: string) => element(selector).click()
  const content = (selector: string) => document.querySelector(selector)?.textContent
  const key = (target: EventTarget, value: string, metaKey = false) => {
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, metaKey, bubbles: true, cancelable: true }) as unknown as Event)
  }
  const change = (target: EventTarget) => {
    target.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
  }
  const type = (selector: string, value: string) => {
    const field = element<HTMLInputElement>(selector)
    field.value = value
    field.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
    return field
  }
  const current = (name: string) => until(() => content('#viewer-title') === name && !element('#viewer').hidden, `открыта «${name}»`)
  let scrolledTo = ''
  window.HTMLElement.prototype.scrollIntoView = function () { scrolledTo = this.id }

  const notes = new Map([[ALPHA, projectText], [PLAN, `# План\n${planExcerpt}`], [PROJECT_PLAN, '# Проектный план\nРабота.'], [INBOX_ITEM, '# Разобрать']])
  const folders = new Set([PROJECTS, INBOX])
  const taskInputs: Input<'vault.toggleTask'>[] = []
  const searchInputs: Input<'vault.search'>[] = []
  const graphInputs: Input<'vault.graph'>[] = []
  const moveInputs: Input<'vault.move'>[] = []
  const fullscreenInputs: Input<'vault.graphTab'>[] = []
  const agentInputs: Input<'vault.processInbox'>[] = []
  const mentionInputs: Input<'vault.linkMention'>[] = []
  const templateInputs: Input<'vault.createFromTemplate'>[] = []
  const dailyInputs: Input<'vault.daily'>[] = []
  const openInOrcaInputs: Input<'vault.openInOrca'>[] = []
  const syncChecks: Input<'vault.syncStatus'>[] = []
  const syncRuns: Input<'vault.syncNow'>[] = []
  const syncResolves: Input<'vault.syncResolve'>[] = []
  const syncSchedules: Input<'vault.syncSchedule'>[] = []
  const now = Date.now()
  let syncData: Output<'vault.syncStatus'> = {
    branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changed: 3, busy: false,
    lastCommit: { hash: 'abc123', subject: 'Обновил план <img src=x>', at: now - 3_600_000 },
    fetchedAt: null, automation: null,
  }
  const syncing = deferred<Output<'vault.syncNow'>>()
  const syncConflictFile = 'Проекты/<img src=x>.md'
  let scheduleCancelled = false
  let fetchFails = false
  let syncResponse: Promise<Output<'vault.syncStatus'>> | null = null
  let inboxCount = 1
  let inboxResponse: Promise<Output<'vault.inbox'>> | null = null
  let mentionResponse: Promise<Output<'vault.mentions'>> | null = null
  let mentionCalls = 0
  let mentionLinked = false
  let mentionLine = 'Альфа важна для проекта'
  let healthIssue = 'Фото.png'
  const read = (path: string) => {
    const text = notes.get(path)
    assert.notEqual(text, undefined, path)
    return text!
  }
  const handlers: Handlers = {
    'vault.list': ({ dir = ROOT }) => [...folders, ...notes.keys()].filter((path) => path.slice(0, path.lastIndexOf('/')) === dir)
      .map((path) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), dir: folders.has(path) })),
    'vault.read': ({ path }) => ({ text: read(path) }),
    'vault.openInOrca': (input) => {
      openInOrcaInputs.push(input)
      return { ok: true }
    },
    'vault.links': ({ path }) => ({
      outgoing: [],
      backlinks: path === ALPHA && mentionLinked ? [{ name: 'Проектный план.md', path: PROJECT_PLAN, dir: false }] : [],
      missing: path === PROJECT_PLAN && read(path).includes('live') ? ['New link'] : [],
    }),
    'vault.facets': () => ({
      topFolders: ['Проекты'], folders: ['Проекты'],
      tags: notes.has(`${PROJECTS}/Новая.md`) ? ['work', 'planning', 'scanning'] : ['work', 'planning'],
      statuses: ['active'],
    }),
    'vault.findNote': ({ name }) => ({ path: [...notes.keys()].find((path) => asHit(path).name === name) ?? null }),
    'vault.search': (input) => {
      searchInputs.push(input)
      const words = input.query.normalize('NFC').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? []
      return { results: [...notes].flatMap(([path, text]) => {
        const hit = asHit(path)
        if (input.folder != null && input.folder !== hit.folder || input.tag && !text.includes(input.tag) || input.status && !text.includes(input.status)) return []
        const snippet = words.length ? text.split(/\r?\n/).find((line) => {
          const lineWords = line.normalize('NFC').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? []
          return words.every((word) => lineWords.some((token) => token.startsWith(word)))
        }) : null
        return snippet != null || !words.length ? [{ ...hit, snippet: snippet ?? null }] : []
      }) }
    },
    'vault.switcher': ({ query }) => ({ results: [PLAN, PROJECT_PLAN, ALPHA].filter((path) => asHit(path).name.toLowerCase().includes(query.toLowerCase())).map(asHit) }),
    'vault.toggleTask': (input) => {
      taskInputs.push(input)
      const { path, line, expected, checked } = input
      const text = read(path)
      const lines = text.split(/\r?\n/)
      if (lines[line - 1] !== expected) throw { code: 'conflict' }
      lines[line - 1] = expected.replace(/\[[ xX]\]/, checked ? '[x]' : '[ ]')
      notes.set(path, lines.join(text.includes('\r\n') ? '\r\n' : '\n'))
      return { ok: true }
    },
    'vault.embed': ({ target }) => /^Схема\.excalidraw(?:\.md)?$/.test(target)
      ? { path: DRAWING, name: 'Схема.excalidraw', text: read(DRAWING) }
      : target === 'План#Все сроки'
      ? { path: PLAN, name: 'План', text: read(PLAN).slice('# План\n'.length) }
      : { path: ALPHA, name: 'Альфа', text: read(ALPHA) },
    'vault.health': () => ({
      issues: [
        { kind: 'not-indexed', note: ALPHA, target: 'Проекты/_Индекс.md', line: 0 },
        { kind: 'missing-property', note: ALPHA, target: 'type', line: 0 },
        { kind: 'empty-section', note: ALPHA, target: 'Последние изменения', line: 11 },
        { kind: 'orca-link', note: ALPHA, target: 'План', line: 12 },
        { kind: 'broken-image', note: ALPHA, target: healthIssue, line: 4 },
        { kind: 'broken-link', note: ALPHA, target: 'Потеряна', line: 14 },
      ],
      notes: notes.size,
    }),
    'vault.graph': (input) => {
      graphInputs.push(input)
      const nodes: Output<'vault.graph'>['nodes'] = [
        { name: 'Альфа', path: ALPHA, group: 'Проекты', degree: input.unresolved ? 10 : 9, type: 'Проект', status: 'В работе' },
        { name: 'План', path: PLAN, group: '', degree: 2, type: null, status: null },
      ]
      const edges: [number, number][] = [[0, 1], [1, 0]]
      if (input.unresolved) {
        nodes.push({ name: 'Черновик', path: '', group: '', degree: 1, type: null, status: null, missing: true })
        edges.push([0, 2])
      }
      return {
        nodes, edges, focus: input.focus === PLAN ? 1 : input.focus ? 0 : null, total: notes.size,
      }
    },
    'vault.graphTab': (input) => {
      fullscreenInputs.push(input)
      return { ok: true }
    },
    'vault.inbox': ({ root }) => {
      if (root === OTHER_ROOT) return {
        items: [{ name: 'Другая запись', path: `${OTHER_ROOT}/Входящие/Другая запись.md`, folder: 'Входящие' }],
        count: 2,
      }
      if (inboxResponse) {
        const pending = inboxResponse
        inboxResponse = null
        return pending
      }
      return { items: inboxCount ? [asHit(INBOX_ITEM)] : [], count: inboxCount }
    },
    'vault.processInbox': (input) => {
      agentInputs.push(input)
      return { terminalId: 'test-terminal' }
    },
    'vault.syncStatus': (input) => {
      syncChecks.push(input)
      if (input.root === OTHER_ROOT) throw { code: 'unavailable' }
      if (input.fetch && fetchFails) throw { code: 'unavailable' }
      if (syncResponse) {
        const pending = syncResponse
        syncResponse = null
        return pending
      }
      if (input.fetch) syncData = { ...syncData, fetchedAt: now }
      return syncData
    },
    'vault.syncNow': (input) => {
      syncRuns.push(input)
      const counts = { committed: false, pulled: 0, pushed: 0 }
      if (syncRuns.length === 1) return syncing.promise
      if (syncRuns.length === 2) return { ...counts, ok: false, busy: true, message: 'Git lock' }
      return { ...counts, ok: false, conflict: true, files: [syncConflictFile], message: 'Rebase stopped.' }
    },
    'vault.syncResolve': (input) => {
      syncResolves.push(input)
      return { terminalId: 'resolve-terminal' }
    },
    'vault.syncSchedule': (input) => {
      syncSchedules.push(input)
      if (scheduleCancelled) return { cancelled: true, automation: syncData.automation }
      const { enabled, time, days, agent } = input
      const automation = { id: 'schedule', enabled, time, days, agent, nextRunAt: now + 86_400_000, lastRunAt: now }
      syncData = { ...syncData, automation }
      return { automation }
    },
    'vault.mentions': ({ path }) => {
      mentionCalls++
      if (mentionResponse && path === PLAN) {
        const pending = mentionResponse
        mentionResponse = null
        return pending
      }
      return { mentions: path === ALPHA && !mentionLinked
        ? [{ note: PROJECT_PLAN, name: 'Проектный план', folder: 'Проекты', line: 4, expected: mentionLine, text: 'Альфа', snippet: mentionLine }]
        : [] }
    },
    'vault.linkMention': (input) => {
      mentionInputs.push(input)
      if (input.expected !== mentionLine) throw { code: 'conflict' }
      mentionLinked = true
      return { ok: true }
    },
    'vault.templates': () => ({ templates: [asHit(TEMPLATE)] }),
    'vault.createFromTemplate': (input) => {
      templateInputs.push(input)
      const path = `${ROOT}/${input.dir}/${input.name}.md`
      notes.set(path, '# Копия шаблона')
      return { path }
    },
    'vault.dailyMonth': ({ month }) => ({ days: [`${month}-03`] }),
    'vault.capture': ({ title, text }) => {
      assert.equal(title, 'Мысль')
      const path = `${INBOX}/Мысль.md`
      folders.add(INBOX)
      notes.set(path, text)
      return { path }
    },
    'vault.daily': (input) => {
      dailyInputs.push(input)
      const path = `${ROOT}/${input.date}.md`
      notes.set(path, `# ${input.date}`)
      return { path, created: !input.date.endsWith('-03') }
    },
    'vault.move': (input) => {
      moveInputs.push(input)
      const { from, name, toDir } = input
      const path = `${ROOT}/${toDir ? `${toDir}/` : ''}${name}`
      if (notes.has(path)) throw { code: 'conflict' }
      notes.set(path, read(from))
      notes.delete(from)
      return { path, rewritten: 2 }
    },
  }
  const events = new Map<keyof Events, (payload: Events[keyof Events]) => void>()
  const storage = new Map<string, unknown>([['lang', 'en'], ['graphPreferences', { colorBy: 'status', arrows: false, unresolved: false }], ['vaultState', {
    current: ROOT, vaults: [{ path: ROOT, name: 'Test vault' }, { path: OTHER_ROOT, name: 'Other vault' }],
  }]])
  Object.assign(window, { orca: {
    storage: {
      async get(name: string) { return storage.get(name) },
      async set(name: string, value: unknown) { storage.set(name, value) },
    },
    plugin: {
      async request<K extends RequestName>(name: K, input: Input<K>): Promise<Output<K>> {
        const handler = handlers[name] as ((input: Input<K>) => Output<K> | Promise<Output<K>>) | undefined
        assert.ok(handler, `unexpected request: ${name}`)
        if ('root' in input) assert.ok(input.root === ROOT || input.root === OTHER_ROOT)
        // Как z.json() в Orca: вход должен быть чистым JSON (без undefined, функций и т.п.).
        assert.deepEqual(JSON.parse(JSON.stringify(input)), input, `${name}: вход не JSON`)
        return handler(input)
      },
      on<K extends keyof Events>(name: K, callback: (payload: Events[K]) => void) {
        events.set(name, (payload) => callback(payload as Events[K]))
      },
    },
  } })

  // Панель читает DOM и window.orca при импорте; окружение уже установлено.
  await import('../src/panel.ts')
  await until(() => document.querySelector('#tree .folder'), 'дерево загрузилось')
  assert.equal(content('#tree .folder .label'), 'Проекты')
  click('#tree .folder')
  await until(() => document.querySelector(`#tree button[data-path="${ALPHA}"]`), 'папка раскрылась')
  click(`#tree button[data-path="${ALPHA}"]`)
  await current('Альфа')
  assert.equal(content('#viewer-body > h1'), 'Альфа')
  assert.match(content('#viewer-properties')!, /#work.*#planning.*Status: active.*Date: 2026-04-01/s)
  assert.equal(element<HTMLDetailsElement>('#viewer-properties details').open, false)
  assert.equal(element('#viewer-toc').hidden, false)
  assert.deepEqual(Array.from(document.querySelectorAll('#viewer-toc button'), (button) => button.textContent), ['Альфа', 'Сроки', 'Последние изменения'])
  click('#viewer-toc li:nth-child(2) button')
  assert.equal(scrolledTo, 'heading-сроки')

  click('#viewer-body > ul input')
  await until(() => read(ALPHA).includes('[x] проверить'), 'чекбокс записался')
  assert.deepEqual(taskInputs[0], { root: ROOT, path: ALPHA, line: 8, expected: '  - [ ] проверить  ', checked: true })
  notes.set(ALPHA, read(ALPHA).replace('  - [x] проверить  ', '  - [x] проверено другим редактором  '))
  click('#viewer-body > ul input')
  await until(() => content('#status')?.includes('changed on disk'), 'о конфликте сообщили')
  assert.match(content('#viewer-body > ul')!, /проверено другим редактором/)
  assert.equal(element<HTMLInputElement>('#viewer-body > ul input').checked, true)

  await until(() => content('.note-embed')?.includes('Сроки уточнены'), 'раздел встроен')
  assert.equal(document.querySelector('.note-embed .note-embed'), null)
  assert.equal(document.querySelectorAll('.note-embed').length, 1, 'самовстраивание осталось ссылкой')
  assert.equal(content('.note-embed .embed-title .wiki'), 'План#Все сроки')
  assert.equal(content('.note-embed > button.wiki'), 'Альфа')
  click('.note-embed input')
  await until(() => read(PLAN).includes('[x] подтвердить'), 'задача встроенного раздела записалась в исходную заметку')
  assert.deepEqual(taskInputs.at(-1), { root: ROOT, path: PLAN, line: 4, expected: '- [ ] подтвердить', checked: true })
  click('#viewer-body > p .wiki')
  await current('План')
  assert.equal(scrolledTo, 'heading-всесроки')
  click('#viewer-back')
  await current('Альфа')
  assert.equal(mentionCalls, 0, 'свёрнутый список не запрашивает упоминания')
  click('#mentions summary')
  await until(() => content('#mentions mark') === 'Альфа', 'упоминание подсвечено')
  assert.equal(content('#mentions .count'), '1')
  mentionLine = 'Альфа изменена на диске'
  click('#mentions .mention-link')
  await until(() => content('#mentions .result-snippet') === mentionLine, 'конфликт перечитывает упоминания')
  assert.match(content('#status')!, /The note changed/)
  click('#mentions .mention-link')
  await until(() => content('#mentions .count') === '0', 'превращённое в ссылку упоминание убрано')
  assert.deepEqual(mentionInputs.at(-1), { root: ROOT, note: PROJECT_PLAN, line: 4, expected: mentionLine, text: 'Альфа', target: ALPHA })
  await until(() => content('#links-in')?.includes('Проектный план'), 'обратные ссылки обновлены')

  assert.deepEqual(Array.from(document.querySelectorAll('.seg[data-tab]'), (tab) => tab.textContent), ['Notes', 'Graph', 'Problems'])
  click('[data-tab="graph"]')
  // Без активного поиска поля highlight нет вовсе (undefined Orca отклоняет); мок проверяет чистый JSON.
  click('#graph-full')
  await until(() => fullscreenInputs.length === 1 && !element<HTMLButtonElement>('#graph-full').disabled, 'граф во вкладке без поиска')
  assert.equal('highlight' in fullscreenInputs[0], false)
  assert.equal(fullscreenInputs[0].colorBy, 'status', 'режим цвета восстановлен из хранилища панели')
  await until(() => content('#graph-legend')?.includes('В работе'), 'цвет по сохранённому статусу')
  assert.ok(content('#graph-legend')?.includes('No status'))
  assert.equal(document.querySelector('#graph .graph-edge[marker-end]'), null)
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'а', code: 'KeyF', metaKey: true, bubbles: true }))
  const search = element<HTMLInputElement>('#search-input')
  assert.equal(document.activeElement, search)
  assert.equal(element('#tab-notes').hidden, false)
  const tree = element('#tree')
  tree.scrollTop = 29

  click('#viewer-properties .tag')
  await until(() => content('#search-results')?.includes('Альфа'), 'пилюля запустила поиск по тегу')
  assert.equal(searchInputs.at(-1)?.tag, 'work')
  assert.equal(tree.hidden, true)
  assert.equal(element('#notes-toolbar').hidden, true)
  assert.equal(content('#search-count'), 'Results shown: 1')

  click('[data-tab="graph"]')
  await until(() => document.querySelector('.graph-node.matched[aria-label="Альфа"]'), 'результат поиска выделен на графе')
  assert.ok(document.querySelector('.graph-node.dimmed[aria-label="План"]'))
  const graphColor = element<HTMLSelectElement>('#graph-color')
  graphColor.value = 'type'
  change(graphColor)
  assert.deepEqual(Array.from(document.querySelectorAll('#graph-legend button'), (button) => button.textContent), ['Проект', 'No type'])
  const dot = (name: string) => document.querySelector(`.graph-node[aria-label="${name}"] circle:not(.hit)`)!
  const paint = (reference: string) => document.getElementById(reference.slice(5, -1))!
  assert.equal(paint(dot('План').getAttribute('fill')!).localName, 'radialGradient')
  const targetColor = paint(dot('План').getAttribute('fill')!).querySelector('stop:last-child')!.getAttribute('stop-color')
  assert.equal(targetColor, 'var(--muted)')
  assert.ok(Number(dot('Альфа').getAttribute('r')) > Number(dot('План').getAttribute('r')) + 2, 'хаб заметно крупнее соседа')
  click('#graph-arrows')
  const arrowEdges = Array.from(document.querySelectorAll('#graph .graph-edge[marker-end]'))
  assert.equal(arrowEdges.length, 2)
  const [forward, backward] = arrowEdges
  const coordinates = (edge: Pick<Element, 'getAttribute'>) => {
    const shape = /^M(-?[\d.]+) (-?[\d.]+)Q(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)$/.exec(edge.getAttribute('d')!)
    assert.ok(shape, 'ребро — квадратичная кривая')
    return shape.slice(1).map(Number)
  }
  const [, , controlX, controlY, tipX, tipY] = coordinates(forward)
  const [, , reverseX, reverseY] = coordinates(backward)
  const tipDistance = Math.hypot(tipX - Number(dot('План').getAttribute('cx')), tipY - Number(dot('План').getAttribute('cy')))
  assert.ok(Math.abs(tipDistance - Number(dot('План').getAttribute('r')) - 1) < 0.2, 'наконечник заканчивается у края цели')
  assert.ok(Math.hypot(controlX - reverseX, controlY - reverseY) > 8, 'взаимные связи изгибаются в разные стороны')
  const sourceColor = paint(dot('Альфа').getAttribute('fill')!).querySelector('stop:last-child')!.getAttribute('stop-color')
  assert.equal(forward.getAttribute('stroke'), sourceColor, 'ребро перенимает цвет группы источника')
  assert.equal(paint(forward.getAttribute('marker-end')!).querySelector('path')!.getAttribute('fill'), sourceColor)
  assert.equal(backward.getAttribute('stroke'), targetColor)
  click('#graph-unresolved')
  await until(() => document.querySelector('.graph-node.missing'), 'несозданный узел показан')
  assert.equal(graphInputs.at(-1)?.unresolved, true)
  const unresolved = document.querySelector('.graph-node.missing')!
  assert.equal(unresolved.querySelector('circle:not(.hit)')?.getAttribute('fill'), 'none')
  assert.equal(document.querySelector('.graph-edge.missing')?.getAttribute('stroke'), 'var(--muted)')
  const planGraphNode = document.querySelector('.graph-node[aria-label="План"]')!
  planGraphNode.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  assert.ok(planGraphNode.classList.contains('active'))
  assert.ok(document.querySelector('.graph-node.hi[aria-label="Альфа"]'))
  assert.equal(document.querySelectorAll('.graph-edge.hi').length, 2, 'ярче только связи с наведённой заметкой')
  assert.equal(unresolved.classList.contains('hi'), false)
  planGraphNode.dispatchEvent(new window.PointerEvent('pointerleave', { pointerType: 'mouse' }))
  assert.equal(unresolved.getAttribute('role'), null)
  const beforeMissingClick = content('#status')
  unresolved.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await pause(0)
  assert.equal(content('#viewer-title'), 'Альфа')
  assert.equal(content('#status'), beforeMissingClick, 'несозданный узел не запрашивает чтение заметки')
  assert.deepEqual(storage.get('graphPreferences'), { colorBy: 'type', arrows: true, unresolved: true })
  click('#graph-full')
  await until(() => fullscreenInputs.length === 2, 'граф во вкладке с поиском')
  assert.deepEqual(fullscreenInputs[1], {
    root: ROOT, scope: 'local', focus: ALPHA, depth: 1, folder: null, hideHubs: true, highlight: [ALPHA],
    colorBy: 'type', arrows: true, unresolved: true,
  })
  click('#graph-unresolved')
  click('#graph-arrows')
  graphColor.value = 'folder'
  change(graphColor)
  click('[data-tab="notes"]')

  const folderFilter = type('#search-folder', 'ект')
  assert.equal(content('#search-folder-suggestions mark'), 'ект')
  key(folderFilter, 'Tab')
  assert.equal(folderFilter.value, 'Проекты')
  assert.equal(searchInputs.at(-1)?.folder, 'Проекты')

  type('#search-input', 'сроки, точно сверё')
  await until(() => document.querySelector('#search-results mark'), 'подсвечен сниппет')
  assert.deepEqual(Array.from(document.querySelectorAll('#search-results mark'), (mark) => mark.textContent), ['ТОЧНО', 'СРОКИ', 'СВЕРЕ'])
  assert.match(content('#search-results .result-snippet')!, /<img src=x>/)
  assert.equal(document.querySelector('#search-results img'), null)

  const tag = element<HTMLInputElement>('#search-tag')
  tag.focus()
  type('#search-tag', 'anni')
  assert.equal(content('#search-tag-suggestions [role=option]'), 'planning')
  assert.equal(content('#search-tag-suggestions mark'), 'anni')
  assert.equal(searchInputs.at(-1)?.tag, null, 'частично введённый тег не применяется')
  key(tag, 'Escape')
  assert.equal(element('#search-tag-suggestions').hidden, true)
  type('#search-tag', 'anni')

  const added = `${PROJECTS}/Новая.md`
  notes.set(added, '# Новая\n#scanning\nСроки точно сверены.')
  events.get('vault.changed')!({ root: ROOT, paths: [added] })
  await until(() => content('#search-tag-suggestions')?.includes('scanning'), 'событие обновило открытую подсказку')
  await until(() => content('#search-count') === 'Results shown: 2', 'событие обновило счётчик результатов')
  key(tag, 'Enter')
  assert.equal(tag.value, 'planning')
  assert.equal(element('#search-tag-suggestions').hidden, true)
  assert.equal(searchInputs.at(-1)?.tag, 'planning')

  const statusFilter = type('#search-status', 'ACTIVE')
  assert.equal(searchInputs.at(-1)?.status, 'active', 'точный ввод применяет значение без выбора')
  click('#search-status + button')
  assert.equal(statusFilter.value, '')
  assert.equal(searchInputs.at(-1)?.status, null)
  assert.equal(searchInputs.at(-1)?.tag, 'planning', 'крестик сбрасывает только свой фильтр')

  search.focus()
  key(search, 'Escape')
  assert.equal(tree.hidden, false)
  assert.equal(element('#notes-toolbar').hidden, false)
  assert.equal(element('#search-results').hidden, true)
  assert.equal(search.value, '')
  assert.equal(tag.value, '')
  assert.equal(folderFilter.value, '')
  assert.equal(tree.scrollTop, 29)
  assert.ok(document.querySelector(`#tree .folder[aria-expanded="true"] ~ ul button[data-path="${ALPHA}"]`))
  type('#search-input', 'сроки точно')
  click('#search-clear')
  assert.equal(tree.hidden, false)
  assert.equal(search.value, '')

  // Русская раскладка: key «щ», физическая клавиша KeyO — быстрый переход всё равно открывается.
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'щ', code: 'KeyO', metaKey: true, bubbles: true }))
  assert.equal(element<HTMLDialogElement>('#switcher-dialog').open, true)
  const switcher = type('#switcher-input', 'план')
  await until(() => document.querySelectorAll('#switcher-results [role=option]').length === 2, 'поиск быстрого перехода выполнен')
  assert.equal(Array.from(document.querySelectorAll('#switcher-hit-0 mark'), (mark) => mark.textContent).join(''), 'План')
  key(switcher, 'ArrowDown')
  key(switcher, 'Enter')
  await current('Проектный план')
  assert.equal(element<HTMLDialogElement>('#switcher-dialog').open, false)

  click('[data-tab="notes"]')
  tree.scrollTop = 35
  window.scrollTo(0, 71)
  notes.set(PROJECT_PLAN, '# Новый заголовок\nОбновлённый текст из live')
  notes.set(`${PROJECTS}/Добавлено.md`, '# Добавлено')
  assert.ok(events.has('vault.changed'))
  events.get('vault.changed')!({ root: ROOT, paths: [PROJECT_PLAN] })
  events.get('vault.changed')!({ root: ROOT, paths: [`${PROJECTS}/Добавлено.md`] })
  await until(() => content('#viewer-body h1') === 'Новый заголовок', 'открытая заметка обновилась')
  await until(() => content('#tree')?.includes('Добавлено'), 'раскрытое дерево обновилось')
  await until(() => content('#links-out')?.includes('New link'), 'ссылки обновились')
  assert.equal(tree.scrollTop, 35)
  assert.equal(window.scrollY, 71)
  click('#viewer-back')
  await current('Альфа')

  click('[data-tab="health"]')
  await until(() => content('#health-results')?.includes('Фото.png'), 'проверка показала проблему')
  assert.match(content('#health-results')!, /Missing images \(1\).*Альфа.*Фото\.png.*Line 4/s)
  const problemGroups = Array.from(document.querySelectorAll('#health-results summary'))
  assert.deepEqual(problemGroups.map((summary) => summary.textContent), [
    'Missing images (1)', 'Broken links (1)', 'Links Orca cannot open (1)',
    'Empty sections (1)', 'Missing required property (1)', 'Not in index (1)',
  ])
  assert.equal(problemGroups[2].getAttribute('title'), 'Use the full path from the vault root: [[Folder/Note|label]]; in tables, omit the label: [[Folder/Note]]')
  assert.match(problemGroups[3].getAttribute('title')!, /Add content/)
  assert.match(problemGroups[4].getAttribute('title')!, /frontmatter/)
  assert.match(problemGroups[5].getAttribute('title')!, /listed index/)
  click('#health-results [data-kind="empty-section"] .note')
  await until(() => scrolledTo === 'heading-последниеизменения', 'пустой раздел открывается у заголовка')
  healthIssue = 'Новый файл.svg'
  click('#health-refresh')
  await until(() => content('#health-results')?.includes(healthIssue), 'перепроверка обновила проблему')

  click('[data-tab="graph"]')
  await until(() => document.querySelectorAll('.graph-node').length === 2, 'локальный граф открыт')
  const graph = document.querySelector('#graph')!
  graph.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 285)
  Object.assign(graph, { setPointerCapture() {} })
  const viewBox = () => graph.getAttribute('viewBox')!.split(' ').map(Number)
  const initial = viewBox()
  // happy-dom не унаследовал координаты MouseEvent в WheelEvent.
  const wheel = new window.WheelEvent('wheel', { deltaY: -140, cancelable: true })
  Object.assign(wheel, { clientX: 75, clientY: 130 })
  graph.dispatchEvent(wheel)
  const zoomed = viewBox()
  assert.ok(zoomed[2] < initial[2])
  assert.ok(Math.abs(zoomed[0] + zoomed[2] / 4 - initial[2] / 4) < 1e-6, 'масштаб сохраняет точку под курсором')
  const planNode = graph.querySelector('[aria-label="План"]')!
  planNode.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: 75, clientY: 130 }))
  graph.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 105, clientY: 140 }))
  graph.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))
  assert.ok(viewBox()[0] < zoomed[0], 'перетаскивание сдвинуло граф')
  planNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
  await pause(0)
  assert.equal(content('#viewer-title'), 'Альфа', 'перетаскивание не открывает узел')
  click('#graph-reset')
  assert.deepEqual(viewBox(), initial)
  reducedMotion = false
  graph.dispatchEvent(wheel)
  assert.deepEqual(viewBox(), initial, 'зум не прыгает в целевую позицию')
  tick(0)
  tick(75)
  const middle = viewBox()
  assert.ok(middle[2] < initial[2] && middle[2] > zoomed[2], 'зум проходит через промежуточный масштаб')
  assert.ok(Math.abs(middle[0] + middle[2] / 4 - initial[2] / 4) < 1e-6, 'курсор закреплён в каждом кадре')
  tick(200)
  assert.deepEqual(viewBox(), zoomed)
  click('#graph-reset')
  assert.deepEqual(viewBox(), zoomed, 'сброс тоже плавный')
  tick(0)
  tick(250)
  assert.deepEqual(viewBox(), initial)
  graph.dispatchEvent(wheel)
  tick(16)
  const wheelStream = viewBox()
  graph.dispatchEvent(wheel)
  tick(16)
  assert.ok(viewBox()[2] < wheelStream[2] && wheelStream[2] < initial[2], 'непрерывная прокрутка не замораживает камеру')
  click('#graph-reset')
  tick(250)
  planNode.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerId: 2, button: 0 }))
  planNode.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, pointerId: 2 }))
  planNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
  tick(0)
  tick(125)
  assert.equal(content('#viewer-title'), 'Альфа', 'заметка не открылась в середине перелёта')
  assert.notDeepEqual(viewBox(), initial, 'камера движется к заметке')
  tick(125)
  await current('План')
  await until(() => graph.querySelector('.graph-node.focus')?.getAttribute('aria-label') === 'План', 'локальный граф сменил фокус')
  const newFocus = graph.querySelector('.graph-node.focus.enter')
  assert.ok(newFocus, 'новый фокус проявляется')
  newFocus.dispatchEvent(new window.AnimationEvent('animationend', { animationName: 'graph-node-in', bubbles: true }))
  assert.equal(newFocus.classList.contains('enter'), false, 'скрытие и повторный показ не запускают завершённую анимацию')
  assert.ok(Math.abs(viewBox()[0]) < 0.2 && Math.abs(viewBox()[1]) < 0.2, 'смена раскладки сохранила уже отцентрированный узел')
  // Назад меняет фокус без клика по узлу: камера должна долететь от старой позиции.
  click('#viewer-back')
  await current('Альфа')
  await until(() => graph.querySelector('.graph-node.focus')?.getAttribute('aria-label') === 'Альфа', 'основной фокус восстановлен')
  assert.notDeepEqual(viewBox(), initial)
  tick(250)
  assert.deepEqual(viewBox(), initial)
  const planAfterBack = graph.querySelector('[aria-label="План"]')!
  planAfterBack.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
  tick(100)
  graph.dispatchEvent(wheel)
  await current('План')
  click('#viewer-back')
  await current('Альфа')
  reducedMotion = true
  const depth = element<HTMLSelectElement>('#graph-depth')
  depth.value = '2'
  change(depth)
  await until(() => graphInputs.at(-1)?.depth === 2 && graphInputs.at(-1)?.hideHubs, 'граф учитывает глубину и скрывает хабы')
  click('[data-scope="global"]')
  const graphFolder = element<HTMLSelectElement>('#graph-folder')
  await until(() => graphFolder.options.length > 1, 'у общего графа есть папки')
  graphFolder.value = 'Проекты'
  change(graphFolder)
  click('#graph-hubs')
  await until(() => graphInputs.at(-1)?.folder === 'Проекты' && graphInputs.at(-1)?.hideHubs === false, 'общий граф учитывает папку и хабы')
  click('#graph-legend button[aria-pressed="false"]:last-child')
  assert.equal(element('#graph-legend button:last-child').getAttribute('aria-pressed'), 'true')
  assert.equal(document.querySelectorAll('.graph-node.dimmed').length, 1)
  click('#graph-legend button:last-child')
  assert.equal(document.querySelectorAll('.graph-node.dimmed').length, 0)

  click('#viewer-move')
  await until(() => !element<HTMLButtonElement>('#move-submit').disabled, 'готов диалог переноса')
  element<HTMLSelectElement>('#move-folder').selectedIndex = 0
  type('#move-name', 'План')
  click('#move-submit')
  await until(() => content('#move-feedback')?.includes('already exists'), 'коллизия показана в диалоге')
  type('#move-name', 'Новая альфа')
  click('#move-submit')
  await current('Новая альфа')
  assert.deepEqual(moveInputs.at(-1), { root: ROOT, from: ALPHA, toDir: '', name: 'Новая альфа.md' })
  assert.equal(content('#status'), 'Notes rewritten: 2')

  click('#capture-open')
  type('#capture-title', 'Мысль')
  const body = type('#capture-text', 'Идея для команды')
  key(body, 'Enter', true)
  await current('Мысль')
  assert.match(content('#viewer-body')!, /Идея для команды/)

  assert.equal(content('#inbox-badge'), '1')
  click('#inbox-open')
  await until(() => content('#inbox-list')?.includes('Разобрать'), 'необработанная заметка показана')
  const agent = element<HTMLSelectElement>('#inbox-agent')
  assert.equal(agent.value, 'omp')
  agent.value = 'codex'
  change(agent)
  click('#inbox-process')
  await until(() => content('#inbox-feedback') === 'Agent started.', 'запуск агента подтверждён')
  assert.deepEqual(agentInputs, [{ root: ROOT, agent: 'codex' }])
  assert.equal(storage.get('inboxAgent'), 'codex')
  click('#inbox-list .note')
  await current('Разобрать')
  inboxCount = 0
  events.get('vault.inboxCount')!({ root: ROOT, count: inboxCount })
  assert.equal(element('#inbox-badge').hidden, true)
  inboxCount = 1
  events.get('vault.changed')!({ root: ROOT, paths: [INBOX_ITEM] })
  await until(() => content('#inbox-badge') === '1', 'изменение хранилища обновило бейдж')

  await t.test('схема открывается в панели и встраивается тремя вариантами wikilink', async () => {
    notes.set(DRAWING, DRAWING_TEXT)
    const plan = read(PLAN)
    notes.set(PLAN, `${plan}\n\n![[Схема.excalidraw]]\n![[Схема.excalidraw.md]]\n![[Схема.excalidraw|300]]`)
    events.get('vault.changed')!({ root: ROOT, paths: [DRAWING, PLAN] })
    await until(() => document.querySelector(`button[data-path="${DRAWING}"]`), 'новая схема появилась в дереве')
    click(`button[data-path="${DRAWING}"]`)
    await current('Схема.excalidraw')
    assert.equal(content('#viewer-body .excalidraw-svg text'), 'Тест схемы')
    assert.equal(element<HTMLDetailsElement>('.drawing-source').open, false)
    assert.equal(content('.drawing-source summary'), 'Drawing source')
    assert.ok(!content('#viewer-body')?.includes('Text Elements'))
    click('.drawing-source summary')
    await until(() => content('.drawing-source pre')?.includes('## Drawing'), 'сырой текст доступен только по раскрытию')
    click('#viewer-body .drawing-preview')
    await until(() => openInOrcaInputs.length === 1, 'схема открывается в редакторе по клику')
    assert.deepEqual(openInOrcaInputs[0], { root: ROOT, path: DRAWING })
    click(`button[data-path="${PLAN}"]`)
    await until(() => document.querySelectorAll('#viewer-body .note-embed .excalidraw-svg').length === 3, 'оба суффикса и ширина разрешаются')
    const previews = document.querySelectorAll<InstanceType<typeof window.HTMLButtonElement>>('#viewer-body .note-embed .drawing-preview')
    assert.equal(previews[2].style.width, '300px')
    assert.equal(previews[0].style.width, '')
    assert.equal(previews[2].querySelector('text')?.textContent, 'Тест схемы')
    notes.set(PLAN, plan)
  })

  await t.test('синхронизация показывает статус, обрабатывает конфликты и сохраняет расписание', async () => {
    const mark = element('#sync-indicator')
    assert.equal(mark.hidden, false, 'кнопка сообщает о несинхронизированной базе')
    const beforeOpen = syncChecks.length
    click('#sync-open')
    await until(() => syncChecks.length === beforeOpen + 1 && !element<HTMLButtonElement>('#sync-now').disabled, 'диалог загрузил статус')
    assert.deepEqual(syncChecks.at(-1), { root: ROOT })
    assert.equal(content('#sync-refs'), 'main → origin/main')
    assert.equal(content('#sync-ahead'), '2')
    assert.equal(content('#sync-behind'), '1')
    assert.equal(content('#sync-changed'), '3')
    assert.match(content('#sync-commit')!, /Обновил план <img src=x>.*hour ago/)
    assert.equal(document.querySelector('#sync-commit img'), null)
    click('#sync-refresh')
    await until(() => element('#sync-fetched').getAttribute('datetime'), 'отображается время fetch')
    assert.deepEqual(syncChecks.at(-1), { root: ROOT, fetch: true })
    fetchFails = true
    click('#sync-refresh')
    await until(() => content('#sync-status') === 'Cannot check sync status.', 'ошибка fetch показана отдельно')
    assert.equal(content('#sync-behind'), '1', 'неудачный fetch не очищает последний известный статус')
    assert.equal(element('#sync-fetched').getAttribute('datetime'), new Date(now).toISOString())
    fetchFails = false

    const time = element<HTMLInputElement>('#sync-time')
    const scheduleAgent = element<HTMLSelectElement>('#sync-agent')
    assert.equal(time.value, '11:40')
    assert.equal(scheduleAgent.value, 'omp')
    assert.equal(document.querySelectorAll('#sync-days input:checked').length, 7)
    click('#sync-now')
    assert.equal(element<HTMLButtonElement>('#sync-now').disabled, true)
    assert.equal(element('#sync-spinner').hidden, false)
    click('#sync-now')
    assert.deepEqual(syncRuns, [{ root: ROOT }], 'двойной клик не запускает синк ещё раз')
    syncData = { ...syncData, ahead: 0, behind: 0, changed: 0 }
    syncing.resolve({ ok: true, committed: true, pulled: 1, pushed: 2, message: 'Synced.' })
    await until(() => mark.hidden && content('#sync-feedback') === 'Synced.', 'отображается итог и свежий статус')
    assert.deepEqual(syncChecks.at(-1), { root: ROOT })
    assert.equal(element('#sync-spinner').hidden, true)
    click('#sync-now')
    await until(() => content('#sync-feedback')?.includes('Git is busy'), 'занятый git объяснён')
    click('#sync-now')
    await until(() => content('#sync-files') === syncConflictFile, 'показан путь конфликтующего файла')
    assert.equal(document.querySelector('#sync-files img'), null)
    const resolveAgent = element<HTMLSelectElement>('#sync-resolve-agent')
    resolveAgent.value = 'codex'
    change(resolveAgent)
    click('#sync-resolve')
    await until(() => content('#sync-feedback') === 'Agent started.', 'агент запущен из списка конфликтов')
    assert.deepEqual(syncResolves, [{ root: ROOT, agent: 'codex' }])

    click('#sync-enabled')
    type('#sync-time', '07:25')
    scheduleAgent.value = 'claude'
    change(scheduleAgent)
    for (const day of [0, 1, 3, 4, 6]) click(`#sync-days input[value="${day}"]`)
    const checkCount = syncChecks.length
    syncData = { ...syncData, behind: 1 }
    events.get('vault.changed')!({ root: ROOT, paths: [ALPHA] })
    events.get('vault.changed')!({ root: ROOT, paths: [PLAN] })
    await until(() => !mark.hidden && content('#sync-behind') === '1', 'события обновили статус без fetch')
    assert.deepEqual(syncChecks.slice(checkCount), [{ root: ROOT }], 'события объединены')
    assert.equal(time.value, '07:25', 'обновление не сбрасывает несохранённое расписание')
    click('#sync-save')
    await until(() => element('#sync-next').getAttribute('datetime'), 'расписание показывает следующий запуск')
    assert.deepEqual(syncSchedules, [{ root: ROOT, enabled: true, time: '07:25', days: [2, 5], agent: 'claude' }])
    assert.equal(element('#sync-last').getAttribute('datetime'), new Date(now).toISOString())
    key(time, 'Escape')
    click('#sync-open')
    await until(() => element('#sync-next').getAttribute('datetime'), 'расписание восстановилось после открытия')
    assert.equal(element<HTMLInputElement>('#sync-enabled').checked, true)
    assert.equal(time.value, '07:25')
    assert.equal(scheduleAgent.value, 'claude')
    assert.deepEqual(Array.from(document.querySelectorAll('#sync-days input:checked'), (day) => day.getAttribute('value')), ['2', '5'])
    scheduleCancelled = true
    click('#sync-enabled')
    click('#sync-save')
    await until(() => content('#sync-schedule-feedback') === 'The change was declined in Orca.', 'отказ Orca виден в расписании')
    assert.equal(syncSchedules.at(-1)?.enabled, false)
    scheduleCancelled = false
    click('#sync-days input[value="2"]')
    click('#sync-days input[value="5"]')
    click('#sync-save')
    await until(() => content('#sync-schedule-feedback') === 'Schedule saved.', 'автосинк можно выключить без выбранных дней')
    assert.deepEqual(syncSchedules.at(-1), { root: ROOT, enabled: false, time: '07:25', days: [2, 5], agent: 'claude' })
    key(time, 'Escape')
  })

  click('[data-tab="notes"]')
  click('#tree .folder[title="/vault/Проекты"]')
  click('#new-note')
  await until(() => content('#templates-list')?.includes('План проекта'), 'меню показывает шаблон')
  assert.equal(content('#template-empty'), 'Blank')
  click('#templates-list button')
  await until(() => document.querySelector('.new-input'), 'редактор имени показан в дереве')
  const title = type('.new-input', 'Копия')
  key(title, 'Enter')
  await current('Копия')
  assert.deepEqual(templateInputs[0], { root: ROOT, dir: 'Проекты', name: 'Копия', template: TEMPLATE })
  assert.equal(content('#viewer-body h1'), 'Копия шаблона')

  click('#daily-open')
  await until(() => document.querySelector('#daily-days [data-has-note]'), 'существующий день отмечен')
  const monthName = content('#daily-month')
  click('#daily-next')
  assert.notEqual(content('#daily-month'), monthName)
  click('#daily-prev')
  assert.equal(content('#daily-month'), monthName)
  assert.equal(content('#daily-weekdays span:first-child'), 'Mon')
  await until(() => document.querySelector('#daily-days [data-has-note]'), 'отметка восстановилась после смены месяца')
  const day = element('#daily-days [data-has-note]').dataset.date!
  click('#daily-days [data-has-note]')
  await current(day)
  assert.deepEqual(dailyInputs[0], { root: ROOT, date: day })
  assert.equal(element('#daily-popover').hidden, true)
  click('#daily-open')
  const today = element('#daily-days [aria-current="date"]').dataset.date
  click('#daily-today')
  await until(() => dailyInputs.length === 2, 'кнопка Сегодня отправляет дату')
  assert.equal(dailyInputs[1].date, today)

  await t.test('запоздавшее упоминание не попадает в новую заметку', async () => {
    const stale = deferred<Output<'vault.mentions'>>()
    mentionResponse = stale.promise
    click(`#tree button[data-path="${PLAN}"]`)
    await current('План')
    click('#mentions summary')
    await until(() => mentionResponse === null, 'запрос для «План» ожидает ответа')
    click(`#tree button[data-path="${PROJECT_PLAN}"]`)
    await current('Проектный план')
    click('#mentions summary')
    await until(() => content('#mentions .count') === '0', 'новая заметка получила собственный список')
    stale.resolve({ mentions: [{
      note: ALPHA, name: 'Альфа', folder: 'Проекты', line: 2, expected: 'Старое упоминание плана',
      text: 'плана', snippet: 'Старое упоминание плана',
    }] })
    await pause(0)
    assert.equal(content('#mentions .count'), '0')
    assert.equal(content('#mentions ul'), 'No unlinked mentions.')
  })

  await t.test('запоздавшие ответ и событие старой базы не меняют Входящие', async () => {
    const stale = deferred<Output<'vault.inbox'>>()
    inboxResponse = stale.promise
    click('#inbox-open')
    await until(() => inboxResponse === null, 'запрос для старой базы ожидает ответа')
    key(element('#inbox-agent'), 'Escape')
    const vault = element<HTMLSelectElement>('#vault-select')
    vault.value = OTHER_ROOT
    change(vault)
    await until(() => content('#inbox-badge') === '2', 'бейдж показывает счётчик новой базы')
    click('#inbox-open')
    await until(() => content('#inbox-list')?.includes('Другая запись'), 'диалог показывает список новой базы')

    stale.resolve({ items: [asHit(INBOX_ITEM)], count: 42 })
    await pause(0)
    assert.equal(content('#inbox-badge'), '2', 'ответ старой базы не меняет бейдж')
    assert.equal(content('#inbox-list'), 'Другая записьВходящие', 'ответ старой базы не меняет список')
    events.get('vault.inboxCount')!({ root: ROOT, count: 99 })
    assert.equal(content('#inbox-badge'), '2', 'событие старой базы не меняет бейдж даже временно')
    await pause(0)
    assert.equal(content('#inbox-list'), 'Другая записьВходящие', 'событие старой базы не меняет список')
  })

  await t.test('смена базы закрывает диалог синка и не принимает старый статус', async () => {
    const vault = element<HTMLSelectElement>('#vault-select')
    vault.value = ROOT
    change(vault)
    const delayed = deferred<Output<'vault.syncStatus'>>()
    syncResponse = delayed.promise
    click('#sync-open')
    await until(() => syncResponse === null, 'ответ старой базы ещё не пришёл')
    vault.value = OTHER_ROOT
    change(vault)
    assert.equal(element<HTMLDialogElement>('#sync-dialog').open, false)
    click('#sync-open')
    await until(() => content('#sync-status') === 'Git status is unavailable for this vault.', 'диалог показывает новую базу без Git')
    delayed.resolve(syncData)
    await pause(0)
    assert.equal(element('#sync-indicator').hidden, true)
    assert.equal(element('#sync-details').hidden, true)
    assert.equal(element<HTMLButtonElement>('#sync-now').disabled, true)
    assert.equal(content('#sync-status'), 'Git status is unavailable for this vault.')
  })
})
