import { basename } from 'node:path'
import type { AgentKind, Input, Output, SyncAutomation } from './protocol.ts'
import { vaultError } from './vault-files.ts'
import { syncPrompt } from './vault-sync.ts'

export type AutomationRow = {
  id: string; name: string; agent: string; prompt: string; schedule: string | null; timezone: string; enabled: boolean
  lastRunAt: number | null; nextRunAt: number | null; createdByThisPlugin: boolean
}
type ScheduleFields = { schedule: string; prompt: string; timezone: string; enabled: boolean }
type Refusal = 'cancelled' | 'consent-unavailable' | 'changed'

export type AutomationHost = {
  call(method: 'automation.list', params: Record<string, never>): Promise<{ automations: AutomationRow[]; truncated: boolean }>
  call(method: 'automation.create', params: ScheduleFields & { name: string; agent: AgentKind; workspaceId: string; creationKey: string }): Promise<{ automationId: string }>
  call(method: 'automation.update', params: ScheduleFields & { automationId: string }): Promise<{ updated: boolean; reason?: Refusal }>
  call(method: 'automation.delete', params: { automationId: string }): Promise<{ deleted: boolean; reason?: Refusal }>
}

const AGENTS = {
  claude: true, codex: true, omp: true, hermes: true, gemini: true, opencode: true, cursor: true, copilot: true,
} satisfies Record<AgentKind, true>

export function checkAgent(agent: AgentKind) {
  if (typeof agent !== 'string' || !Object.hasOwn(AGENTS, agent)) throw vaultError('invalid_params', 'Неизвестный агент.')
}

function sortedDays(days: number[]): number[] {
  return [...new Set(days)].sort((a, b) => a - b)
}

export function syncCron(input: Input<'vault.syncSchedule'>): string {
  if (typeof input.enabled !== 'boolean' || typeof input.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time) ||
    !Array.isArray(input.days) || !input.days.length || !Array.from(input.days).every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
    throw vaultError('invalid_params', 'Укажи время HH:MM и хотя бы один день недели от 0 до 6.')
  }
  checkAgent(input.agent)
  const [hour, minute] = input.time.split(':')
  return `${minute} ${hour} * * ${sortedDays(input.days).join(',')}`
}

export function asSyncAutomation(row?: AutomationRow): SyncAutomation | null {
  if (!row?.schedule) return null
  const cron = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+([0-6](?:,[0-6])*)$/.exec(row.schedule.trim())
  if (!cron || Number(cron[1]) > 59 || Number(cron[2]) > 23) return null
  return { id: row.id, agent: row.agent, enabled: row.enabled, time: `${cron[2].padStart(2, '0')}:${cron[1].padStart(2, '0')}`,
    days: sortedDays(cron[3].split(',').map(Number)), nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt }
}

function nameOf(root: string): string {
  return `Obsidian sync: ${basename(root)}`
}

async function find(host: AutomationHost, root: string): Promise<AutomationRow | undefined> {
  const { automations, truncated } = await host.call('automation.list', {})
  const name = nameOf(root)
  const identity = syncPrompt(root).split('\n', 1)[0]
  const owned = automations.filter((row) => row.createdByThisPlugin)
  const selected = owned.find((row) => row.prompt?.split('\n', 1)[0] === identity)
  if (selected) return selected
  const matches = owned.filter((row) => row.name === name)
  const unmarked = matches.filter((row) => !row.prompt?.startsWith('Перейди в корень базы '))
  if (unmarked.length === 1 && matches.length === 1) return unmarked[0]
  if (unmarked.length || truncated) throw vaultError('unavailable', 'Не удалось однозначно найти автоматизацию этой базы.')
}

export async function syncAutomation(host: AutomationHost, root: string): Promise<SyncAutomation | null> {
  return asSyncAutomation(await find(host, root))
}

export async function scheduleSync(host: AutomationHost, root: string, workspaceId: string, input: Input<'vault.syncSchedule'>, schedule: string): Promise<Output<'vault.syncSchedule'>> {
  const prompt = syncPrompt(root)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const settings = { prompt, schedule, timezone, enabled: input.enabled }
  const creationKey = `obsidian-sync:${root}`
  let current = await find(host, root)
  if (current?.agent !== input.agent && (creationKey.length > 128 || /[\x00-\x1F\x7F]/.test(creationKey))) {
    throw vaultError('invalid_params', 'Путь базы слишком длинный или содержит управляющие символы для ключа расписания Orca.')
  }
  const byId = async (id: string) => {
    const { automations } = await host.call('automation.list', {})
    return automations.find((row) => row.id === id && row.createdByThisPlugin)
  }
  const days = sortedDays(input.days).join(',')
  function confirmed(row?: AutomationRow): SyncAutomation | null {
    const result = asSyncAutomation(row)
    return result && result.agent === input.agent && result.enabled === input.enabled &&
      result.time === input.time && result.days.join(',') === days && row?.prompt === prompt && row.timezone === timezone
      ? result : null
  }
  const create = async () => {
    const { automationId } = await host.call('automation.create', { ...settings, name: nameOf(root), agent: input.agent, workspaceId, creationKey })
    return byId(automationId)
  }
  if (!current) {
    current = await create()
    const automation = confirmed(current)
    if (automation) return { automation }
    // Orca может вернуть ранее созданную задачу по creationKey, даже если её переименовали.
    if (!current) throw vaultError('unavailable', 'Не удалось прочитать автоматизацию синхронизации.')
  }
  if (current.agent === input.agent) {
    const { updated, reason } = await host.call('automation.update', { ...settings, automationId: current.id })
    if (!updated && reason) return { automation: asSyncAutomation(current), cancelled: true }
    if (updated) {
      const automation = confirmed(await byId(current.id))
      if (automation) return { automation }
    }
  } else {
    const { deleted, reason } = await host.call('automation.delete', { automationId: current.id })
    if (!deleted && reason) return { automation: asSyncAutomation(current), cancelled: true }
    if (deleted) {
      const automation = confirmed(await create())
      if (automation) return { automation }
    }
  }
  throw vaultError('unavailable', 'Orca не подтвердила запрошенное расписание синхронизации.')
}
