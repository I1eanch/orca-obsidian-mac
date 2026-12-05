import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { Window } from 'happy-dom'
import type { Events, Input, NoteHit, Output, RequestName } from '../src/protocol.ts'

const ROOT = '/vault'
const PROJECTS = `${ROOT}/Проекты`
const ALPHA = `${PROJECTS}/Альфа.md`
const PLAN = `${ROOT}/План.md`
const PROJECT_PLAN = `${PROJECTS}/Проектный план.md`
const INBOX = `${ROOT}/Входящие`
const projectText = [
  '---', 'tags: [work, planning]', 'status: active', 'date: 2026-04-01', 'owner: Maria', '---',
  '# Альфа', '  - [ ] проверить  ', '## Сроки', 'текст <img src=x> СРОКИ ТОЧНО',
  '### Последние изменения', '[[План#ВСЕ СРОКИ|Перейти к срокам]]', '![[План#Все сроки]]', '![[Альфа]]',
].join('\r\n')
const planExcerpt = '## Все сроки\nСроки уточнены.\n- [ ] подтвердить\n![[Альфа]]'

async function until(predicate: () => unknown, context: string): Promise<void> {
  const end = Date.now() + 2000
  while (!predicate() && Date.now() < end) await pause(5)
  assert.ok(predicate(), context)
}

const asHit = (path: string): NoteHit => ({ name: path.slice(path.lastIndexOf('/') + 1, -3), path, folder: path.slice(ROOT.length + 1, path.lastIndexOf('/')) })
type Handlers = { [K in RequestName]?: (input: Input<K>) => Output<K> }

test('панель открывает и редактирует заметки, ищет, перемещает и обновляется по событию', async (t) => {
  const window = new Window({ settings: { enableJavaScriptEvaluation: false, disableCSSFileLoading: true } })
  const { document } = window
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

  const notes = new Map([[ALPHA, projectText], [PLAN, `# План\n${planExcerpt}`], [PROJECT_PLAN, '# Проектный план\nРабота.']])
  const folders = new Set([PROJECTS])
  const taskInputs: Input<'vault.toggleTask'>[] = []
  const searchInputs: Input<'vault.search'>[] = []
  const graphInputs: Input<'vault.graph'>[] = []
  const moveInputs: Input<'vault.move'>[] = []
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
    'vault.links': ({ path }) => ({ outgoing: [], backlinks: [], missing: path === PROJECT_PLAN && read(path).includes('live') ? ['New link'] : [] }),
    'vault.facets': () => ({
      topFolders: ['Проекты'], folders: ['Проекты'],
      tags: notes.has(`${PROJECTS}/Новая.md`) ? ['work', 'planning', 'scanning'] : ['work', 'planning'],
      statuses: ['active'],
    }),
    'vault.findNote': ({ name }) => ({ path: [...notes.keys()].find((path) => asHit(path).name === name) ?? null }),
    'vault.search': (input) => {
      searchInputs.push(input)
      const query = input.query.toLowerCase()
      return { results: [...notes].flatMap(([path, text]) => {
        const hit = asHit(path)
        if (input.folder != null && input.folder !== hit.folder || input.tag && !text.includes(input.tag) || input.status && !text.includes(input.status)) return []
        const snippet = query ? text.split(/\r?\n/).find((line) => line.toLowerCase().includes(query)) : null
        return snippet != null || !query ? [{ ...hit, snippet: snippet ?? null }] : []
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
    'vault.embed': ({ target }) => target === 'План#Все сроки'
      ? { path: PLAN, name: 'План', text: read(PLAN).slice('# План\n'.length) }
      : { path: ALPHA, name: 'Альфа', text: read(ALPHA) },
    'vault.health': () => ({ issues: [{ kind: 'broken-image', note: ALPHA, target: healthIssue, line: 4 }], notes: notes.size }),
    'vault.graph': (input) => {
      graphInputs.push(input)
      return {
        nodes: [{ name: 'Альфа', path: ALPHA, group: 'Проекты', degree: 1 }, { name: 'План', path: PLAN, group: '', degree: 1 }],
        edges: [[0, 1]], focus: input.focus ? 0 : null, total: notes.size,
      }
    },
    'vault.capture': ({ title, text }) => {
      assert.equal(title, 'Мысль')
      const path = `${INBOX}/Мысль.md`
      folders.add(INBOX)
      notes.set(path, text)
      return { path }
    },
    'vault.daily': ({ date }) => {
      const now = new Date()
      const localDate = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
      assert.equal(date, localDate)
      const path = `${ROOT}/Сегодня.md`
      notes.set(path, `# ${date}`)
      return { path, created: true }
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
  const events = new Map<keyof Events, (payload: Events['vault.changed']) => void>()
  const storage = new Map<string, unknown>([['lang', 'en'], ['vaultState', { current: ROOT, vaults: [{ path: ROOT, name: 'Test vault' }] }]])
  Object.assign(window, { orca: {
    storage: {
      async get(name: string) { return storage.get(name) },
      async set(name: string, value: unknown) { storage.set(name, value) },
    },
    plugin: {
      async request<K extends RequestName>(name: K, input: Input<K>): Promise<Output<K>> {
        const handler = handlers[name] as ((input: Input<K>) => Output<K>) | undefined
        assert.ok(handler, `unexpected request: ${name}`)
        if ('root' in input) assert.equal(input.root, ROOT)
        return handler(input)
      },
      on(name: keyof Events, callback: (payload: Events['vault.changed']) => void) { events.set(name, callback) },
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

  assert.deepEqual(Array.from(document.querySelectorAll('.seg[data-tab]'), (tab) => tab.textContent), ['Notes', 'Graph', 'Problems'])
  click('[data-tab="graph"]')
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

  const folderFilter = type('#search-folder', 'ект')
  assert.equal(content('#search-folder-suggestions mark'), 'ект')
  key(folderFilter, 'Tab')
  assert.equal(folderFilter.value, 'Проекты')
  assert.equal(searchInputs.at(-1)?.folder, 'Проекты')

  type('#search-input', 'сроки точно')
  await until(() => document.querySelector('#search-results mark'), 'подсвечен сниппет')
  assert.equal(content('#search-results mark'), 'СРОКИ ТОЧНО')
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
  notes.set(added, '# Новая\n#scanning\nСроки точно подтверждены.')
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
  healthIssue = 'Новый файл.svg'
  click('#health-refresh')
  await until(() => content('#health-results')?.includes(healthIssue), 'перепроверка обновила проблему')

  click('[data-tab="graph"]')
  await until(() => document.querySelectorAll('.graph-node').length === 2, 'локальный граф открыт')
  const graph = document.querySelector('#graph')!
  graph.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 260)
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
  click('#daily-open')
  await current('Сегодня')
  assert.match(content('#viewer-body h1')!, /^\d{4}-\d{2}-\d{2}$/)
})
