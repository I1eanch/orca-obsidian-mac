import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { SyncResult, SyncStatus } from './protocol.ts'
import { entryStat, vaultError } from './vault-files.ts'

const LOCAL_TIMEOUT = 10_000
const REMOTE_TIMEOUT = 60_000
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }

function git(cwd: string, args: string[], allowedExit?: number): Promise<string> {
  const timeout = ['fetch', 'pull', 'push'].includes(args[0]) ? REMOTE_TIMEOUT : LOCAL_TIMEOUT
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout, env: GIT_ENV, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (!error || error.code === allowedExit && typeof allowedExit === 'number') resolve(stdout)
      else reject(error)
    })
  })
}

function value(stdout: string): string {
  return stdout.replace(/\r?\n$/, '')
}

async function locate(root: string): Promise<{ cwd: string; gitDir: string }> {
  try {
    const cwd = value(await git(root, ['rev-parse', '--show-toplevel']))
    const gitDir = value(await git(cwd, ['rev-parse', '--absolute-git-dir']))
    return { cwd, gitDir }
  } catch {
    throw vaultError('unavailable', 'Папка не входит в рабочую копию Git или Git недоступен.')
  }
}

function rebasing(gitDir: string): boolean {
  return !!(entryStat(join(gitDir, 'rebase-merge')) || entryStat(join(gitDir, 'rebase-apply')))
}

function busy(gitDir: string): boolean {
  return !!(entryStat(join(gitDir, 'index.lock')) || entryStat(join(gitDir, 'MERGE_HEAD'))) || rebasing(gitDir)
}

function changedCount(porcelain: string): number {
  const fields = porcelain.split('\0')
  let count = 0
  for (let i = 0; i + 1 < fields.length; i++) {
    const state = fields[i].slice(0, 2)
    if (/[RC]/.test(state)) i++
    count++
  }
  return count
}

const commitFormat = '<YYYY-MM-DD HH:mm> (<hostname>)'
function commitMessage(now: Date): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ')
  return `vault: ${local} (${hostname()}) [orca]`
}

export function syncPrompt(root: string): string {
  return [
    `Перейди в корень базы ${JSON.stringify(root)}. Определи корень рабочей копии через git rev-parse --show-toplevel; все Git-операции выполняй там.`,
    'Проверь Git-каталог через git rev-parse --absolute-git-dir. Если есть index.lock, rebase-merge, rebase-apply или MERGE_HEAD, жди до двух минут. Если операция не закончилась, ничего не меняй и сообщи об этом.',
    `Выполни git add -A. Если в индексе есть изменения, создай коммит с сообщением vault: ${commitFormat} [orca-agent] (локальные дата, время и имя компьютера).`,
    'Выполни git pull --rebase --autostash. При конфликте в .md осмысленно объедини обе версии без потери содержимого и сохрани валидный frontmatter. При конфликте бинарных файлов сохрани обе версии; второй копии добавь суффикс и перечисли её в отчёте.',
    'Добавь разрешённые файлы и продолжи rebase. После успешного rebase выполни git push без принудительной отправки.',
    'Не удаляй файлы, не делай reset --hard и не используй force-push. Если не можешь сохранить обе версии или закончить безопасно, остановись и сообщи причину.',
    'В конце кратко отчитайся: что закоммичено, получено и отправлено, какие конфликты разрешены или остались.',
  ].join('\n')
}

export class VaultSync {
  readonly #running = new Set<string>()

  async status(root: string, fetch: boolean): Promise<Omit<SyncStatus, 'automation'>> {
    const { cwd, gitDir } = await locate(root)
    // Параллельный fetch может перезаписать FETCH_HEAD, пока pull использует его.
    if (fetch && !this.#running.has(cwd) && !busy(gitDir)) {
      this.#running.add(cwd)
      try { await git(cwd, ['fetch', '--quiet']) }
      catch { throw vaultError('unavailable', 'Не удалось получить изменения из удалённого репозитория.') }
      finally { this.#running.delete(cwd) }
    }
    const [branch, upstream, worktree, last] = await Promise.all([
      git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 1),
      git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 128),
      git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      git(cwd, ['log', '-1', '--format=%H%x00%s%x00%ct'], 128),
    ])
    const counts = upstream ? (await git(cwd, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).trim().split(/\s+/) : ['0', '0']
    const [hash, subject, timestamp] = last.trimEnd().split('\0')
    return {
      branch: value(branch) || null, upstream: value(upstream) || null,
      ahead: Number(counts[0]), behind: Number(counts[1]), changed: changedCount(worktree),
      busy: this.#running.has(cwd) || busy(gitDir),
      lastCommit: hash ? { hash, subject, at: Number(timestamp) * 1000 } : null,
      fetchedAt: entryStat(join(gitDir, 'FETCH_HEAD'))?.mtimeMs ?? null,
    }
  }

  async run(root: string): Promise<SyncResult> {
    const { cwd, gitDir } = await locate(root)
    const result: SyncResult = { ok: false, committed: false, pulled: 0, pushed: 0, message: '' }
    if (this.#running.has(cwd) || busy(gitDir)) {
      return { ...result, busy: true, message: 'Git занят другой операцией. Повтори синхронизацию позже.' }
    }
    this.#running.add(cwd)
    try {
      const branch = value(await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], 1))
      const upstream = await git(cwd, ['rev-parse', '--verify', '@{u}'], 128)
      if (!branch || !upstream) throw vaultError('unavailable', 'У текущей ветки нет upstream: настрой отслеживаемую ветку перед синхронизацией.')
      const [remote, ref] = value(await git(cwd, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', branch])).split('\0')
      if (!remote || !ref?.startsWith('refs/heads/')) throw vaultError('unavailable', 'Не удалось определить удалённую ветку для отправки.')
      try {
        await git(cwd, ['add', '-A'])
        if (await git(cwd, ['diff', '--cached', '--name-only', '-z'])) {
          await git(cwd, ['commit', '-m', commitMessage(new Date())])
          result.committed = true
        }
      } catch {
        return { ...result, message: 'Не удалось сохранить локальные изменения в коммите.' }
      }
      const before = value(await git(cwd, ['rev-parse', 'HEAD']))
      try {
        await git(cwd, ['pull', '--rebase', '--autostash'])
      } catch {
        const files = (await git(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)
        if (rebasing(gitDir)) {
          try { await git(cwd, ['rebase', '--abort']) }
          catch { return { ...result, conflict: !!files.length, files, message: 'Не удалось отменить rebase. Проверь состояние Git вручную.' } }
        }
        if (files.length) return { ...result, conflict: true, files, message: 'Конфликт синхронизации. Rebase отменён; локальный коммит сохранён.' }
        return { ...result, message: 'Не удалось получить изменения. Локальные коммиты сохранены.' }
      }
      result.pulled = Number(await git(cwd, ['rev-list', '--count', `${before}..@{u}`]))
      const toPush = Number(await git(cwd, ['rev-list', '--count', '@{u}..HEAD']))
      try {
        await git(cwd, ['push', '--', remote, `HEAD:${ref}`])
      } catch {
        return { ...result, message: 'Не удалось отправить изменения. Локальные коммиты сохранены.' }
      }
      result.ok = true
      result.pushed = toPush
      result.message = result.committed || result.pulled || result.pushed
        ? `Синхронизация завершена: получено ${result.pulled}, отправлено ${result.pushed}.`
        : 'База уже синхронизирована.'
      return result
    } finally {
      this.#running.delete(cwd)
    }
  }
}
