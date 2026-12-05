import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import activate from '../src/worker.ts'
import type { Events, Input, Output, RequestName } from '../src/protocol.ts'

type HostMethod = 'workspace.list' | 'workspace.open' | 'editor.open' | 'agent.launch' | 'statusBar.update'

function fixture(t: TestContext, reply?: (method: HostMethod) => unknown) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-vault-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const handles = new Map<string, (input: never, ctx: { panel: { id: string } }) => unknown>()
  const calls: { method: HostMethod; params: Record<string, unknown> }[] = []
  const changes: Events['vault.inboxCount'][] = []
  activate({
    panels: {
      handle: (name, handler) => handles.set(name, handler),
      post: (event, payload) => { if (event === 'vault.inboxCount') changes.push(payload as Events['vault.inboxCount']) },
    },
    host: { call: (async (method: HostMethod, params: Record<string, unknown>) => {
      calls.push({ method, params })
      return reply?.(method)
    }) as never },
  })
  function put(rel: string, text = '') {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    return path
  }
  function request<K extends RequestName>(name: K, input: Omit<Input<K>, 'root'>, vault = root): Output<K> {
    return handles.get(name)!({ ...input, root: vault } as never, { panel: { id: 'fixture' } }) as Output<K>
  }
  return { root, put, request, calls, changes }
}

const text = (path: string) => readFileSync(path, 'utf8')

test('graphTab сохраняет настройки и открывает файл в ближайшем локальном workspace', async (t) => {
  const file = '.orca-obsidian.orcagraph'
  const { root, request, calls } = fixture(t, (method) => {
    if (method === 'workspace.list') return {
      workspaces: [
        { id: 'far', path: dirname(dirname(root)), hostId: null },
        { id: 'nearest', path: dirname(root), hostId: 'local' },
        { id: 'remote', path: root, hostId: 'remote' },
      ],
    }
    if (method === 'editor.open') assert.match(text(join(root, file)), /"scope"/)
  })
  const first = { scope: 'local', focus: join(root, 'Заметка.md'), depth: 2, hideHubs: true } as const
  assert.deepEqual(await request('vault.graphTab', first), { ok: true })
  assert.equal(text(join(root, '.gitignore')), `${file}\n`)
  assert.deepEqual(JSON.parse(text(join(root, file))), { ...first, root })
  calls.shift() // В activate пустой счётчик скрыт отдельным вызовом.
  assert.deepEqual(calls, [
    { method: 'workspace.list', params: {} },
    { method: 'workspace.open', params: { workspaceId: 'nearest' } },
    { method: 'editor.open', params: { workspaceId: 'nearest', path: join(basename(root), file) } },
  ])
  const second = {
    scope: 'global', highlight: [first.focus], colorBy: 'status', arrows: true, unresolved: true,
  } satisfies Omit<Input<'vault.graphTab'>, 'root'>
  const previous = `other\r\n${file}  \t`
  writeFileSync(join(root, '.gitignore'), previous)
  await request('vault.graphTab', { ...second, unexpected: 'не сохранять' } as typeof second)
  assert.equal(text(join(root, '.gitignore')), previous)
  assert.deepEqual(JSON.parse(text(join(root, file))), { ...second, root })
})

test('graphTab не меняет файлы, если хранилище не входит в workspace', async (t) => {
  const { root, request } = fixture(t, () => ({ workspaces: [] }))
  await assert.rejects(async () => request('vault.graphTab', { scope: 'global' }), { code: 'unavailable' })
  assert.ok(!existsSync(join(root, '.gitignore')) && !existsSync(join(root, '.orca-obsidian.orcagraph')))
})

test('graphTab не пишет настройки с неверными типами или значениями', async (t) => {
  const { root, request } = fixture(t, () => ({ workspaces: [{ id: 'root', path: root, hostId: null }] }))
  for (const fields of [
    { scope: 'all' }, { depth: 3 }, { hideHubs: 1 }, { focus: false }, { folder: [] }, { highlight: 'путь' }, { highlight: [false] },
    { colorBy: 'tag' }, { arrows: 'yes' }, { unresolved: 1 },
  ]) {
    const input = { scope: 'global', ...fields } as Omit<Input<'vault.graphTab'>, 'root'>
    await assert.rejects(async () => request('vault.graphTab', input), { code: 'invalid_params' })
  }
  assert.ok(!existsSync(join(root, '.gitignore')) && !existsSync(join(root, '.orca-obsidian.orcagraph')))
})

