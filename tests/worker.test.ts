import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import activate from '../src/worker.ts'
import type { Events, Input, Output, RequestName } from '../src/protocol.ts'

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-vault-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const handlers = new Map<string, (input: never, ctx: { panel: { id: string } }) => unknown>()
  const events = new EventEmitter()
  activate({
    panels: {
      handle: (name, handler) => handlers.set(name, handler),
      post: (event, payload) => events.emit(event, payload),
    },
    host: { call: async () => { throw new Error('host is unavailable in fixture') } },
  })
  function put(rel: string, text = '') {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    return path
  }
  function request<K extends RequestName>(name: K, input: Omit<Input<K>, 'root'>): Output<K> {
    const handler = handlers.get(name)
    assert.ok(handler, name)
    return handler({ ...input, root } as never, { panel: { id: 'fixture' } }) as Output<K>
  }
  return { root, put, request, handlers, events }
}

const text = (path: string) => readFileSync(path, 'utf8')

test('activate регистрирует весь набор запросов протокола', (t) => {
  const { handlers } = fixture(t)
  const names = {
    'vault.list': true, 'vault.create': true, 'vault.read': true, 'vault.links': true, 'vault.findNote': true,
    'vault.image': true, 'vault.imageChunk': true, 'vault.openInOrca': true, 'vault.reveal': true, 'vault.pickFolder': true,
    'vault.search': true, 'vault.graph': true, 'vault.switcher': true, 'vault.facets': true, 'vault.health': true,
    'vault.move': true, 'vault.capture': true, 'vault.daily': true, 'vault.toggleTask': true, 'vault.embed': true,
    'vault.graphTab': true, 'vault.inbox': true, 'vault.processInbox': true, 'vault.mentions': true, 'vault.linkMention': true,
    'vault.templates': true, 'vault.createFromTemplate': true, 'vault.dailyMonth': true,
    'vault.syncStatus': true, 'vault.syncNow': true, 'vault.syncResolve': true, 'vault.syncSchedule': true,
  } satisfies Record<RequestName, true>
  assert.deepEqual([...handlers.keys()].sort(), Object.keys(names).sort())
})

function resolvedLinks(note: string): string[] {
  return [...text(note).matchAll(/\]\((?:<([^>]+)>|([^\s)]+))\)/g)].map(([, angle, bare]) => {
    const href = angle ?? bare
    const url = new URL(href, pathToFileURL(note))
    assert.ok(existsSync(fileURLToPath(url)), `${note}: ${href}`)
    return fileURLToPath(url)
  })
}

test('перенос заметки меняет прямые и обратные ссылки, но не примеры в коде', (t) => {
  const { root, put, request } = fixture(t)
  const image = put('Старая папка/Фото (1).png')
  const other = put('Справка.md')
  const from = put('Старая папка/Заметка.md', [
    '![|300](Фото%20%281%29.png)', '![\\|300](<Фото (1).png>)', '[Справка](../Справка.md#Секция)',
    '[На себя](Заметка.md?view=1#Часть)', '[Внешняя](https://example.invalid/)', '[Якорь](#Секция)',
  ].join('\n'))
  const frozen = '``[[Заметка]] и [код](Старая%20папка/Заметка.md)``\n```md\n![[Старая папка/Заметка]]\n```'
  const ref = put('Ссылка.md', [
    '[Открыть](Старая%20папка/Заметка.md#Часть)', '[[Старая папка/Заметка#Часть|подпись]] ![[Заметка\\|встроить]]', frozen,
  ].join('\n'))
  const dir = 'Новая папка/Глубже'
  mkdirSync(join(root, dir), { recursive: true })
  assert.equal(request('vault.findNote', { name: 'Заметка' }).path, from)
  const moved = request('vault.move', { from, toDir: dir, name: 'Новое имя.md' })
  assert.deepEqual(moved, { path: join(root, dir, 'Новое имя.md'), rewritten: 2 })
  assert.equal(existsSync(from), false)
  assert.match(text(moved.path), /!\[\|300\]\(\.\.\/\.\.\/[^\n]+\)/)
  assert.match(text(moved.path), /!\[\\\|300\]\(\.\.\/\.\.\/[^\s<>]+%28[^\s<>]+%29\.png\)/)
  assert.ok(text(moved.path).includes('[На себя](%D0%9D%D0%BE%D0%B2%D0%BE%D0%B5%20%D0%B8%D0%BC%D1%8F.md?view=1#Часть)'))
  assert.ok(text(ref).includes('[[Новая папка/Глубже/Новое имя#Часть|подпись]] ![[Новое имя\\|встроить]]'))
  assert.ok(text(ref).endsWith(frozen))
  const primary = text(moved.path).split('\n').slice(0, 4).join('\n')
  const hrefs = [...primary.matchAll(/\]\((?:<([^>]+)>|([^\s)]+))\)/g)].map(([, angle, bare]) =>
    fileURLToPath(new URL(angle ?? bare, pathToFileURL(moved.path))))
  assert.deepEqual(hrefs, [image, image, other, moved.path])
  assert.ok(hrefs.every(existsSync))
  assert.equal(fileURLToPath(new URL(/\]\(([^)]+)\)/.exec(text(ref))![1], pathToFileURL(ref))), moved.path)
  assert.deepEqual(request('vault.findNote', { name: 'Новое имя' }), { path: moved.path })
  assert.deepEqual(request('vault.findNote', { name: 'Заметка' }), { path: null })
  const occupied = put('Занято.md', 'не перезаписывать')
  assert.throws(() => request('vault.move', { from: moved.path, toDir: '', name: basename(occupied) }), { code: 'conflict' })
  assert.equal(text(occupied), 'не перезаписывать')
  assert.throws(() => request('vault.move', { from: moved.path, toDir: 'Отсутствует' }), { code: 'invalid_params' })
  assert.ok(!existsSync(join(root, 'Отсутствует')) && existsSync(moved.path))
})

