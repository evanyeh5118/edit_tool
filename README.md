# LaTeX Desk — tabbed desktop workspace

A standalone macOS app with a **Files** sidebar and document tabs for `.tex` and `.pdf` files. Choose **File → Open Folder…** (⌘O) or use the sidebar button. Click a file to open it in a tab; clicking it again selects the existing tab. PDF tabs have page controls and a **Reload PDF** button. Hold **Control** and scroll up or down over a LaTeX editor or PDF to zoom that tab. Click the zoom percentage to reset it to 100%. Hidden entries and symbolic links are not shown.

Right-click (or Control-click) in the Files sidebar:

| Target | Menu actions |
| --- | --- |
| Workspace name or empty sidebar space | New File, New Folder, Reveal in Finder |
| Subfolder | New File, New Folder, Rename, Reveal in Finder |
| `.tex` or `.pdf` file | Open, Rename, Reveal in Finder |

New items go inside the clicked folder. Renaming a folder updates open tabs without losing their unsaved edits. The **File** menu remains available; its create commands use the folder last selected by clicking a folder name or the workspace root.

On launch, LaTeX Desk reopens the last workspace and active `.tex` file from disk. If the file is missing, it opens the workspace without a selection; if the folder is unavailable, it starts with the scratch document. Other open tabs and unsaved buffers are not restored. The workspace location is stored in `workspace.json` in LaTeX Desk’s macOS application-data directory.

Use **Save** (⌘S) to write edits and **File → Save As…** (⇧⌘S) to save under a new name. Saving the scratch document opens a native save dialog and adopts the chosen parent folder as the workspace. When a workspace is open, new files and Save As stay inside it. **Rename File…** and **Reveal in Finder** act on the active file. Each source tab keeps its own unsaved buffer while you switch tabs. **Close Tab** (⌘W) prompts **Save / Discard / Cancel** if that tab is modified. Changing workspaces, closing the window, or quitting checks every modified tab. If another editor has changed the file on disk, Save refuses to overwrite that change; use Save As to preserve your buffer as a separate copy.

## Launch

On this machine the packaged app can be opened from Finder or from the repository root:

```sh
open 'dist/LaTeX Desk-darwin-arm64/LaTeX Desk.app'
```

To build it yourself, use Node.js 22.12+ on macOS. Install MacTeX, or BasicTeX with `latexmk`, for compilation. The app looks for `latexmk` and `pdflatex` under `/Library/TeX/texbin`.

```sh
npm ci
npm start         # development: open the desktop app
npm run package   # create a local .app in dist/ for this Mac's architecture
```

The package is for local testing, not a notarized distribution. No browser, local web server, Docker, or Python is needed. Save an untitled document to a `.tex` file before compiling. Then click **Compile PDF** (⌘↵) to build the current editor buffer, including unsaved edits. A successful build writes `name.pdf` next to `name.tex` without saving the source buffer or leaving auxiliary files. If compilation fails, the previous PDF on disk is unchanged. Compiling does not switch away from the editor. Open the output `.pdf` from the Files sidebar to view it in its own tab. Recompiling refreshes only the matching PDF; it does not select the tab for you. Compiler errors appear below the source.

The sandboxed compiler runs `latexmk` over one temporary `main.tex`, with shell escape and network disabled. External figures, `\input` files, bibliographies, and packages that need helper programs are outside this step.

## Manuscript graph

Opening a saved `.tex` file registers a local manuscript graph or restores its existing graph. A new graph starts with one visible module containing the whole file. The manuscript is the hidden root, not a graph block. **Refresh graph** checks whether the saved file differs from the registered snapshot; it never replaces the graph from disk. Use the **Graph** toolbar button to hide or show the panel.

- **Click a module block** to open only that block's source. The full assembly reads each module's active source first, then its child subtrees in order. **View Assembled Manuscript** opens the complete read-only LaTeX separately.
- **Edit as new version** starts a module draft; **Review & save** saves it inactive. Activating a version changes the module's own text, not its children. Versions created under earlier fragment boundaries are retained but are not selectable under new boundaries.
- **Compile Manuscript** uses the assembled active source in the existing sandbox and opens an in-memory PDF tab. It does not change ordinary files. **Export .tex** writes the same assembly to a new `.tex` file inside the workspace and refuses to replace existing files. Both operations exclude unsaved drafts and inactive versions.

### Manual split and merge

Place the caret anywhere on the line where the lower piece should start and click **Split Before This Line**. The same module keeps the upper text. The lower text becomes its first child, ahead of any existing children. Repeat a split on the parent to add another child, or split a child to go deeper. You can start from the original file if its graph still consists of one matching source module. Otherwise, split from the relevant module tab. Splits use saved active source, not a draft.

**Merge with First Child** appends the first child's own source to its parent, then promotes that child's children ahead of the remaining children. **Undo Last Structure Change** restores the latest split or merge unless a newer graph edit has been saved. Neither operation changes the assembled LaTeX or writes a `.tex` file. Individual pieces do not have to compile on their own.

Older graphs are migrated to parent-first assembly with an exact-output check. Legacy branches and versions are retained in SQLite but are not shown as editable blocks in the new graph.

Graph history lives in `manuscripts.sqlite` in LaTeX Desk’s macOS application-data directory. It is scoped to the workspace and saved document path and does not travel with the source folder. Rename a file or folder in LaTeX Desk to keep that association. These features work offline; no API key or provider account is required.

## Starting point and archive

The desktop shell adapts the sandboxed `BrowserWindow` and `ready-to-show` lifecycle from [Zettlr's `create-main-window.ts`](https://github.com/Zettlr/Zettlr/blob/7422b06fd7096682b1a60fb3b4ea13df7c76c238/source/app/service-providers/windows/create-main-window.ts) by Hendrik Erz and the Zettlr contributors. The app uses a narrow Electron preload bridge; it does not import Zettlr's Markdown editor, project model, or main application. See [LICENSE](LICENSE) for GPLv3 terms.

The previous web prototype and its local data are preserved in [`legacy/`](legacy/). The desktop app does not start or depend on anything in that folder.

## Verify

```sh
npm test
```

The tests cover workspace-scoped reads and writes, folder navigation, new files and folders, save and rename, close protection, and saving without overwriting another editor’s changes. They also cover real MacTeX compilation, independent dirty buffers, opening PDFs in their own tabs, refreshing only the matching output, and keeping the last good PDF on disk after a failed build. Graph tests cover exact decomposition, SQLite persistence and rollback, connected module tabs and draft protection, and assembly, export, and preview workflows that leave ordinary files unchanged. Tests requiring MacTeX and `sandbox-exec` skip compilation when the tools are unavailable. `LATEX_DESK_TEST_APP` can point to the executable inside a packaged `.app` to test the package instead of the source checkout.