test('inbox считает только необработанные заметки и обновляет счётчик при пересборке', (t) => {
  const { root, put, request, calls, changes } = fixture(t, () => { throw new Error('no status bar in this host') })
  const pending = '---\nstatus: "необработано" # комментарий\n---\n'
  const latest = put('Входящие/2026-02-02_new.md', pending)
  const older = put('Входящие/2026-02-01_old.md', pending)
  put('Входящие/2026-03-02_done.md', '---\nstatus: обработано\n---\n')
  put('Входящие/_Индекс.md', pending)
  put('Входящие/Архив/Заметка.md', pending)
  put('Другие/Заметка.md', pending)
  put('Входящие/Только текст.md', '# status: необработано\n')
  mkdirSync(join(root, 'Разобрано'))
  const inbox = request('vault.inbox', {})
  assert.equal(inbox.count, 2)
  assert.deepEqual(inbox.items.map(({ path }) => path), [latest, older])
  request('vault.create', { dir: '', kind: 'note', name: 'Несвязанная' })
  request('vault.inbox', {})
  assert.deepEqual(changes, [{ root, count: 2 }])
  request('vault.move', { from: latest, toDir: 'Разобрано' })
  request('vault.move', { from: older, toDir: 'Разобрано' })
  assert.deepEqual(request('vault.inbox', {}), { items: [], count: 0 })
  assert.deepEqual(changes, [2, 1, 0].map((count) => ({ root, count })))
  const bars = calls.map(({ params }) => params.text)
  assert.ok(bars.includes('Входящие: 1'), 'перенос обновил строку состояния без запроса')
  assert.deepEqual(calls.at(-1), { method: 'statusBar.update', params: { id: 'inbox', text: 'Входящие: 0', visible: false, tone: 'neutral' } })
})

test('строка состояния показывает счётчик запрошенной базы после A → B → A без нового события', (t) => {
  const { root, put, request, calls, changes } = fixture(t)
  const bar = (count?: number) => ({ method: 'statusBar.update', params: {
    id: 'inbox', text: count === undefined ? '' : `Входящие: ${count}`, visible: !!count, tone: count ? 'warning' : 'neutral',
  } })
  assert.deepEqual(calls, [bar()])
  const a = join(root, 'A')
  const b = join(root, 'B')
  mkdirSync(b)
  for (const name of ['Один', 'Два', 'Три']) put(`A/Входящие/${name}.md`, '---\nstatus: необработано\n---\n')
  for (const [vault, count] of [[a, 3], [b, 0], [a, 3]] as const) {
    assert.equal(request('vault.inbox', {}, vault).count, count)
    assert.deepEqual(calls.at(-1), bar(count))
  }
  assert.deepEqual(changes, [{ root: a, count: 3 }, { root: b, count: 0 }])
})

test('processInbox валидирует агента и передаёт русскую задачу с лимитом', async (t) => {
  const { root, request, calls } = fixture(t, (method) => method === 'workspace.list'
    ? { workspaces: [{ id: 'here', path: dirname(root), hostId: null }] }
    : { terminalId: 'inbox-terminal' })
  await assert.rejects(async () => request('vault.processInbox', { agent: 'toString' as never }), { code: 'invalid_params' })
  assert.deepEqual(calls.map(({ method }) => method), ['statusBar.update'])
  assert.deepEqual(await request('vault.processInbox', { agent: 'omp' }), { terminalId: 'inbox-terminal' })
  assert.deepEqual(calls.map(({ method }) => method), ['statusBar.update', 'workspace.list', 'agent.launch'])
  const { workspaceId, agent, prompt } = calls[2].params
  assert.equal(workspaceId, 'here')
  assert.equal(agent, 'omp')
  for (const part of [basename(root), '_Гайд_ведения_базы_для_агента.md', 'AGENTS.md', 'не больше 10 заметок',
    'Входящие/_Индекс_входящих.md', 'База знаний/_Поисковый_индекс.md', 'картинки в формате из гайда', 'коротко отчитайся']) {
    assert.ok(String(prompt).includes(part), part)
  }
})