test('перенос картинки обновляет относительные ссылки и кэш имён', (t) => {
  const { root, put, request } = fixture(t)
  const from = put('Старая/кадр.png', 'image fixture')
  const dir = 'Новая'
  mkdirSync(join(root, dir))
  const note = put('Текст.md', '[![подпись|200](Старая/кадр.png)](Старая/кадр.png)')
  assert.equal(request('vault.image', { note, src: 'кадр.png', wiki: true }).path, from)
  const moved = request('vault.move', { from, toDir: dir, name: 'кадр 2.png' })
  assert.deepEqual(moved, { path: join(root, dir, 'кадр 2.png'), rewritten: 1 })
  assert.deepEqual(resolvedLinks(note), [moved.path, moved.path])
  assert.equal(request('vault.image', { note, src: 'кадр.png', wiki: true }).path, null)
  assert.equal(request('vault.image', { note, src: 'кадр 2.png', wiki: true }).path, moved.path)
})

test('перенос не пишет через путь с symlink за пределы базы', (t) => {
  const { root, put, request } = fixture(t)
  const outside = mkdtempSync(join(tmpdir(), 'orca-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  mkdirSync(join(outside, 'Цель'))
  symlinkSync(outside, join(root, 'Переход'))
  const from = put('Источник.md', 'не трогать')
  assert.throws(() => request('vault.move', { from, toDir: 'Переход/Цель' }), { code: 'invalid_params' })
  assert.equal(text(from), 'не трогать')
  assert.equal(existsSync(join(outside, 'Цель', basename(from))), false)
})

test('health находит четыре вида проблем, отличает вложения и пропускает код', (t) => {
  const { put, request } = fixture(t)
  put('Картинка.png')
  const broken = put('Проверка.md', [
    '[[Связана]]', '![](Картинка.png)', '![](нет.png) ![](https://example.invalid/ok.png)',
    '![[Картинка.png|200]]', '[[Отсутствует#Глава|подпись]] [[Приложение.pdf]] ![[Мультимедиа.avif]]',
    '`![](код.png) [[Код]]`', '```md', '[[Код]] ![](код.png)', '```',
  ].join('\r\n'))
  put('Связана.md')
  const orphan = put('Сирота.md')
  put('Ежедневник/2026-12-03.md')
  put('Раздел/_служебное/секрет.md')
  put('_Оглавление.md')
  put('Связь Markdown.md', '[Указатель](Заметка.md)')
  put('Заметка.md')
  const report = request('vault.health', {})
  assert.equal(report.notes, 8)
  assert.deepEqual(report.issues, [
    { kind: 'broken-image', note: broken, line: 3, target: 'нет.png' },
    { kind: 'wiki-image', note: broken, line: 4, target: 'Картинка.png|200' },
    { kind: 'broken-link', note: broken, line: 5, target: 'Отсутствует#Глава|подпись' },
    { kind: 'wiki-image', note: broken, line: 5, target: 'Мультимедиа.avif' },
    { kind: 'orphan', note: orphan, line: 0, target: '' },
  ])
})

test('switcher: ё равно е, начало слова и последовательные буквы выше', (t) => {
  const { put, request } = fixture(t)
  for (const name of ['П е б л Перечень', 'Раздел Ель', 'Переел длинное название', 'Елка', 'Ел', 'Нет совпадения']) put(`${name}.md`)
  const { results } = request('vault.switcher', { query: 'ЁЛ' })
  assert.deepEqual(results.slice(0, 3).map(({ name }) => name), ['Ел', 'Елка', 'Раздел Ель'])
  assert.ok(results.some(({ name }) => name === 'П е б л Перечень'))
  assert.ok(!results.some(({ name }) => name === 'Нет совпадения'))
})

test('поиск ранжирует имена, не ищет в YAML, выдаёт окно текста и сочетает фильтры', (t) => {
  const { root, put, request } = fixture(t)
  const body = put('Проекты/Вложенные/Документ.md', [
    '---', 'tags:', '  - "Работа"', '  - nested/tag', 'status: "в работе" # комментарий', 'title: secret-yaml', '---',
    `${'начало '.repeat(45)}ФРАЗА${' конец'.repeat(45)}`, '', '#inline `#not-a-tag`',
  ].join('\n'))
  const byName = put('Архив/Фраза.md', '---\ntags: [работа, "массив"]\nstatus: архив\n---\n')
  put('Проекты/Скаляр.md', "---\ntags: одно\nstatus: 'в работе'\n---\n")
  put('.obsidian/Скрытая.md', '#skipped')
  put('Проекты/Вложенные2/Не сюда.md', 'похожее имя папки')
  mkdirSync(join(root, 'Пустая'))
  const { results } = request('vault.search', { query: 'фраза' })
  assert.deepEqual(results.map(({ path }) => path), [byName, body])
  assert.equal(results[0].snippet, null)
  assert.match(results[1].snippet!, /начало.*ФРАЗА.*конец/)
  assert.ok(results[1].snippet!.length <= 160)
  assert.equal(results[1].folder, 'Проекты/Вложенные')
  assert.deepEqual(request('vault.search', { query: 'secret-yaml' }).results, [])
  assert.deepEqual(request('vault.search', { query: '' }).results, [])
  for (const tag of ['#РАБОТА', 'inline', 'nested/tag']) {
    const hit = request('vault.search', { query: '', folder: 'Проекты', tag, status: 'в работе' }).results
    assert.deepEqual(hit.map(({ path }) => path), [body])
  }
  const nested = request('vault.search', { query: '', folder: 'Проекты/Вложенные' }).results
  assert.deepEqual(nested.map(({ path }) => path), [body])
  assert.deepEqual(request('vault.facets', {}), {
    topFolders: ['Архив', 'Проекты', 'Пустая'],
    folders: ['Архив', 'Проекты', 'Проекты/Вложенные', 'Проекты/Вложенные2', 'Пустая'],
    tags: ['inline', 'nested/tag', 'массив', 'одно', 'работа'],
    statuses: ['архив', 'в работе'],
  })
})

test('capture повторяет формат Python, увеличивает счётчики и не затирает коллизию', (t) => {
  const { root, request } = fixture(t)
  request('vault.search', { query: 'сырой текст' })
  const title = 'Ёж "42"'
  const first = request('vault.capture', { title, text: 'сырой текст' }).path
  const second = request('vault.capture', { title, text: 'другой текст' }).path
  const today = new Date().toLocaleDateString('sv-SE')
  assert.equal(first, join(root, 'Входящие', `${today}_еж_42.md`))
  assert.equal(second, join(root, 'Входящие', `${today}_еж_42_2.md`))
  assert.equal(text(first), [
    '---', 'title: "Ёж \\"42\\""', `date: ${today}`, 'source: "orca"', 'content_type: "note"', 'status: необработано',
    'channel: "Orca"', 'telegram_topic: "Inbox"', 'tags: [inbox, capture]', '---', '', `# ${title}`, '', '## Raw content', '',
    'сырой текст', '', '## Attachments', '', '- Нет', '', '## Processing hints', '', '- Capture source: orca', '- Content type: note',
    '- Next step: classify and move to knowledge/project/daily layer.', '',
  ].join('\n'))
  const index = text(join(root, 'Входящие', '_Индекс_входящих.md'))
  assert.match(index, /total: 2\nprocessed: 0\npending: 2/)
  assert.ok(index.includes('- **Всего:** 2') && index.includes('- **Ожидают:** 2'))
  assert.ok(index.includes(`- [ ] [[Входящие/${today}_еж_42_2|${title}]] — raw capture from orca\n- [ ] [[Входящие/${today}_еж_42|${title}]] — raw capture from orca`))
  assert.equal(request('vault.search', { query: 'сырой текст', tag: 'capture' }).results[0].path, first)
})

test('daily создаёт каркас на русском, но не перезаписывает заметку', (t) => {
  const { root, request } = fixture(t)
  const date = '2024-02-29'
  assert.throws(() => request('vault.daily', { date: '2023-02-29' }), { code: 'invalid_params' })
  const first = request('vault.daily', { date })
  assert.deepEqual(first, { path: join(root, 'Ежедневник', `${date}.md`), created: true })
  assert.equal(text(first.path), `---\ntitle: "Ежедневник — ${date}"\ndate: ${date}\nstatus: активно\ntags: [daily, dashboard]\n---\n\n# 29 февраля 2024, четверг\n\n## 🎯 Фокус дня\n\n`)
  assert.equal(request('vault.search', { query: 'фокус дня', tag: 'daily' }).results[0].path, first.path)
  writeFileSync(first.path, 'пользовательский текст')
  assert.deepEqual(request('vault.daily', { date }), { path: first.path, created: false })
  assert.equal(text(first.path), 'пользовательский текст')
})

test('toggleTask меняет только символ задачи и проверяет ожидаемую строку с диска', (t) => {
  const { put, request } = fixture(t)
  const path = put('Задачи.md', '# Задачи\r\n  * [ ] задача\r\n1. [X] вторая\r\n')
  request('vault.search', { query: 'задача' })
  const input = { path, line: 2, expected: '  * [ ] задача', checked: true }
  assert.deepEqual(request('vault.toggleTask', input), { ok: true })
  assert.equal(request('vault.search', { query: '* [x] задача' }).results[0].snippet, '* [x] задача')
  assert.throws(() => request('vault.toggleTask', input), { code: 'conflict' })
  assert.deepEqual(request('vault.toggleTask', { path, line: 3, expected: '1. [X] вторая', checked: false }), { ok: true })
  assert.equal(text(path), '# Задачи\r\n  * [x] задача\r\n1. [ ] вторая\r\n')
})

test('embed возвращает точный срез раздела с вложенными заголовками и без frontmatter', (t) => {
  const { put, request } = fixture(t)
  const from = put('Отсылка.md')
  const expected = '## Раздел\r\nпервый абзац\r\n```md\r\n# В коде\r\n```\r\n### Подраздел\r\nпродолжение\r\n\r\n'
  const whole = `# Начало\r\n${expected}## Соседний\r\nне попадёт`
  const path = put('Папка/Текст.md', `---\r\nstatus: активно\r\n---\r\n${whole}`)
  put('Длинная.md', `# Короткая часть\nПодходит\n# Длинная часть\n${'я'.repeat(100_001)}`)
  assert.deepEqual(request('vault.embed', { from, target: 'Папка/Текст#Раздел' }), { path, name: 'Текст', text: expected })
  assert.deepEqual(request('vault.embed', { from, target: 'Текст' }), { path, name: 'Текст', text: whole })
  assert.deepEqual(request('vault.embed', { from, target: 'Текст#Нет раздела' }), { path: null, name: 'Текст', text: '' })
  assert.deepEqual(request('vault.embed', { from: path, target: '#Раздел' }), { path, name: 'Текст', text: expected })
  assert.throws(() => request('vault.embed', { from, target: 'Длинная' }), { code: 'too_large' })
  assert.equal(request('vault.embed', { from, target: 'Длинная#Короткая часть' }).text, '# Короткая часть\nПодходит\n')
})

async function waitForWatcher(events: EventEmitter, probe: string) {
  // FSEvents может пропустить запись сразу после watch; ждём подтверждение от самого watcher.
  let writes = 0
  const observed = once(events, 'vault.changed', { signal: AbortSignal.timeout(2_800) })
  const tick = setInterval(() => writeFileSync(probe, String(++writes)), 450)
  try {
    const [changed] = await observed as [Events['vault.changed']]
    assert.ok(changed.paths.includes(probe), 'watcher startup probe')
  } finally {
    clearInterval(tick)
  }
}

test('watch сообщает изменённый путь и обновляет поиск без учёта скрытых файлов', async (t) => {
  const { root, put, request, events } = fixture(t)
  const path = put('Входящие/Заметка.md', '---\nstatus: необработано\n---\nстарый текст')
  const hidden = put('.obsidian/Приватное.md', 'закрытый текст')
  const probe = put('Папка/_WatchProbe.md')
  const counts: Events['vault.inboxCount'][] = []
  events.on('vault.inboxCount', (event) => counts.push(event))
  request('vault.list', {})
  assert.equal(request('vault.search', { query: 'старый текст' }).results[0].path, path)
  await waitForWatcher(events, probe)
  const abort = new AbortController()
  // Предохранитель для реального fs.watch: ждём событие, а не фиксированную паузу.
  const timeout = setTimeout(() => abort.abort(), 3_000)
  t.after(() => clearTimeout(timeout))
  const changed = once(events, 'vault.changed', { signal: abort.signal })
  writeFileSync(hidden, 'новый текст в скрытом файле')
  const temp = put('Папка/.replace', 'уникальный новый текст')
  renameSync(temp, path)
  const [event]: [Events['vault.changed']] = await changed as [Events['vault.changed']]
  assert.deepEqual(event, { root, paths: [path] })
  assert.deepEqual(counts, [{ root, count: 1 }, { root, count: 0 }])
  assert.deepEqual(request('vault.search', { query: 'старый текст' }).results, [])
  assert.deepEqual(request('vault.search', { query: 'новый текст' }).results.map(({ path }) => path), [path])

  const renamed = once(events, 'vault.changed', { signal: abort.signal })
  const to = join(root, 'Входящие/Переименована.md')
  renameSync(path, to)
  const [update]: [Events['vault.changed']] = await renamed as [Events['vault.changed']]
  assert.deepEqual(new Set(update.paths), new Set([path, to]))
  assert.deepEqual(request('vault.search', { query: 'новый текст' }).results.map(({ path }) => path), [to])
  assert.deepEqual(request('vault.findNote', { name: 'Заметка' }), { path: null })
})

test('create сразу делает новую заметку доступной для поиска и обратных ссылок', (t) => {
  const { root, put, request } = fixture(t)
  const from = put('Отсылка.md', '[[Новая]]')
  assert.deepEqual(request('vault.links', { path: from }).missing, ['Новая'])
  const { path } = request('vault.create', { dir: root, kind: 'note', name: 'Новая' })
  assert.deepEqual(request('vault.search', { query: 'Новая' }).results, [
    { name: 'Новая', folder: '', path, snippet: null },
    { name: 'Отсылка', folder: '', path: from, snippet: '[[Новая]]' },
  ])
  assert.deepEqual(request('vault.links', { path }).backlinks, [{ name: 'Отсылка', path: from, dir: false }])
})

test('перенос учитывает ссылки, добавленные на диск до события fs.watch', (t) => {
  const { root, put, request } = fixture(t)
  const from = put('Раньше.md')
  assert.deepEqual(request('vault.findNote', { name: 'Раньше' }), { path: from })
  const latest = put('Новая ссылка.md', '[[Раньше#Секция]]')
  const move = request('vault.move', { from, toDir: '', name: 'После.md' })
  assert.deepEqual(move, { path: join(root, 'После.md'), rewritten: 1 })
  assert.equal(text(latest), '[[После#Секция]]')
})

test('перенос меняет существующие пути от заметки и сохраняет пути от корня и битые ссылки', (t) => {
  const { root, put, request } = fixture(t)
  const shared = put('Attachments/shared.png')
  const local = put('Проекты/Attachments/local.png')
  const from = put('Проекты/A.md', '![общая](Attachments/shared.png)\n![местная](Attachments/local.png)\n[битая](missing.md)')
  mkdirSync(join(root, 'Архив', '2024'), { recursive: true })
  const moved = request('vault.move', { from, toDir: 'Архив/2024' })
  const [unchanged, rebased, broken] = text(moved.path).split('\n')
  assert.equal(unchanged, '![общая](Attachments/shared.png)')
  assert.equal(request('vault.image', { note: moved.path, src: 'Attachments/shared.png', wiki: false }).path, shared)
  assert.equal(fileURLToPath(new URL(/\(([^)]+)\)/.exec(rebased)![1], pathToFileURL(moved.path))), local)
  assert.equal(broken, '[битая](missing.md)')
})

test('перенос картинки переписывает wiki-имя и путь, не затрагивая одноимённый файл', (t) => {
  const { root, put, request } = fixture(t)
  const from = put('Фото/old.png')
  put('Другая папка/old.png')
  const note = put('Указатели.md', '![[old.png|300]] ![[Фото/old.png\\|200]] ![[Другая папка/old.png]]\n`![[old.png]]`')
  mkdirSync(join(root, 'Архив'))
  assert.equal(request('vault.move', { from, toDir: 'Архив', name: 'new.png' }).rewritten, 1)
  assert.equal(text(note), '![[new.png|300]] ![[Архив/new.png\\|200]] ![[Другая папка/old.png]]\n`![[old.png]]`')
})

test('toggleTask не записывает в скрытые папки и node_modules', (t) => {
  const { root, put, request } = fixture(t)
  const expected = '- [ ] оставить'
  for (const rel of ['Работа/.obsidian/Скрытая.md', 'node_modules/Пакет/Документ.md']) {
    const path = put(rel, expected)
    assert.throws(() => request('vault.toggleTask', { path, line: 1, expected, checked: true }), { code: 'invalid_params' })
    assert.equal(text(path), expected)
  }
  const hidden = join(root, 'Работа', '.obsidian')
  const alias = join(root, 'Служебные')
  symlinkSync(hidden, alias, 'dir')
  const viaAlias = join(alias, 'Скрытая.md')
  assert.throws(() => request('vault.toggleTask', { path: viaAlias, line: 1, expected, checked: true }), { code: 'invalid_params' })
  assert.equal(text(viaAlias), expected)
})

test('переименование регистра обновляет имя на диске, ссылки и индекс без дубликатов', (t) => {
  const { root, put, request } = fixture(t)
  const from = put('N.md', 'содержимое заметки')
  const ref = put('Указатель.md', '[[N]] и [ссылка](N.md)')
  assert.equal(request('vault.move', { from, toDir: '', name: 'n.md' }).rewritten, 1)
  assert.deepEqual(readdirSync(root).sort(), ['n.md', 'Указатель.md'])
  assert.equal(text(join(root, 'n.md')), 'содержимое заметки')
  assert.equal(text(ref), '[[n]] и [ссылка](n.md)')
  assert.deepEqual(request('vault.search', { query: 'n' }).results.filter(({ snippet }) => snippet === null).map(({ name }) => name), ['n'])
})

test('capture обновляет формат живого индекса и сохраняет отдельный placeholder отложенного', (t) => {
  const { put, request } = fixture(t)
  const index = put('Входящие/_Индекс_входящих.md', [
    '---', 'updated: 2026-01-01', 'total: 42', 'processed: 42', 'pending: 0', '---', '', '## Статистика', '',
    '- **Всего:** 42', '- **Обработано:** 42', '- **Ожидают обработки:** 0', '- **Отложено к чтению:** 0', '',
    '---', '', '## Ожидают обработки', '', 'Нет.', '', '## Отложено к чтению', '', 'Нет.', '',
  ].join('\n'))
  const { path } = request('vault.capture', { title: 'Документ | черновик ]]', text: 'Описание' })
  const stem = basename(path, '.md')
  const actual = text(index)
  assert.match(actual, /total: 43\nprocessed: 42\npending: 1/)
  assert.match(actual, /- \*\*Всего:\*\* 43\n- \*\*Обработано:\*\* 42\n- \*\*Ожидают обработки:\*\* 1/)
  assert.ok(actual.includes(`## Ожидают обработки\n\n- [ ] [[Входящие/${stem}|Документ \\| черновик]] — raw capture from orca\n\n## Отложено к чтению\n\nНет.`))
  assert.equal(request('vault.links', { path: index }).outgoing[0].path, path)
})

test('ошибка чтения одной заметки не останавливает watcher и обновление других', async (t) => {
  const { put, request, events } = fixture(t)
  const failing = put('Сбой.md', 'текст до сбоя')
  const good = put('Обновляемая.md', 'старая версия')
  // Порядок двух событий и ошибки фиксируем; системный fs.watch покрыт отдельно.
  const watcher = Object.assign(new EventEmitter(), { close: () => { watcher.removeAllListeners() } })
  const watch = t.mock.method(fs, 'watch', (_path, _options, listener) => {
    watcher.on('change', listener)
    return watcher as unknown as fs.FSWatcher
  })
  const read = fs.readFileSync
  let rejectRead = false
  const readFault = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (rejectRead && path === failing) throw Object.assign(new Error('test file temporarily inaccessible'), { code: 'EACCES' })
    return Reflect.apply(read, fs, [path, ...args])
  })
  syncBuiltinESMExports()
  t.after(() => {
    watch.mock.restore()
    readFault.mock.restore()
    syncBuiltinESMExports()
  })
  request('vault.search', { query: 'старая версия' })
  rejectRead = true
  const controller = new AbortController()
  // Таймер debounce не держит event loop.
  const limit = setTimeout(() => controller.abort(), 3_000)
  t.after(() => clearTimeout(limit))
  const signal = controller.signal
  const changed = once(events, 'vault.changed', { signal })
  writeFileSync(failing, 'не прочитать')
  writeFileSync(good, 'доступное обновление')
  watcher.emit('change', 'change', basename(failing))
  watcher.emit('change', 'change', basename(good))
  await changed
  assert.equal(request('vault.search', { query: 'доступное обновление' }).results[0]?.path, good)
  const changedAgain = once(events, 'vault.changed', { signal })
  writeFileSync(good, 'ещё версия')
  watcher.emit('change', 'change', basename(good))
  await changedAgain
  assert.equal(request('vault.search', { query: 'ещё версия' }).results[0]?.path, good)
})

