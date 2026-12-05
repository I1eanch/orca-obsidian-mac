import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import activate from '../src/worker.ts'
import type { AgentKind, Input, Output } from '../src/protocol.ts'
import type { AutomationRow } from '../src/sync-automation.ts'

type SyncRequest = 'vault.syncStatus' | 'vault.syncNow' | 'vault.syncResolve' | 'vault.syncSchedule'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function worker(t: TestContext, reply?: (method: string, params: Record<string, unknown>) => unknown) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orca-sync-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const handlers = new Map<string, (input: never, ctx: { panel: { id: string } }) => unknown>()
  activate({
    panels: { handle: (name, handler) => handlers.set(name, handler), post() {} },
    host: { call: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'statusBar.update') return
      if (reply) return reply(method, params)
      if (method === 'automation.list') return { automations: [], truncated: false }
      throw new Error(`unexpected host call: ${method}`)
    }) as never },
  })
  const request = async <K extends SyncRequest>(method: K, input: Input<K>): Promise<Output<K>> =>
    await handlers.get(method)!(input as never, { panel: { id: 'fixture' } }) as Output<K>
  return { home, request }
}

function configure(repo: string) {
  git(repo, 'config', 'user.name', 'Orca Test')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks-disabled'))
}

function repositories(t: TestContext) {
  const { home, request } = worker(t)
  const remote = join(home, 'remote.git')
  git(home, 'init', '--quiet', '--bare', '--initial-branch=main', '--template=', remote)
  const local = join(home, 'notes')
  git(home, 'clone', '--quiet', '--template=', remote, local)
  configure(local)
  const tracked = join(local, 'Заметка.md')
  writeFileSync(tracked, 'Исходный текст\n')
  writeFileSync(join(local, '.gitignore'), '.ignored\n')
  git(local, 'add', '-A')
  git(local, 'commit', '-qm', 'Начальное состояние')
  git(local, 'push', '-qu', 'origin', 'main')
  const sibling = join(home, 'sibling')
  git(home, 'clone', '--quiet', '--template=', remote, sibling)
  configure(sibling)
  const addCommit = (repo: string, path: string, contents: string, subject: string) => {
    writeFileSync(join(repo, path), contents)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', subject)
  }
  return { home, request, local, remote, sibling, tracked, addCommit }
}

test('syncStatus читает ahead/behind, игнорирует служебные файлы и обновляет fetchedAt', async (t) => {
  const { request, local, sibling, tracked, addCommit } = repositories(t)
  addCommit(local, 'Локальная.md', 'локальный коммит', 'Только локально')
  addCommit(sibling, 'Удалённая.md', 'удалённый коммит', 'Только удалённо')
  git(sibling, 'push', '-q')
  git(local, 'mv', basename(tracked), 'Переименована.md')
  writeFileSync(join(local, '.ignored'), 'не учитывать')
  const root = join(local, 'Подпапка')
  mkdirSync(root)
  writeFileSync(join(root, 'Новая.md'), 'ещё не отслеживается')
  const stale = await request('vault.syncStatus', { root })
  assert.deepEqual([stale.branch, stale.upstream, stale.ahead, stale.behind, stale.changed], ['main', 'origin/main', 1, 0, 2])
  const fetched = await request('vault.syncStatus', { root, fetch: true })
  assert.deepEqual([fetched.ahead, fetched.behind, fetched.busy, fetched.automation], [1, 1, false, null])
  assert.ok(fetched.fetchedAt && fetched.fetchedAt <= Date.now())
  assert.deepEqual(fetched.lastCommit, { hash: git(local, 'rev-parse', 'HEAD'), subject: 'Только локально', at: Number(git(local, 'log', '-1', '--format=%ct')) * 1000 })
  writeFileSync(join(local, '.git', 'index.lock'), '')
  assert.equal((await request('vault.syncStatus', { root })).busy, true)
})