test('mentions ищет целую фразу с ё/е и NFC вне ссылок, кода и frontmatter', (t) => {
  const { put, request } = fixture(t)
  const path = put('Проекты/Зелёный чай.md', 'Зелёный чай')
  const short = put('Чай.md')
  const expected = `${'до '.repeat(80)}(ЗЕЛЕ\u0308НЫЙ ЧАИ\u0306) ${'после '.repeat(80)}`
  const note = put('Архив/Заметка.md', [
    '---', 'title: зеленый чай', '---', 'незеленый чай и зеленый чайничек',
    '`Зелёный чай` [[Другая|зелёный чай]] [зеленый чай](Другой.md)',
    '```md', 'зеленый чай', '```', expected, 'Ещё «зеленый чай».',
  ].join('\r\n'))
  put('Уже wiki.md', 'Зелёный чай\n[[Проекты/Зелёный чай]]')
  put('Уже markdown.md', 'зеленый чай\n[читайте](Проекты/Зелёный%20чай.md#Тема)')
  const { mentions } = request('vault.mentions', { path })
  assert.deepEqual(mentions.map(({ snippet, ...row }) => row), [
    { note, name: 'Заметка', folder: 'Архив', line: 9, expected, text: 'ЗЕЛЕ\u0308НЫЙ ЧАИ\u0306' },
    { note, name: 'Заметка', folder: 'Архив', line: 10, expected: 'Ещё «зеленый чай».', text: 'зеленый чай' },
  ])
  assert.ok(mentions[0].snippet.length <= 160 && mentions[0].snippet.includes(mentions[0].text))
  assert.deepEqual(request('vault.mentions', { path: short }).mentions, [])
})

test('mentions и linkMention не принимают служебный синтаксис за обычный текст', (t) => {
  const { put, request } = fixture(t)
  const target = put('Widget.md')
  const rows = [
    'https://example.org/Widget', 'www.widget.org', '<https://example.org/Widget>', '<span title="Widget > test">текст</span>',
    '#Widget', 'Widget@example.org', 'сноска[^Widget]', '[^1]: текст Widget', '[x]: https://widget.org',
    '%% Widget', 'Widget %%', '$Widget$', '$$ Widget', 'Widget $$',
  ]
  const note = put('Заметка.md', rows.join('\r\n'))
  assert.deepEqual(request('vault.mentions', { path: target }).mentions, [])
  for (const [i, expected] of rows.entries()) {
    const value = /widget/.exec(expected)?.[0] ?? 'Widget'
    assert.throws(() => request('vault.linkMention', { note, target, line: i + 1, expected, text: value }), { code: 'conflict' })
  }
  assert.equal(text(note), rows.join('\r\n'))
})

test('linkMention меняет только первое свободное вхождение в таблице и не добавляет подпись', (t) => {
  const { put, request } = fixture(t)
  const target = put('Раздел/Кофейный напиток.md')
  const expected = '`кофейный напиток` и кофейный напиток | второй кофейный напиток'
  const note = put('Заметка.md', `Название | Детали\r\n--- | ---\r\n${expected}\r\n`)
  request('vault.mentions', { path: target })
  const params = { note, line: 3, expected, text: 'кофейный напиток', target }
  assert.deepEqual(request('vault.linkMention', params), { ok: true })
  assert.ok(text(note).endsWith('`кофейный напиток` и [[Раздел/Кофейный напиток]] | второй кофейный напиток\r\n'))
  assert.deepEqual(request('vault.mentions', { path: target }).mentions, [])
  assert.throws(() => request('vault.linkMention', params), { code: 'conflict' })
})