test('непрерывная запись не откладывает событие watch дольше двух секунд', async (t) => {
  const { put, request, events } = fixture(t)
  const path = put('Поток.md', 'начало')
  const probe = put('_WatchProbe.md')
  request('vault.search', { query: 'начало' })
  await waitForWatcher(events, probe)
  // Реальные таймеры нужны для серии событий fs.watch и верхней границы debounce.
  const changed = once(events, 'vault.changed', { signal: AbortSignal.timeout(2_800) })
  let revision = 0
  const updates = setInterval(() => writeFileSync(path, `версия ${++revision}`), 80)
  t.after(() => clearInterval(updates))
  const [event] = await changed as [Events['vault.changed']]
  assert.deepEqual(event.paths, [path])
  assert.ok(revision >= 8)
  assert.equal(request('vault.search', { query: 'версия' }).results[0]?.path, path)
})

test('health помечает битый относительный Markdown-путь к заметке, не путая его с вложением', (t) => {
  const { put, request } = fixture(t)
  put('Вторая.md')
  const note = put('Пример.md', '[существующая](Вторая.md)\n[битая](нет.md#Секция) [внешняя](https://example.invalid/нет.md) [вложение](нет.pdf)\n`[код](в-коде.md)`')
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'broken-link', note, line: 2, target: 'нет.md#Секция' },
  ])
})

