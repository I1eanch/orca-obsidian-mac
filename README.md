# Obsidian for Orca

[**English**](README.md) | [한국어](README.ko.md)

Browse and read your [Obsidian](https://obsidian.md) vaults from the Orca sidebar. Notes are plain Markdown files, so any folder works.

## Screenshots

![Create folders and notes in place](docs/store/screenshot-1.webp)

![Help popup](docs/store/screenshot-2.webp)

![What's new in each version](docs/store/screenshot-4.png)

## Features

- **Layout**: a vault menu at the top (`+` adds a folder, `−` removes it from the list; files are never deleted), then a Notes · Search · Graph segmented control, then the open note.
- **Notes**: a Finder-style tree; the selected folder is where *New note* and *New folder* create. Right-click works too.
- **Reading**: headings, lists, checkboxes, tables, code blocks with highlighting, quotes and Obsidian callouts, images (`![[photo.png|300]]`, `![alt](path)`), `**bold**`, `*italic*`, `` `code` ``, `[text](url)` links, `[[wikilinks]]` and `#tags`. The YAML front matter at the top is hidden.
- **Links**: every note lists its links, backlinks and links to notes not created yet. `[[wikilinks]]` open the linked note; Back (⌘[) returns.
- **Graph**: *This note* shows the open note and its neighbours; *Whole vault* the 150 most connected notes. Hover a node to highlight its links, click it to open the note.
- **Search**: note names first, then note text; clicking a `#tag` searches for it. ⌘F jumps here.
- **Open in Orca** (a tab in Orca's editor) and **Show in Finder** for the open note.
- **Languages**: English, Korean, Japanese, German, Spanish, French and Russian. The language follows Orca's browser language; press **F2** to change it.
- **Help**: the `?` button or **⌃H**.
- **Release notes**: see [docs/release-notes.md](docs/release-notes.md).

## Requirements

- Orca 1.4.248 or later
- macOS (this fork); the Windows code paths are kept.
- The Obsidian app is not needed: the plugin reads the vault folder itself. To open notes in Orca, the vault folder must be an Orca project.

## Permissions

This plugin runs its code in a separate Node.js process (`trusted-worker`) with your user account's access. Orca asks you to approve this when you first load it.

What the worker does:

- **Reads** the vault folders you add, and the `.md` notes inside them (up to 1 MB per note).
- **Creates** a folder or an empty `.md` note only when you choose *New folder* or *New note* and confirm the name.
- **Reads** the images the open note embeds, to show them in the panel.
- **Lists** your Orca workspaces (`workspace:read`) and **opens** a note in Orca's editor (`workspace:write`) only when you press *Open in Orca*; shows a file in Finder only when you press that button.
- **Stores** the vault list and the language in the plugin's own storage (`storage:own`).

It does not send data over the network, and it does not write to the vault except the two actions above.

## Known limits

- External images and links (`https://…`) are not loaded: plugin panels have no network. They show as text with the address on hover. Numbered-list renumbering is not done.
- Table column alignment is ignored; tables are always left-aligned.
- Syntax highlighting is approximate: it uses keyword lists, not full language grammars.
- Notes are read-only in the panel. Edit them in Orca (*Open in Orca*) or your own editor.

## Development

See [docs/development.md](docs/development.md).

## License

MIT. See [LICENSE](LICENSE). The icon uses the Lucide icon set (ISC).

## Support the project

If this project is useful to you, consider buying the developer a coffee.

[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?style=for-the-badge&logo=buymeacoffee&logoColor=white)](https://ko-fi.com/dev_ohyt)
