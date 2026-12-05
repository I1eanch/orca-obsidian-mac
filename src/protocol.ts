// Контракт панели и воркера: имена запросов, входы и ответы. Только типы — оба файла
// импортируют их через `import type`. Пути — абсолютные, `root` — корень хранилища.
import type { Entry } from './tree.ts'
import type { GraphData } from './links.ts'

/** Заметка в результатах: name без .md, folder — папка внутри хранилища ('' для корня). */
export type NoteHit = { name: string; path: string; folder: string }
/** Найдено в поиске: snippet — строка вокруг совпадения (≤160 символов) или null при совпадении в имени. */
export type SearchHit = NoteHit & { snippet: string | null }

/**
 * orca-link — [[…]]-ссылка, которую плагин находит, а редактор Orca нет: путь с «/», которого нет от корня
 * базы (Orca не ищет по суффиксу), или имя без пути, совпадающее у нескольких заметок (Orca: ambiguous).
 *
 * 0.11.0: empty-section — заголовок без содержимого до следующего заголовка того же/высшего уровня или конца
 * (target — текст заголовка); missing-property — нет обязательного поля frontmatter (target — имя поля);
 * not-indexed — заметка подпадает под правило индекса, но индекс на неё не ссылается (target — путь индекса).
 * Правила двух последних — в `.orca-obsidian.json` → health.requiredFrontmatter / health.indexes.
 */
export type HealthKind = 'broken-image' | 'broken-link' | 'wiki-image' | 'orphan' | 'orca-link' | 'empty-section' | 'missing-property' | 'not-indexed'
/** line — номер строки с 1 (0 для orphan), target — текст ссылки как в заметке. */
export type HealthIssue = { kind: HealthKind; note: string; line: number; target: string }

