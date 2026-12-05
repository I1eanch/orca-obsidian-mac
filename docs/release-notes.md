# Release notes

## 0.15.0

- The view-only drawing tab is gone: *Full screen* opens `.excalidraw.md` in Orca's editor, so an Excalidraw editor plugin that supports the format can edit it. The panel still draws drawings and embeds.

## 0.14.1

- The drawing tab opens only `.excalidraw.md`; `.excalidraw` files go back to Orca's Excalidraw plugin, which can edit them.

## 0.14.0

- Excalidraw drawings: `*.excalidraw.md` notes and `![[….excalidraw]]` embeds are drawn in the hand-drawn style (Rough.js, Virgil font); an Orca editor tab for `.excalidraw.md` / `.excalidraw` shows them full screen, view only.

## 0.13.0

- Sync with GitHub: status, *Sync now* without an agent, *Resolve with agent* on conflicts, and *Auto sync* as an Orca automation with a time, weekdays and agent. Needs `automation:read` and `automation:write` and Orca 1.4.259.

## 0.12.0

- Graph looks nicer: shaded nodes with a soft glow, curved edges in the colour of their source group, readable labels with a halo, larger hubs.
- Motion: nodes fade in, the wheel and reset zoom smoothly, clicking a node glides to it before opening the note; reduced motion is respected.
- Hover highlights a node's neighbours and links more strongly.

## 0.11.0

- Graph: colour by folder, front matter `type` or `status`; link direction arrows; dashed nodes for notes that are linked but not created. The graph tab has the same switches.
- Search: all words in any order, word-start matching, BM25 ranking; notes whose name matches stay on top. Snippets highlight every word.
- Problems: empty sections; missing front matter fields and notes missing from an index, configured in `.orca-obsidian.json`.

## 0.10.0

- Graph in an Orca editor tab: *Full screen* writes `.orca-obsidian.orcagraph` (git-ignored) to the vault root and opens it with the plugin's graph editor. Clicking a node opens the note in Orca.
- Graph legend by top-level folder (click to highlight a folder); search results are highlighted on the graph.
- Inbox: count in the header and in Orca's status bar, a list, and *Process with agent*, which starts an agent in the vault's workspace. Needs `agent:launch`.
- Unlinked mentions under backlinks, with *Link*, which writes `[[full/path|text]]`.
- New note from a template; a month calendar for daily notes.
- Problems: `[[links]]` Orca's editor cannot open (shortened paths, names several notes share).

## 0.9.0

- Live updates: the worker watches the vault and updates its index per changed file; the panel refreshes the tree, open note, links, search, graph and Problems.
- Move / rename a note or image with link rewriting (relative paths in the note and in notes pointing to it, `[[path]]` links).
- Problems tab: broken image paths, `![[image]]` embeds, broken `[[links]]`, notes without links.
- Capture to Inbox, Today (daily note), quick open ⌘O / ⌘P.
- Search snippets with highlighting; filters by folder, tag and status.
- Clickable checkboxes, `![[Note]]` / `![[Note#Section]]` embeds, `[[note#section]]` scrolling, front matter chips, table of contents.
- Graph: depth 2, folder filter, hidden service hubs, wheel zoom, drag pan, reset.
- `node_modules` folders are no longer part of the vault index.
- Tests: a happy-dom test of the panel next to the unit tests.

## 0.8.0

- Images in notes: `![[photo.png]]`, `![[photo.png|300]]` and `![alt](path)` are shown, found the way Obsidian finds them (next to the note, from the vault root, then by file name anywhere in the vault). Large images arrive in parts.
- *Open in Orca* replaces *Open in Obsidian*: the note opens in an Orca editor tab of the workspace that holds the vault. Needs `workspace:read` and `workspace:write`.
- The Obsidian app is no longer used: no install check, no `obsidian://` links.

## 0.7.0

- macOS: the folder picker, the Obsidian install check, *Open in Obsidian* and the new *Show in Finder* work on a Mac.
- New layout: a vault menu with `+`/`−`, a Notes · Search · Graph segmented control, and the note below in normal page flow instead of panels sliding over the graph.
- Graph: force-directed layout; *This note* shows the open note and its neighbours, *Whole vault* the 150 most connected notes. Labels for the main nodes, the rest on hover; hovering highlights a node's links.
- Each note lists its links, backlinks and links to notes not created yet. Back button and ⌘[.
- `[[link|alias]]` shows the alias; `> quotes`, Obsidian callouts and `[text](url)` links are rendered.
- The worker keeps a 30-second link index, so search, graph and backlinks do not reread the vault on every request.
- *New note* and *New folder* buttons create in the selected folder; a new note opens right away.

## 0.6.3

- Folder picker: paths with non-ASCII characters (e.g. Google Drive '내 드라이브') are no longer garbled.

## 0.6.2

- Clicking a #tag in a note opens the SEARCH tab with that tag.
- While a binder tab is open, the MD view is dimmed; clicking it still closes the tab.

## 0.6.1

- Folder picker: works when no vault is registered; the VAULTS tab opens by default when the list is empty; spinner until the folder dialog appears.
- Layout: binder tabs use Times New Roman, 11px, uppercase display; panel borders 2px; the selected vault row no longer has a border; collapsing via a tab click or the MD area.
- Graph stays inside the tab height.

## 0.6.0

- Sidebar tabs VAULTS, SEARCH and NOTES; tabs slide in from the right over a note graph. Clicking an open tab or the MD area collapses the panel.
- Note graph built from [[links]]; clicking a node opens the note.
- Tag clicks run a search; wikilinks open the linked note.
- Edit in Obsidian for registered vaults, with a clear message when the vault is not registered.
- Store images and screenshots updated.

## 0.5.2

- Remove unused code (`getLang`).

## 0.5.1

- Bigger checkboxes with an accent color.
- Remove unused CSS and a debug log line.
- Docs: todo, development guide, and README known limits updated.

## 0.5.0

- Read Markdown: tables, highlighted code blocks (JSON, JavaScript, Java, SQL and common keywords), `#tags` as pills.
- Checkboxes shown as real boxes; numbered lists; line breaks kept.
- Right-click folders to create a new folder or a new `.md` note; names are checked and existing items are not overwritten.
- Ctrl+H shows help; F2 changes the language (remembered).
- Vaults and Notes headings stay in English in every language.
- Fix: table parsing no longer uses a backtracking-prone regex.
- Store images and README updated; support section added.

## 0.1.0

- Add vaults by folder path; remove them from the list (files are kept).
- Browse folders and notes in a Windows-Explorer-style tree.
- Read notes: headings, lists, checkboxes, tables, highlighted code blocks, bold, italic, inline code, `[[wikilinks]]`, `#tags`. Front matter is hidden.
- Create a new folder or a `.md` note by right-clicking a folder.
- Show whether Obsidian is installed.
- Seven UI languages; F2 changes the language, Ctrl+H shows help.