test('health применяет orphanIgnore только к совпавшим путям, включая вложенные папки', (t) => {
  const { put, request } = fixture(t)
  put('.orca-obsidian.json', JSON.stringify({ health: { orphanIgnore: ['Plans/**', '*.md', 'Память/Health_Report_?.md', 'Ревью/**/Отчёт.md'] } }))
  put('Plans/Рядом.md')
  put('Plans/Далеко/Рядом.md')
  put('Корень.md')
  put('Память/Health_Report_1.md')
  put('Ревью/Отчёт.md')
  put('Ревью/Подпапка/Отчёт.md')
  put('Ежедневник/2026-12-03.md')
  put('Архив/_Закрыто/Служебная.md')
  const notMatched = [
    put('PlansOld/Заметка.md'),
    put('Память/Health_Report_12.md'),
    put('Память/Глубже/Health_Report_1.md'),
    put('Ревью/Подпапка/Другой.md'),
  ]
  const orphans = request('vault.health', {}).issues.filter(({ kind }) => kind === 'orphan')
  assert.deepEqual(new Set(orphans.map(({ note }) => note)), new Set(notMatched))
})

test('health перечитывает linkIgnoreFiles и не теряет реальные Markdown-связи', (t) => {
  const { put, request } = fixture(t)
  const ignored = put('Память/Health_Report_test.md', '[[Нет]]\n[существует](../Цель.md)\n![](нет.png)')
  const checked = put('Память/Глубже/Health_Report_test.md', '[[Нужно найти]]\n[[Цель]]')
  put('Цель.md')
  const config = put('.orca-obsidian.json', '{"health":{"linkIgnoreFiles":["Память/Health_Report_*.md"]}}')
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'broken-link', note: checked, line: 1, target: 'Нужно найти' },
  ])
  writeFileSync(config, '{}')
  const issues = request('vault.health', {}).issues.filter(({ note }) => note === ignored)
  assert.deepEqual(issues.map(({ kind, line }) => [kind, line]), [['broken-link', 1], ['broken-image', 3]])
})

