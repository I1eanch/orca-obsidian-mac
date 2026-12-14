# Obsidian for Orca (Mac)

[**English**](README.md) | [한국어](README.ko.md)

Browse and read your [Obsidian](https://obsidian.md) vaults from the Orca sidebar. Notes are plain Markdown files, so any folder works.

A macOS fork of [vrwolf1004/orca-obsidian](https://github.com/vrwolf1004/orca-obsidian) by vrwolf1004, extended with capture, inbox, daily notes, graph, health checks and git sync. Not affiliated with Obsidian or Orca.

## Screenshots

![Create folders and notes in place](docs/store/screenshot-1.webp)

![Help popup](docs/store/screenshot-2.webp)

![What's new in each version](docs/store/screenshot-4.png)

## Features

- **Layout**: a vault menu at the top (`+` adds a folder, `−` removes it from the list; files are never deleted), then a Notes · Graph · Problems segmented control, then the open note. Header buttons: quick open, capture, inbox, today, help.
- **Live updates**: the worker watches the vault folder; a note changed on disk (by an agent, Orca or sync) refreshes the tree, the open note, links, search and the graph without a reload.
- **Notes**: a Finder-style tree; the selected folder is where *New note* and *New folder* create. Right-click works too. *New note* offers an empty note or a template: notes whose name starts with `_Шаблон` or `Шаблон`, and notes in `Шаблоны`/`Templates` folders. `{{title}}`, `{{date}}`, `{{time}}` and `{{date:YYYY-MM-DD HH:mm}}` are filled in.
- **Move / rename** (note toolbar or right-click): moves a note or image to another folder and rewrites relative `![](…)`/`[](…)` paths in it and in every note that points to it, plus `[[path/links]]`.
- **Reading**: headings, lists, tables, code blocks with highlighting, quotes and Obsidian callouts, images (`![[photo.png|300]]`, `![alt](path)`), `![[Note]]` / `![[Note#Section]]` embeds, `**bold**`, `*italic*`, `` `code` ``, `[text](url)` links, `[[wikilinks]]` (`[[note#section]]` scrolls to the section) and `#tags`. Front matter shows as property chips (tags, status, dates); notes with 3+ headings get a table of contents.
- **Excalidraw drawings** (`*.excalidraw.md` from the Obsidian Excalidraw plugin, compressed or plain JSON): the note shows the drawing in Excalidraw's hand-drawn style instead of its raw data (the data stays in a folded *Drawing text* section); `![[Drawing.excalidraw]]` and `![[Drawing.excalidraw|300]]` embeds draw inline; *Full screen* opens the file in Orca's editor. Editing `.excalidraw.md` in Orca needs Orca's Excalidraw plugin 2.6.0 or later, which also opens plain `.excalidraw` files.
- **Checkboxes**: clicking `- [ ]` writes `- [x]` to the file; if the line changed on disk meanwhile, nothing is written and the note reloads.
- **Links**: every note lists its links, backlinks and links to notes not created yet. Back (⌘[) returns. *Unlinked mentions* lists other notes that name this note in plain text; *Link* turns one mention into `[[full/path|text]]`.
- **Graph**: *This note* with depth 1 or 2; *Whole vault* the 150 most connected notes, filtered by top-level folder; service hubs (names starting with `_`) hidden by default. Wheel zooms, drag pans, ⟲ resets. *Colour* by top-level folder, front matter `type` or `status`, with a legend; clicking a legend item highlights its notes, and an active search highlights its results. *Arrows* show link direction; *Not created* adds dashed nodes for linked notes that do not exist yet. *Full screen* opens the graph in an Orca editor tab (with its own toolbar and a *Highlight* name filter); clicking a node there opens the note in Orca.
- **Search**: every word of the query must appear in the name or text, in any order; a word also matches longer forms (`аудит` finds `аудита`). Notes whose name matches come first, the rest are ranked by BM25 with a bonus for the exact phrase. A snippet shows the match; filters by folder, tag and status. ⌘F jumps here.
- **Quick open** (⌘O / ⌘P): fuzzy search over note names.
- **Capture**: a title and text go to `Входящие/YYYY-MM-DD_slug.md` with `status: необработано` and a line in `_Индекс_входящих.md`, like `capture_to_inbox.py`.
- **Inbox**: the header badge and Orca's status bar show how many `Входящие` notes are `необработано`. The inbox button lists them; *Process with agent* starts the chosen agent (Claude, Codex, OMP…) in the vault's workspace with a prompt to follow `_Гайд_ведения_базы_для_агента.md`, at most 10 notes per pass.
- **Today**: opens `Ежедневник/YYYY-MM-DD.md`, creating a skeleton if it does not exist. The calendar button shows a month with dots on days that have a daily note.
- **Problems**: broken image paths, `![[image]]` embeds Orca cannot show, `[[links]]` to missing notes, `[[links]]` Orca's editor cannot open (a shortened path or a name several notes share; write the full path from the vault root), notes without links, empty sections, and (with the settings below) missing front matter fields and notes an index does not list.
- **Open in Orca** (a tab in Orca's editor) and **Show in Finder** for the open note.
- **Sync with GitHub** (cloud button): branch status (unpushed and new commits, changed files, last commit), *Sync now* (commit, `pull --rebase --autostash`, push; never force-pushes; on a conflict the rebase is cancelled and *Resolve with agent* starts an agent), and *Auto sync*: an Orca automation that runs an agent at the chosen time and days.
- **Languages**: English, Korean, Japanese, German, Spanish, French and Russian. The language follows Orca's browser language; press **F2** to change it.
- **Help**: the `?` button or **⌃H**.
- **Release notes**: see [docs/release-notes.md](docs/release-notes.md).

## Health check settings

Add an optional `.orca-obsidian.json` in the vault root to customize the Problems tab:

```json
{
  "health": {
    "orphanIgnore": ["Plans/**", "*.md"],
    "linkIgnoreFrontmatter": ["related", "source"],
    "linkIgnoreFiles": ["Память/Health_Report_*.md"],
    "requiredFrontmatter": [
      { "files": ["База знаний/**"], "ignore": ["База знаний/**/_*.md"], "fields": ["title", "tags", ["date", "updated"]] }
    ],
    "indexes": [
      { "index": "База знаний/_Поисковый_индекс.md", "files": ["База знаний/**"], "ignore": ["База знаний/**/_*.md"] }
    ]
  }
}
```

- `orphanIgnore` excludes matching notes from the orphan check.
- `emptySectionIgnore` excludes matching notes from the empty section check (for example daily notes with template headings).
- `linkIgnoreFrontmatter` skips wikilinks in the named frontmatter properties, including lists.
- `linkIgnoreFiles` suppresses broken-link and broken-image reports in matching notes without removing valid connections.
- `requiredFrontmatter` lists fields matching notes must have (non-empty); a nested list means any one of them.
- `indexes` lists notes an index note must link to.

Patterns use vault-relative paths with `/`: `*` matches within one segment, `?` matches one character, and a `**` segment matches zero or more segments. A pattern without `/`, such as `*.md`, matches only root files. The plugin rereads the file on each health check and reports invalid JSON.

## Requirements

- Orca 1.4.259 or later
- macOS (this fork); the Windows code paths are kept.
- The Obsidian app is not needed: the plugin reads the vault folder itself. To open notes in Orca, the vault folder must be an Orca project.

Setting up the whole kit on a fresh Mac (vault, this plugin, Orca's Excalidraw plugin and the web clipper fork): [docs/setup-mac.md](docs/setup-mac.md) (in Russian).

## Permissions

This plugin runs its code in a separate Node.js process (`trusted-worker`) with your user account's access. Orca asks you to approve this when you first load it.

What the worker does:

- **Reads** the vault folders you add, and the `.md` notes inside them (up to 1 MB per note).
- **Creates** a folder or a `.md` note only when you choose *New folder* or *New note* (empty or from a template) and confirm the name.
- **Writes** to notes only on your action: *Move* (the file and the links pointing to it), a checkbox click, *Capture* (new inbox note + inbox index line), *Today* (a new daily note skeleton), *Link* on an unlinked mention (one line of the other note).
- **Writes** `.orca-obsidian.orcagraph` (graph tab settings) to the vault root and adds that name to the vault's `.gitignore` when you press *Full screen* on the graph.
- **Watches** the vault folder for changes (`fs.watch`), skipping hidden folders and `node_modules`.
- **Reads** the images the open note embeds, to show them in the panel.
- **Lists** your Orca workspaces (`workspace:read`) and **opens** a note or the graph tab in Orca's editor (`workspace:write`) only when you ask; shows a file in Finder only when you press that button.
- **Starts an agent** (`agent:launch`) in the vault's workspace only when you press *Process with agent* or *Resolve with agent*.
- **Runs git** in the vault folder only when you open the sync dialog (status, `fetch` on *Refresh*) or press *Sync now*.
- **Creates or changes one Orca automation** (`automation:read`, `automation:write`) named *Obsidian sync: <vault>* only when you save *Auto sync*.
- **Updates** its status bar item with the inbox count.
- **Stores** the vault list and the language in the plugin's own storage (`storage:own`).

It does not send data over the network.

## Known limits

- External images and links (`https://…`) are not loaded: plugin panels have no network. They show as text with the address on hover. Numbered-list renumbering is not done.
- Table column alignment is ignored; tables are always left-aligned.
- Syntax highlighting is approximate: it uses keyword lists, not full language grammars.
- Text editing happens in Orca (*Open in Orca*) or your own editor; the panel edits only checkboxes and linked mentions.
- In Orca's editor a `[[link]]` opens with ⌘-click (a plain click in preview). Orca resolves `[[a/b]]` only from the vault root and a bare `[[name]]` only when one note has that name; the Problems tab lists links that break these rules.
- The drawing preview in the panel is read-only; rectangles, ellipses, diamonds, lines, arrows, free drawing, text and embedded images are drawn, frames and embedded links are not.

## Development

See [docs/development.md](docs/development.md). Tests: `npm i` once, then `npm test` (unit tests plus a happy-dom test of the panel).

## Third-party files

- `src/vendor/rough.esm.js` — [Rough.js](https://github.com/rough-stuff/rough) 4.6.6, MIT (`src/vendor/rough-LICENSE`).
- `panel/fonts/Virgil.woff2` — [Virgil](https://github.com/excalidraw/virgil), SIL Open Font License 1.1 (`panel/fonts/Virgil-LICENSE.md`).

## License

MIT. See [LICENSE](LICENSE). The icon uses the Lucide icon set (ISC).

## Support the project

If this project is useful to you, consider buying the developer a coffee.

[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?style=for-the-badge&logo=buymeacoffee&logoColor=white)](https://ko-fi.com/dev_ohyt)