test('syncNow коммитит локальные изменения, получает и отправляет по одному коммиту', async (t) => {
  const { request, local, remote, sibling, addCommit } = repositories(t)
  addCommit(sibling, 'Пришло.md', 'с другой машины', 'Удалённый коммит')
  git(sibling, 'push', '-q')
  writeFileSync(join(local, 'Уходит.md'), 'невыровненные изменения')
  const result = await request('vault.syncNow', { root: local })
  assert.deepEqual([result.ok, result.committed, result.pulled, result.pushed], [true, true, 1, 1])
  assert.match(git(local, 'log', '-1', '--format=%s'), /^vault: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(.+\) \[orca\]$/)
  assert.equal(git(remote, 'show', 'main:Уходит.md'), 'невыровненные изменения')
  assert.equal(readFileSync(join(local, 'Пришло.md'), 'utf8'), 'с другой машины')
  const head = git(local, 'rev-parse', 'HEAD')
  const quiet = await request('vault.syncNow', { root: local })
  assert.deepEqual([quiet.ok, quiet.committed, quiet.pulled, quiet.pushed], [true, false, 0, 0])
  assert.equal(git(local, 'rev-parse', 'HEAD'), head)
})

test('syncNow при конфликте отменяет rebase и сохраняет локальные файлы и удалённую версию', async (t) => {
  const { request, local, remote, sibling, tracked, addCommit } = repositories(t)
  addCommit(sibling, basename(tracked), 'Удалённый вариант\n', 'Конфликтующий коммит')
  git(sibling, 'push', '-q')
  writeFileSync(tracked, 'Локальный вариант\n')
  writeFileSync(join(local, 'Сохранённая.md'), 'не потерять')
  const result = await request('vault.syncNow', { root: local })
  assert.deepEqual([result.ok, result.committed, result.conflict, result.files], [false, true, true, [basename(tracked)]])
  assert.equal(readFileSync(tracked, 'utf8'), 'Локальный вариант\n')
  assert.equal(readFileSync(join(local, 'Сохранённая.md'), 'utf8'), 'не потерять')
  assert.equal(git(remote, 'show', `main:${basename(tracked)}`), 'Удалённый вариант')
  assert.equal(git(local, 'status', '--porcelain'), '')
  assert.equal((await request('vault.syncStatus', { root: local })).busy, false)
})

test('syncNow не меняет индекс при index.lock, rebase и отсутствии upstream', async (t) => {
  const { request, local, home } = repositories(t)
  const fresh = join(local, 'Черновик.md')
  writeFileSync(fresh, 'текст')
  const head = git(local, 'rev-parse', 'HEAD')
  for (const marker of ['index.lock', 'MERGE_HEAD', 'rebase-merge', 'rebase-apply']) {
    const path = join(local, '.git', marker)
    if (marker.startsWith('rebase-')) mkdirSync(path)
    else writeFileSync(path, marker === 'MERGE_HEAD' ? head : '')
    const result = await request('vault.syncNow', { root: local })
    assert.deepEqual([result.ok, result.busy, result.committed], [false, true, false])
    rmSync(path, { recursive: true })
  }
  git(local, 'branch', '--unset-upstream')
  await assert.rejects(request('vault.syncNow', { root: local }), { code: 'unavailable', message: /upstream/ })
  assert.equal(git(local, '-c', 'core.quotePath=false', 'status', '--porcelain'), '?? Черновик.md')
  assert.equal(git(local, 'rev-parse', 'HEAD'), head)
  await assert.rejects(request('vault.syncStatus', { root: home }), { code: 'unavailable' })
})

test('syncStatus не переписывает FETCH_HEAD во время занятого Git', async (t) => {
  const { request, local, sibling, addCommit } = repositories(t)
  addCommit(sibling, 'Новое.md', 'новое', 'Удалённый коммит')
  git(sibling, 'push', '-q')
  writeFileSync(join(local, '.git', 'index.lock'), '')
  const status = await request('vault.syncStatus', { root: local, fetch: true })
  assert.equal(status.busy, true)
  assert.equal(status.behind, 0)
})

test('syncNow ставит один мьютекс для подпапок одной рабочей копии', async (t) => {
  const { request, local, remote } = repositories(t)
  const nested = join(local, 'Вложенная')
  mkdirSync(nested)
  writeFileSync(join(nested, 'Замер.md'), 'новая заметка')
  const results = await Promise.all([local, nested].map((root) => request('vault.syncNow', { root })))
  assert.equal(results.filter(({ busy }) => busy).length, 1)
  assert.equal(results.filter(({ ok, committed }) => ok && committed).length, 1)
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '2')
})