test('health пропускает только указанные значения frontmatter: скаляр и оба вида списка', (t) => {
  const { put, request } = fixture(t)
  const note = put('_Разбор.md', [
    '---', '"source note": "[[Скаляр]]"', 'inline: ["[[Массив]]", "[[Ещё один]]"]', 'related:',
    '  - "[[Список]]"', 'unindented:', '- "[[Список без отступа]]"', 'checked: "[[Проверить YAML]]"', '---',
    'related: [[Проверить тело]]',
  ].join('\r\n'))
  put('.orca-obsidian.json', JSON.stringify({ health: { linkIgnoreFrontmatter: ['source note', 'inline', 'related', 'unindented'] } }))
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'broken-link', note, line: 8, target: 'Проверить YAML' },
    { kind: 'broken-link', note, line: 10, target: 'Проверить тело' },
  ])
})

test('health не считает цели шаблонов битыми ссылками даже без настроек', (t) => {
  const { put, request } = fixture(t)
  const note = put('_Template.md', '[[{{date:YYYY-MM-DD}}]] [[Daily/<% tp.date.now() %>]]\n[Шаблон](./{{date}}.md)\n[[Реально нет]]')
  assert.deepEqual(request('vault.health', {}).issues, [{ kind: 'broken-link', note, line: 3, target: 'Реально нет' }])
})