export type Requests = {
  // ── уже были ──
  'vault.list': { input: { root: string; dir?: string }; output: Entry[] }
  'vault.create': { input: { root: string; dir: string; kind: 'folder' | 'note'; name: string }; output: { path: string } }
  'vault.read': { input: { root: string; path: string }; output: { text: string } }
  'vault.links': { input: { root: string; path: string }; output: { outgoing: Entry[]; backlinks: Entry[]; missing: string[] } }
  'vault.findNote': { input: { root: string; name: string }; output: { path: string | null } }
  'vault.image': { input: { root: string; note: string; src: string; wiki: boolean }; output: { path: string | null; size?: number; mime?: string } }
  'vault.imageChunk': { input: { root: string; path: string; offset: number }; output: { data: string; next: number | null } }
  'vault.openInOrca': { input: { root: string; path: string }; output: { ok: true } }
  'vault.reveal': { input: { root: string; path: string }; output: { ok: true } }
  'vault.pickFolder': { input: Record<string, never>; output: { path: string | null } }

  // ── расширены ──
  /**
   * query пустой допустим, если задан хотя бы один фильтр. Не больше 50 результатов.
   * 0.11.0: query делится на слова (ё=е, NFC, без регистра); заметка подходит, если в имени или тексте есть
   * все слова в любом порядке. Порядок — BM25 (k1=1.5, b=0.75) по тексту + бонус за слова в имени и за точную фразу.
   */
  'vault.search': {
    input: { root: string; query: string; folder?: string | null; tag?: string | null; status?: string | null }
    output: { results: SearchHit[] }
  }
  /**
   * focus — путь заметки → локальный граф (depth 1 или 2, до 80 узлов), иначе общий граф
   * (до 150 узлов) по папке верхнего уровня folder (null — вся база). hideHubs убирает служебные
   * хабы: заметки, чьё имя начинается с «_» (индексы), кроме самой focus.
   * 0.11.0: unresolved — добавить узлы несозданных заметок (GraphNode.missing, path '' , group ''),
   * на которые ссылаются показанные заметки (до 60). Рёбра направлены: [откуда, куда].
   */
  'vault.graph': {
    input: { root: string; focus?: string | null; depth?: 1 | 2; folder?: string | null; hideHubs?: boolean; unresolved?: boolean }
    output: GraphData
  }

  // ── новые ──
  /** Нечёткий поиск по именам заметок (подпоследовательность, бонус за начало слова), до 30. */
  'vault.switcher': { input: { root: string; query: string }; output: { results: NoteHit[] } }
  /** Для фильтров поиска и переноса: папки верхнего уровня, все папки (rel), теги без «#», статусы из frontmatter. */
  'vault.facets': { input: { root: string }; output: { topFolders: string[]; folders: string[]; tags: string[]; statuses: string[] } }
  /** Проверка базы. Сироты — заметки без входящих и исходящих ссылок вне «Ежедневник/» и папок, начинающихся с «_». */
  'vault.health': { input: { root: string }; output: { issues: HealthIssue[]; notes: number } }
  /**
   * Перенос/переименование заметки (.md) или картинки. toDir — папка внутри хранилища (rel, '' — корень),
   * name — новое имя с расширением (по умолчанию прежнее). Переписывает относительные ссылки
   * ![](…) и [](…) в самой заметке и во всех, что на неё ссылаются, и [[…]]-ссылки с путём или
   * изменённым именем. Ответ: новый путь и сколько заметок переписано. conflict — цель существует.
   */
  'vault.move': { input: { root: string; from: string; toDir: string; name?: string }; output: { path: string; rewritten: number } }
  /** Запись во «Входящие» как capture_to_inbox.py: Входящие/YYYY-MM-DD_slug.md + строка в _Индекс_входящих.md. */
  'vault.capture': { input: { root: string; title: string; text: string }; output: { path: string } }
  /** Дневник Ежедневник/<date>.md: если нет — создаёт каркас (frontmatter + заголовок). date — YYYY-MM-DD. */
  'vault.daily': { input: { root: string; date: string }; output: { path: string; created: boolean } }
  /**
   * Чекбокс в строке line (с 1). expected — текущий текст строки, как его видела панель;
   * если на диске строка другая — conflict, файл не трогается.
   */
  'vault.toggleTask': { input: { root: string; path: string; line: number; expected: string; checked: boolean }; output: { ok: true } }
  /** Встраивание ![[Заметка]] / ![[Заметка#Раздел]]: текст заметки или только раздела (до следующего заголовка того же или высшего уровня). */
  'vault.embed': { input: { root: string; from: string; target: string }; output: { path: string | null; name: string; text: string } }

  // ── 0.10.0 ──
  /**
   * Граф во вкладке Orca: воркер пишет настройки в `<root>/.orca-obsidian.orcagraph` (JSON GraphTabState,
   * один файл на хранилище), один раз добавляет его имя в `<root>/.gitignore` и открывает файл
   * в редакторе Orca (как vault.openInOrca: workspace.open + editor.open, путь относительно workspace).
   * Файл открывает custom editor плагина (`.orcagraph`). unavailable — нет workspace с базой.
   */
  'vault.graphTab': { input: GraphTabState; output: { ok: true } }
  /** Необработанные во «Входящих»: заметки `Входящие/*.md` (без подпапок, кроме `_…`) со `status: необработано`, новые первыми. */
  'vault.inbox': { input: { root: string }; output: { items: NoteHit[]; count: number } }
  /**
   * Запускает агента (`agent.launch`) в workspace базы с промптом разобрать «Входящие» по
   * `_Гайд_ведения_базы_для_агента.md` (не больше 10 заметок за проход). unavailable — нет workspace.
   */
  'vault.processInbox': { input: { root: string; agent: AgentKind }; output: { terminalId: string } }
  /**
   * Упоминания имени заметки path текстом (без ссылки) в других заметках: целое слово/фраза без учёта
   * регистра и ё/е, вне кода, frontmatter и уже существующих [[…]]/[](…). Имена короче 4 символов не ищутся. До 50.
   */
  'vault.mentions': { input: { root: string; path: string }; output: { mentions: Mention[] } }
  /**
   * Делает упоминание ссылкой: в заметке note строка line (с 1) должна совпадать с expected (иначе conflict),
   * первое вхождение text в ней (вне кода и ссылок) заменяется на `[[<target без .md, путь от корня>|text]]`
   * (`\|` в строке таблицы).
   */
  'vault.linkMention': { input: { root: string; note: string; line: number; expected: string; text: string; target: string }; output: { ok: true } }
  /** Шаблоны: заметки, чьё имя начинается с «_Шаблон» или «Шаблон», и все .md в папках «Шаблоны»/«Templates». */
  'vault.templates': { input: { root: string }; output: { templates: NoteHit[] } }
  /**
   * Новая заметка из шаблона в папке dir (rel, '' — корень) с именем name (.md добавляется).
   * В тексте шаблона подставляются {{title}}, {{date}} (YYYY-MM-DD), {{date:FORMAT}} (YYYY, MM, DD, HH, mm), {{time}}.
   * conflict — файл существует.
   */
  'vault.createFromTemplate': { input: { root: string; dir: string; name: string; template: string }; output: { path: string } }
  /** Дни месяца (YYYY-MM) с дневником `Ежедневник/YYYY-MM-DD.md`, по возрастанию. */
  'vault.dailyMonth': { input: { root: string; month: string }; output: { days: string[] } }

  // ── 0.13.0: синхронизация с GitHub ──
  /**
   * Состояние git базы (root — корень репозитория или папка внутри него; unavailable — не git).
   * fetch: true — сначала `git fetch` (сеть), иначе ahead/behind по последнему fetch.
   * busy — идёт другая операция git (`.git/index.lock`, rebase/merge в процессе).
   * automation — автоматизация Orca, созданная плагином для этой базы, или null.
   */
  'vault.syncStatus': { input: { root: string; fetch?: boolean }; output: SyncStatus }
  /**
   * Ручной синк без агента: add -A → commit (если есть изменения) → pull --rebase --autostash → push.
   * Конфликт: rebase отменяется (`--abort`), ничего не теряется, ok=false, conflict=true, files — конфликтные пути.
   * busy — git занят (например, obsidian-git), ничего не делается. Никогда не делает force-push.
   */
  'vault.syncNow': { input: { root: string }; output: SyncResult }
  /** Запускает агента (agent.launch) в workspace базы разобрать конфликт синка по тем же правилам, что и автоматизация. */
  'vault.syncResolve': { input: { root: string; agent: AgentKind }; output: { terminalId: string } }
  /**
   * Создаёт или меняет автоматизацию Orca «Obsidian sync: <имя базы>» (creationKey `obsidian-sync:<root>`):
   * cron `MM HH * * <days>` в часовом поясе системы, агент agent, workspace базы, промпт синка.
   * enabled=false выключает (не удаляет). cancelled — человек отклонил изменение в Orca.
   */
  'vault.syncSchedule': {
    input: { root: string; enabled: boolean; time: string; days: number[]; agent: AgentKind }
    output: { automation: SyncAutomation | null; cancelled?: boolean }
  }
}