test('syncNow отделяет недоступный удалённый репозиторий от конфликта', async (t) => {
  const { request, local, home, tracked } = repositories(t)
  git(local, 'remote', 'set-url', 'origin', join(home, 'отсутствует.git'))
  writeFileSync(tracked, 'Сохранить локально\n')
  const result = await request('vault.syncNow', { root: local })
  assert.equal(result.ok, false)
  assert.equal(result.committed, true)
  assert.equal(result.conflict, undefined)
  assert.equal(git(local, 'show', `HEAD:${basename(tracked)}`), 'Сохранить локально')
})

function automations(t: TestContext) {
  const rows: (AutomationRow & { creationKey?: string })[] = [{
    id: 'foreign', name: '', agent: 'omp', prompt: '', timezone: 'UTC', enabled: true, schedule: '05 09 * * 6',
    lastRunAt: null, nextRunAt: 10, createdByThisPlugin: false,
  }]
  const actions: { method: string; params: Record<string, unknown> }[] = []
  let cancelled = false
  let created = 0
  const { home: root, request } = worker(t, (method, params) => {
    actions.push({ method, params })
    if (method === 'workspace.list') return { workspaces: [{ id: 'workspace', path: root, hostId: null }] }
    if (method === 'automation.list') return { automations: rows, truncated: false }
    if (method === 'automation.create') {
      const prior = rows.find((row) => row.creationKey === params.creationKey)
      if (prior) return { automationId: prior.id }
      const id = `schedule-${++created}`
      rows.push({ ...params, id, createdByThisPlugin: true, lastRunAt: null, nextRunAt: params.enabled ? 123 : null } as AutomationRow)
      return { automationId: id }
    }
    if (method === 'automation.update') {
      const row = rows.find(({ id }) => id === params.automationId)!
      if (cancelled) return { updated: false, reason: 'cancelled' }
      Object.assign(row, params, { nextRunAt: params.enabled ? 456 : null })
      return { updated: true }
    }
    if (method === 'automation.delete') {
      if (cancelled) return { deleted: false, reason: 'cancelled' }
      rows.splice(rows.findIndex(({ id }) => id === params.automationId), 1)
      return { deleted: true }
    }
    if (method === 'agent.launch') return { terminalId: 'terminal' }
    throw new Error(`unexpected host call: ${method}`)
  })
  rows[0].name = `Obsidian sync: ${basename(root)}`
  return { root, request, rows, actions, cancel: (mode: boolean) => { cancelled = mode } }
}

test('syncSchedule строит cron, меняет расписание и оставляет чужую автоматизацию', async (t) => {
  const { root, request, rows, actions } = automations(t)
  const input = { root, enabled: true, time: '09:05', days: [4, 1, 4], agent: 'omp' } as const
  const create = await request('vault.syncSchedule', { ...input, days: [...input.days] })
  assert.deepEqual(create.automation, { id: 'schedule-1', enabled: true, time: '09:05', days: [1, 4], agent: 'omp', nextRunAt: 123, lastRunAt: null })
  const params = actions.find(({ method }) => method === 'automation.create')!.params
  assert.equal(params.creationKey, `obsidian-sync:${root}`)
  assert.equal(params.name, `Obsidian sync: ${basename(root)}`)
  assert.equal(params.schedule, '05 09 * * 1,4')
  assert.equal(params.workspaceId, 'workspace')
  assert.equal(params.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone)
  const update = await request('vault.syncSchedule', { ...input, enabled: false, time: '18:45', days: [0, 6] })
  assert.deepEqual(update.automation, { id: 'schedule-1', enabled: false, time: '18:45', days: [0, 6], agent: 'omp', nextRunAt: null, lastRunAt: null })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, 'foreign')
  assert.ok(actions.some(({ method, params }) => method === 'automation.update' && params.automationId === 'schedule-1' && !('agent' in params)))
})