test('health возвращает понятную ошибку при невалидном JSON', (t) => {
  const { put, request } = fixture(t)
  put('Документ.md')
  put('.orca-obsidian.json', '{"health":')
  assert.throws(() => request('vault.health', {}), { code: 'invalid_params', message: /\.orca-obsidian\.json.*invalid JSON/i })
})

test('health отличает пути и неоднозначные имена, которые не открываются в Orca', (t) => {
  const { put, request } = fixture(t)
  put('Проекты/Команда/Отчёт.md')
  put('Архив/Отчёт.md')
  put('Проекты/План.md')
  put('Память/Краткий.md')
  const note = put('_Проверка.md', [
    '[[Команда/Отчёт#Итоги|псевдоним]]', '[[Проекты/Команда/Отчёт]]',
    '[[Архив/Отчёт.md]]', '[[План]]', '[[Отчёт\\|кратко]]',
    '[[  ././ПАМЯТЬ\\КРАТКИИ\u0306.MD#Глава  ]]', '[[Не существует]]', '[[План.md]]',
  ].join('\n'))
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'orca-link', note, line: 1, target: 'Команда/Отчёт#Итоги' },
    { kind: 'orca-link', note, line: 5, target: 'Отчёт' },
    { kind: 'broken-link', note, line: 7, target: 'Не существует' },
  ])
})