/** time — 'HH:MM'; days — дни недели cron (0 — воскресенье … 6 — суббота), отсортированы, без повторов. */
export type SyncAutomation = {
  id: string; enabled: boolean; time: string; days: number[]; agent: string
  nextRunAt: number | null; lastRunAt: number | null
}
export type SyncStatus = {
  branch: string | null; upstream: string | null
  ahead: number; behind: number; changed: number; busy: boolean
  lastCommit: { hash: string; subject: string; at: number } | null
  /** Время последнего успешного fetch (мс) или null. */
  fetchedAt: number | null
  automation: SyncAutomation | null
}
export type SyncResult = {
  ok: boolean; busy?: boolean; conflict?: boolean; files?: string[]
  committed: boolean; pulled: number; pushed: number; message: string
}

/** События воркер → панели. */
export type Events = {
  /** Файлы хранилища изменились на диске (debounce ~300 мс). paths — абсолютные пути .md и картинок. */
  'vault.changed': { root: string; paths: string[] }
  'picker.opened': Record<string, never>
  /** Число необработанных во «Входящих» изменилось (воркер шлёт после пересборки индекса). */
  'vault.inboxCount': { root: string; count: number }
}

export type AgentKind = 'claude' | 'codex' | 'omp' | 'hermes' | 'gemini' | 'opencode' | 'cursor' | 'copilot'
export type Mention = { note: string; name: string; folder: string; line: number; expected: string; text: string; snippet: string }
/** Настройки вкладки графа = содержимое `.orca-obsidian.orcagraph`. */
export type GraphTabState = {
  root: string
  scope: 'local' | 'global'
  focus?: string | null
  depth?: 1 | 2
  folder?: string | null
  hideHubs?: boolean
  /** Пути заметок для подсветки (результаты поиска в панели). */
  highlight?: string[]
  /** 0.11.0: цвет узлов, стрелки направления, несозданные заметки. */
  colorBy?: GraphColorBy
  arrows?: boolean
  unresolved?: boolean
}
/** Цвет узла: папка верхнего уровня, frontmatter `type` или `status`. */
export type GraphColorBy = 'folder' | 'type' | 'status'

export type RequestName = keyof Requests
export type Input<K extends RequestName> = Requests[K]['input']
export type Output<K extends RequestName> = Requests[K]['output']
