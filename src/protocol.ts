// Контракт панели и воркера: имена запросов, входы и ответы. Только типы — оба файла
// импортируют их через `import type`. Пути — абсолютные, `root` — корень хранилища.
import type { Entry } from './tree.ts'
import type { GraphData } from './links.ts'

/** Заметка в результатах: name без .md, folder — папка внутри хранилища ('' для корня). */
export type NoteHit = { name: string; path: string; folder: string }
/** Найдено в поиске: snippet — строка вокруг совпадения (≤160 символов) или null при совпадении в имени. */
export type SearchHit = NoteHit & { snippet: string | null }

export type HealthKind = 'broken-image' | 'broken-link' | 'wiki-image' | 'orphan'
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
  /** query пустой допустим, если задан хотя бы один фильтр. Не больше 50 результатов, сначала совпадения в имени. */
  'vault.search': {
    input: { root: string; query: string; folder?: string | null; tag?: string | null; status?: string | null }
    output: { results: SearchHit[] }
  }
  /**
   * focus — путь заметки → локальный граф (depth 1 или 2, до 80 узлов), иначе общий граф
   * (до 150 узлов) по папке верхнего уровня folder (null — вся база). hideHubs убирает служебные
   * хабы: заметки, чьё имя начинается с «_» (индексы), кроме самой focus.
   */
  'vault.graph': {
    input: { root: string; focus?: string | null; depth?: 1 | 2; folder?: string | null; hideHubs?: boolean }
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
}

/** События воркер → панели. */
export type Events = {
  /** Файлы хранилища изменились на диске (debounce ~300 мс). paths — абсолютные пути .md и картинок. */
  'vault.changed': { root: string; paths: string[] }
  'picker.opened': Record<string, never>
}

export type RequestName = keyof Requests
export type Input<K extends RequestName> = Requests[K]['input']
export type Output<K extends RequestName> = Requests[K]['output']