test('health применяет исключения файлов и frontmatter к несовместимым ссылкам Orca', (t) => {
  const { put, request } = fixture(t)
  put('.orca-obsidian.json', JSON.stringify({ health: { linkIgnoreFiles: ['Игнор/**'], linkIgnoreFrontmatter: ['source'] } }))
  put('Проекты/Команда/Документ.md')
  put('Игнор/Шаблон.md', '[[Команда/Документ]]')
  const note = put('_Заметка.md', [
    '---', 'source: ["[[Команда/Документ]]"]', '---',
    '`[[Команда/Документ]]` [[Команда/Документ]] [[{{date:YYYY-MM-DD}}]] ![[нет.png]]',
  ].join('\n'))
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'orca-link', note, line: 4, target: 'Команда/Документ' },
    { kind: 'wiki-image', note, line: 4, target: 'нет.png' },
  ])
})

test('health находит экранированную подпись в таблице, даже если путь полный', (t) => {
  const { put, request } = fixture(t)
  put('Раздел/План.md')
  const table = 'Ссылка | Вид\r\n--- | ---\r\n[[Раздел/План\\|подпись]] | с подписью\r\n[[Раздел/План]] | без подписи\r\n'
  const note = put('_Заметка.md', `${table}\r\n[[Раздел/План\\|подпись]] вне таблицы`)
  put('Игнор/Заметка.md', table)
  put('.orca-obsidian.json', JSON.stringify({ health: { linkIgnoreFiles: ['Игнор/**'] } }))
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'orca-link', note, line: 3, target: 'Раздел/План' },
  ])
})

test('BM25 учитывает редкость слова по всей базе, а не частоту под фильтром', (t) => {
  const { put, request } = fixture(t)
  const rare = put('Отбор/Результат Б.md', 'аудита шкала шкала шкала шкала ёлочка ёлочка ёлочка')
  const common = put('Отбор/Результат А.md', 'аудита аудита аудита аудита шкала шкала шкала ёлочка')
  put('Отбор/Только аудит.md', 'обычный аудит')
  put('Отбор/Только ёлочка.md', 'редкая ёлочка')
  put('Отбор/Спрятано в YAML.md', '---\nsummary: аудит ёлочка\n---\n')
  for (let i = 0; i < 15; i++) put(`Фон/Документ ${i}.md`, 'аудита аудита')
  const matched = request('vault.search', { query: 'ЕЛОЧК аудит', folder: 'Отбор' }).results
  assert.deepEqual(matched.map(({ path }) => path), [rare, common])
  assert.match(matched[0].snippet!, /^аудита.*ёлочка$/)
})

test('поиск предпочитает точную фразу и вставляет её в сниппет, а не раннее слово', (t) => {
  const { put, request } = fixture(t)
  const outOfOrder = put('Первая.md', 'особый случай\nчай зелёный\nнейтральный фон')
  const phrase = put('Вторая.md', 'особый зелёный\nслучай\nпо-настоящему зелёный чай')
  const title = put('Зелёный чай.md', 'итоги')
  const results = request('vault.search', { query: 'зеленый чай' }).results
  assert.deepEqual(results.map(({ path }) => path), [title, phrase, outOfOrder])
  assert.equal(results[0].snippet, null)
  assert.equal(results[1].snippet, 'по-настоящему зелёный чай')
  assert.equal(results[2].snippet, 'чай зелёный')
})