test('linkMention сверяет строку с диском, даже если упоминание осталось', (t) => {
  const { put, request } = fixture(t)
  const target = put('Зимний сад.md')
  const note = put('Ссылка.md', 'Старый текст: Зимний сад.\r\n')
  const [mention] = request('vault.mentions', { path: target }).mentions
  const changed = 'Новый текст: Зимний сад.\r\n'
  writeFileSync(note, changed)
  assert.throws(() => request('vault.linkMention', { note, target, line: mention.line, expected: mention.expected, text: mention.text }), { code: 'conflict' })
  assert.equal(text(note), changed)
})

test('linkMention валидирует цель и текст, а pipe в подписи сохраняет как литерал', (t) => {
  const { put, request } = fixture(t)
  const expected = 'Кофе | чай'
  const note = put('Источник.md', expected)
  const target = put('Раздел/Напитки.md')
  const badTarget = put('Раздел/Напитки#глава.md')
  const attachment = put('Картинка.png')
  const params = { note, line: 1, expected, text: expected, target }
  for (const patch of [{ target: badTarget }, { target: attachment }, { text: ' ' }, { text: 'Кофе]]' }]) {
    assert.throws(() => request('vault.linkMention', { ...params, ...patch }), { code: 'invalid_params' })
  }
  assert.equal(text(note), expected)
  assert.deepEqual(request('vault.linkMention', params), { ok: true })
  assert.equal(text(note), '[[Раздел/Напитки|Кофе \\| чай]]')
})

test('templates выбирает русские и английские шаблоны и подставляет локальные дату и время', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 1, 3, 9, 5, 7) })
  const { root, put, request } = fixture(t)
  const locals = [
    put('Проекты/_Шаблон отчёта.md'), put('Проекты/Шаблон встречи.md'), put('Проекты/Шаблоны/Встреча.md'),
  ]
  const template = put('Templates/Другое/Пример.md', '{{title}} | {{date}} | {{date:DD/MM/YYYY HH:mm}} | {{time}} | {{unknown}} | {{date:dddd, MMMM ss}} | {{date:DD Qo}}')
  const regular = put('Обычная.md')
  assert.deepEqual(new Set(request('vault.templates', {}).templates.map(({ path }) => path)), new Set([...locals, template]))
  const created = request('vault.createFromTemplate', { dir: 'Проекты', name: ' Отчёт.md ', template })
  assert.equal(created.path, join(root, 'Проекты', 'Отчёт.md'))
  assert.equal(text(created.path), 'Отчёт | 2026-02-03 | 03/02/2026 09:05 | 09:05 | {{unknown}} | вторник, февраль 07 | {{date:DD Qo}}')
  assert.throws(() => request('vault.createFromTemplate', { dir: 'Проекты', name: 'Отчёт', template }), { code: 'conflict' })
  assert.throws(() => request('vault.createFromTemplate', { dir: '', name: '.Нельзя', template }), { code: 'invalid_params' })
  assert.throws(() => request('vault.createFromTemplate', { dir: root, name: 'Абсолютный', template }), { code: 'invalid_params' })
  assert.throws(() => request('vault.createFromTemplate', { dir: '', name: 'Не шаблон', template: regular }), { code: 'invalid_params' })
})

test('dailyMonth возвращает существующие календарные даты месяца без подпапок', (t) => {
  const { put, request } = fixture(t)
  put('Ежедневник/2024-02-29.md')
  put('Ежедневник/2024-02-01.md')
  put('Ежедневник/2024-02-30.md')
  put('Ежедневник/2024-03-03.md')
  put('Ежедневник/2024-02-05.черновик.md')
  put('Ежедневник/Архив/2024-02-07.md')
  assert.deepEqual(request('vault.dailyMonth', { month: '2024-02' }), { days: ['2024-02-01', '2024-02-29'] })
  request('vault.daily', { date: '2024-02-03' })
  assert.deepEqual(request('vault.dailyMonth', { month: '2024-02' }), { days: ['2024-02-01', '2024-02-03', '2024-02-29'] })
  assert.deepEqual(request('vault.dailyMonth', { month: '2024-01' }), { days: [] })
  assert.throws(() => request('vault.dailyMonth', { month: '2024-13' }), { code: 'invalid_params' })
})
