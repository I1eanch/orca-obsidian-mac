# Obsidian for Orca

[**English**](README.md) | [한국어](README.ko.md)

Browse and read your [Obsidian](https://obsidian.md) vaults from the Orca sidebar. Notes are plain Markdown files, so any folder works.

## Screenshots

![Create folders and notes in place](docs/store/screenshot-1.webp)

![Help popup](docs/store/screenshot-2.webp)

![What's new in each version](docs/store/screenshot-4.png)

## Features

- **Layout**: a vault menu at the top (`+` adds a folder, `−` removes it from the list; files are never deleted), then a Notes · Search · Graph · Problems segmented control, then the open note. Header buttons: quick open, capture, today, help.
- **Live updates**: the worker watches the vault folder; a note changed on disk (by an agent, Orca or sync) refreshes the tree, the open note, links, search and the graph without a reload.
- **Notes**: a Finder-style tree; the selected folder is where *New note* and *New folder* create. Right-click works too.
- **Move / rename** (note toolbar or right-click): moves a note or image to another folder and rewrites relative `![](…)`/`[](…)` paths in it and in every note that points to it, plus `[[path/links]]`.
- **Reading**: headings, lists, tables, code blocks with highlighting, quotes and Obsidian callouts, images (`![[photo.png|300]]`, `![alt](path)`), `![[Note]]` / `![[Note#Section]]` embeds, `**bold**`, `*italic*`, `` `code` ``, `[text](url)` links, `[[wikilinks]]` (`[[note#section]]` scrolls to the section) and `#tags`. Front matter shows as property chips (tags, status, dates); notes with 3+ headings get a table of contents.
- **Checkboxes**: clicking `- [ ]` writes `- [x]` to the file; if the line changed on disk meanwhile, nothing is written and the note reloads.
- **Links**: every note lists its links, backlinks and links to notes not created yet. Back (⌘[) returns.
- **Graph**: *This note* with depth 1 or 2; *Whole vault* the 150 most connected notes, filtered by top-level folder; service hubs (names starting with `_`) hidden by default. Wheel zooms, drag pans, ⟲ resets.
- **Search**: names first, then text, with a snippet around the match; filters by folder, tag and status. ⌘F jumps here.
- **Quick open** (⌘O / ⌘P): fuzzy search over note names.
- **Capture**: a title and text go to `Входящие/YYYY-MM-DD_slug.md` with `status: необработано` and a line in `_Индекс_входящих.md`, like `capture_to_inbox.py`.
- **Today**: opens `Ежедневник/YYYY-MM-DD.md`, creating a skeleton if it does not exist.
- **Problems**: broken image paths, `![[image]]` embeds Orca cannot show, `[[links]]` to missing notes, notes without links.
- **Open in Orca** (a tab in Orca's editor) and **Show in Finder** for the open note.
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
    "linkIgnoreFiles": ["Память/Health_Report_*.md"]
  }
}
```

- `orphanIgnore` excludes matching notes from the orphan check.
- `linkIgnoreFrontmatter` skips wikilinks in the named frontmatter properties, including lists.
- `linkIgnoreFiles` suppresses broken-link and broken-image reports in matching notes without removing valid connections.

Patterns use vault-relative paths with `/`: `*` matches within one segment, `?` matches one character, and a `**` segment matches zero or more segments. A pattern without `/`, such as `*.md`, matches only root files. The plugin rereads the file on each health check and reports invalid JSON.

## Requirements

- Orca 1.4.248 or later
- macOS (this fork); the Windows code paths are kept.
- The Obsidian app is not needed: the plugin reads the vault folder itself. To open notes in Orca, the vault folder must be an Orca project.

## Permissions

This plugin runs its code in a separate Node.js process (`trusted-worker`) with your user account's access. Orca asks you to approve this when you first load it.

What the worker does:

- **Reads** the vault folders you add, and the `.md` notes inside them (up to 1 MB per note).
- **Creates** a folder or an empty `.md` note only when you choose *New folder* or *New note* and confirm the name.
- **Writes** to notes only on your action: *Move* (the file and the links pointing to it), a checkbox click, *Capture* (new inbox note + inbox index line), *Today* (a new daily note skeleton).
- **Watches** the vault folder for changes (`fs.watch`), skipping hidden folders and `node_modules`.
- **Reads** the images the open note embeds, to show them in the panel.
- **Lists** your Orca workspaces (`workspace:read`) and **opens** a note in Orca's editor (`workspace:write`) only when you press *Open in Orca*; shows a file in Finder only when you press that button.
- **Stores** the vault list and the language in the plugin's own storage (`storage:own`).

It does not send data over the network.

## Known limits

- External images and links (`https://…`) are not loaded: plugin panels have no network. They show as text with the address on hover. Numbered-list renumbering is not done.
- Table column alignment is ignored; tables are always left-aligned.
- Syntax highlighting is approximate: it uses keyword lists, not full language grammars.
- Text editing happens in Orca (*Open in Orca*) or your own editor; the panel edits only checkboxes.

## Development

See [docs/development.md](docs/development.md). Tests: `npm i` once, then `npm test` (unit tests plus a happy-dom test of the panel).

## License

MIT. See [LICENSE](LICENSE). The icon uses the Lucide icon set (ISC).

## Support the project

If this project is useful to you, consider buying the developer a coffee.

[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?style=for-the-badge&logo=buymeacoffee&logoColor=white)](https://ko-fi.com/dev_ohyt)