test('syncSchedule сохраняет расписание при отмене и меняет агента через delete + create', async (t) => {
  const { root, request, actions, cancel } = automations(t)
  const input = { root, enabled: true, time: '08:00', days: [0], agent: 'omp' } as const
  const before = await request('vault.syncSchedule', { ...input, days: [...input.days] })
  cancel(true)
  assert.deepEqual(await request('vault.syncSchedule', { ...input, time: '18:00', days: [6] }), { ...before, cancelled: true })
  assert.deepEqual(await request('vault.syncSchedule', { ...input, days: [3], agent: 'codex' }), { ...before, cancelled: true })
  cancel(false)
  actions.length = 0
  const changed = await request('vault.syncSchedule', { ...input, days: [3], agent: 'codex' })
  assert.equal(changed.automation?.agent, 'codex')
  assert.equal(changed.automation?.id, 'schedule-2')
  assert.deepEqual(actions.map(({ method }) => method), ['workspace.list', 'automation.list', 'automation.delete', 'automation.create', 'automation.list'])
})

test('syncResolve и автоматизация получают один безопасный промпт; неверный ввод не обращается к host', async (t) => {
  const { root, request, actions } = automations(t)
  const input = { root, enabled: true, time: '08:00', days: [1], agent: 'omp' as const }
  for (const change of [{ time: '9:00' }, { time: '23:60' }, { days: [] }, { days: [7] }, { agent: 'unknown' as AgentKind }]) {
    await assert.rejects(request('vault.syncSchedule', { ...input, ...change }), { code: 'invalid_params' })
  }
  await assert.rejects(request('vault.syncResolve', { root, agent: 'unknown' as AgentKind }), { code: 'invalid_params' })
  assert.deepEqual(actions, [])
  await request('vault.syncSchedule', input)
  assert.deepEqual(await request('vault.syncResolve', { root, agent: 'omp' }), { terminalId: 'terminal' })
  const launch = actions.find(({ method }) => method === 'agent.launch')!.params
  assert.equal(launch.agent, 'omp')
  assert.equal(launch.workspaceId, 'workspace')
  assert.equal(launch.prompt, actions.find(({ method }) => method === 'automation.create')!.params.prompt)
  for (const cue of ['двух минут', '[orca-agent]', 'git pull --rebase --autostash', 'frontmatter', 'суффикс', 'не используй force-push']) {
    assert.ok(String(launch.prompt).includes(cue), cue)
  }
})

test('syncSchedule не меняет автоматизацию другой базы с таким же именем папки', async (t) => {
  const { root, request, rows } = automations(t)
  const first = join(root, 'A', 'Vault')
  const second = join(root, 'B', 'Vault')
  mkdirSync(first, { recursive: true })
  mkdirSync(second, { recursive: true })
  const input = { enabled: true, time: '08:00', days: [1], agent: 'omp' } as const
  const a = await request('vault.syncSchedule', { ...input, days: [1], root: first })
  const b = await request('vault.syncSchedule', { ...input, days: [2], root: second })
  assert.notEqual(a.automation?.id, b.automation?.id)
  await request('vault.syncSchedule', { ...input, days: [3], root: first })
  assert.equal(rows.find(({ id }) => id === a.automation?.id)?.schedule, '00 08 * * 3')
  assert.equal(rows.find(({ id }) => id === b.automation?.id)?.schedule, '00 08 * * 2')
})

test('syncSchedule сверяет результат идемпотентного create после внешнего переименования', async (t) => {
  const { root, request, rows } = automations(t)
  const input = { root, enabled: true, time: '08:00', days: [1], agent: 'omp' } as const
  const first = await request('vault.syncSchedule', { ...input, days: [1] })
  const renamed = rows.find(({ id }) => id === first.automation?.id)!
  renamed.name = 'Моё расписание'
  renamed.prompt = 'Изменено в Orca'
  const second = await request('vault.syncSchedule', { ...input, enabled: false, time: '09:25', days: [4] })
  assert.deepEqual(second.automation, { id: renamed.id, enabled: false, agent: 'omp', time: '09:25', days: [4], lastRunAt: null, nextRunAt: null })
  assert.equal(renamed.name, 'Моё расписание')
  renamed.prompt = 'Изменено ещё раз'
  const third = await request('vault.syncSchedule', { ...input, days: [5], agent: 'claude' })
  assert.equal(third.automation?.agent, 'claude')
  assert.notEqual(third.automation?.id, renamed.id)
  assert.equal(rows.filter(({ createdByThisPlugin }) => createdByThisPlugin).length, 1)
})