test('совпадение с названием выше любого текста, даже при 60 текстах с частым словом', (t) => {
  const { put, request } = fixture(t)
  for (let i = 0; i < 60; i++) put(`Тексты/Отчёт ${i}.md`, 'аудит '.repeat(20))
  const partial = put('Архив/PAI аудит системы.md', 'итоги')
  const exact = put('Архив/Аудит.md', 'заметка без этого слова в тексте')
  const results = request('vault.search', { query: 'аудит' }).results
  assert.deepEqual(results.slice(0, 2).map(({ path }) => path), [exact, partial])
})

test('health проверяет пустые разделы, включая Setext и конец файла, но игнорирует заголовки в YAML и коде', (t) => {
  const { put, request } = fixture(t)
  const note = put('_Разделы.md', [
    '---', 'title: Пример', '# Скрыто', '---', '# Родитель', '## Ребёнок', 'Есть текст', '',
    'Пустой Setext', '-------------', '', '## С кодом', '```md', '## Не заголовок', '```', '',
    '## Перед соседним ##', ' ', '## Последний',
  ].join('\r\n'))
  put('.orca-obsidian.json', JSON.stringify({ health: { linkIgnoreFiles: ['*.md'] } }))
  assert.deepEqual(request('vault.health', {}).issues, [
    { kind: 'empty-section', note, line: 9, target: 'Пустой Setext' },
    { kind: 'empty-section', note, line: 17, target: 'Перед соседним' },
    { kind: 'empty-section', note, line: 19, target: 'Последний' },
  ])
})

test('emptySectionIgnore убирает пустые разделы только в подходящих заметках', (t) => {
  const { put, request } = fixture(t)
  const daily = put('Ежедневник/2026-12-05.md', '# День\nПлан\n\n## Свободные заметки\n')
  const note = put('База/Статья.md', '# Статья\nТекст\n\n## Пусто\n')
  put('.orca-obsidian.json', JSON.stringify({ health: { emptySectionIgnore: ['Ежедневник/**'] } }))
  const empty = request('vault.health', {}).issues.filter(({ kind }) => kind === 'empty-section')
  assert.deepEqual(empty, [{ kind: 'empty-section', note, line: 4, target: 'Пусто' }])
  assert.ok(daily)
})

test('health проверяет обязательные свойства и обратные ссылки из настроенного индекса', (t) => {
  const { put, request } = fixture(t)
  put('Проекты/_Индекс.md', '[[Проекты/Есть]] [Не wiki](Нет.md)\n`[[Проекты/Нет]]`')
  const good = put('Проекты/Есть.md', '---\ntitle: Идея\nupdated: 2026-01-02\n---\n[[Архив/Проекты]]')
  const bad = put('Проекты/Нет.md', '---\ntitle: "  "\ndate: []\nupdated: null\n---')
  put('Архив/Проекты.md', '[[Проекты/Нет]]')
  put('Проекты/Архив/Не проверять.md', 'Не подпадает')
  put('.orca-obsidian.json', JSON.stringify({ health: {
    linkIgnoreFiles: ['Проекты/**'],
    requiredFrontmatter: [{ files: ['Проекты/**'], ignore: ['Проекты/Архив/**', 'Проекты/_Индекс.md'], fields: ['title', ['date', 'updated']] }],
    indexes: [
      { index: 'Проекты/_Индекс.md', files: ['Проекты/**'], ignore: ['Проекты/Архив/**'] },
      { index: 'Проекты/Нет второго индекса.md', files: ['Проекты/Есть.md'] },
    ],
  } }))
  assert.deepEqual(request('vault.health', {}).issues.filter(({ kind }) => kind === 'missing-property' || kind === 'not-indexed')
    .sort((a, b) => a.note.localeCompare(b.note)), [
      { kind: 'not-indexed', note: good, line: 0, target: 'Проекты/Нет второго индекса.md' },
      { kind: 'missing-property', note: bad, line: 1, target: 'title' },
      { kind: 'missing-property', note: bad, line: 1, target: 'date | updated' },
      { kind: 'not-indexed', note: bad, line: 0, target: 'Проекты/_Индекс.md' },
    ])
})

test('health отклоняет неверные поля правил с путём к настройке', (t) => {
  const { put, request } = fixture(t)
  const scenarios = [
    [{ requiredFrontmatter: [{ files: ['*.md'], fields: [[]] }] }, /requiredFrontmatter\[0\]\.fields/],
    [{ requiredFrontmatter: [{ fields: ['title'] }] }, /requiredFrontmatter\[0\]\.files/],
    [{ indexes: [{ index: '../Индекс.md', files: ['*.md'] }] }, /indexes\[0\]\.index/],
    [{ indexes: [{ index: 'Индекс.md', files: ['*.md'], ignore: [1] }] }, /indexes\[0\]\.ignore/],
  ] as const
  for (const [health, message] of scenarios) {
    put('.orca-obsidian.json', JSON.stringify({ health }))
    assert.throws(() => request('vault.health', {}), { code: 'invalid_params', message })
  }
})
