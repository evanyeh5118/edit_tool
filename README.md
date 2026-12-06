# LaTeX Desk — tabbed desktop workspace

A standalone macOS app with a **Files** sidebar and document tabs for `.tex` and `.pdf` files. Choose **File → Open Folder…** (⌘O) or use the sidebar button. Click a file to open it in a tab; clicking it again selects the existing tab. PDF tabs have page controls and a **Reload PDF** button. Hold **Control** and scroll up or down over a LaTeX editor or PDF to zoom that tab. Click the zoom percentage to reset it to 100%. Hidden entries and symbolic links are not shown.

Right-click (or Control-click) in the Files sidebar:

| Target | Menu actions |
| --- | --- |
| Workspace name or empty sidebar space | New File, New Folder, Reveal in Finder |
| Subfolder | New File, New Folder, Rename, Reveal in Finder |
| `.tex` or `.pdf` file | Open, Rename, Reveal in Finder |

New items go inside the clicked folder. **New Material…** creates a `.tex` file you can edit and save as reference material. It has no manuscript graph, is not a compile target, and is never added to a manuscript automatically. Renaming a folder updates open tabs without losing their unsaved edits. The **File** menu remains available; its create commands use the folder last selected by clicking a folder name or the workspace root.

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

Opening a saved `.tex` file that isn't designated as a material registers or restores a local manuscript graph. A new graph starts with one module containing the whole file, and the original tab stays editable until you split the manuscript or edit its graph. After that, the original tab is read-only and the graph controls its contents. The **Manuscript** root and **View Manuscript** open or focus that same `.tex` tab; there is no separate assembled tab or file. Use the **Graph** toolbar button to show or hide the panel.

- **Click a module block** to edit its source. Only modules reachable from the Manuscript root contribute. Each module's active version comes before its children, in graph order. Collapsing a branch does not exclude it.
- Click the module name at the top of its editor, or click the selected version's label, to rename it in place. Press **Enter** to save or **Escape** to cancel. Renaming doesn't change the text or the active version. **Save version** updates the selected version. **Add New Version** saves a separate inactive version. **Delete** removes the selected version and activates the newest remaining version if needed. Deleting the last version asks before removing the module; its children stay in the manuscript. Versions from earlier fragment boundaries remain archived.
- Saved changes to the active tree sync to the original `.tex` immediately. Unsaved drafts and inactive versions do not change it, and identical bytes are not rewritten. If the file changed outside the app or the original tab has an unsaved draft, LaTeX Desk keeps both the saved graph changes and the existing file or draft, and shows **Sync pending**. **Refresh graph** checks again. **Sync Manuscript** can retry a safe write, but never overwrites an external revision. Review and reconcile outside edits before restoring the last synced file or making the active graph match disk.
- **Compile Manuscript** reads the synchronized `.tex` in the existing sandbox and opens an in-memory PDF tab. If disk and the saved active tree disagree, it reports the sync conflict instead of compiling either version.

### Build the manuscript from the graph

1. Double-click empty canvas, or right-click and choose **New Module…**. A dashed block appears at that spot and opens for editing. Saving an unlinked block does not change the manuscript.
2. Drag the new block’s **↗ connector** onto a target block, or click the connector and then the target. In the placement dialog, choose **Before** or **After** the target’s whole branch, or **As Child** at a specific position among its children. The dialog previews the resulting sibling order. Use the same connector on a linked block to move it and its descendants without losing any versions. The right-click and toolbar actions are also available.
3. Confirm the placement to update the original `.tex` using the saved active versions. The app does not insert separators or move LaTeX commands. To insert body text into a one-module document, first use **Split Before This Line** at `\end{document}`, then link the new module **Before** the closing fragment. Use **Compile Manuscript** to rebuild the PDF.

Drag any block to arrange the canvas; connectors follow their blocks. The positions are saved with the project and do not determine the `.tex` order. Click an existing wire to reveal its parent-side handle, then drag that handle onto another block to reconnect it. Middle-drag to pan, or focus the canvas and hold **Space** while dragging. Use the zoom buttons or **Control/Command + scroll** to zoom.

**Undo Last Structure Change** restores the previous manuscript order or parent (or makes a newly linked module unlinked again) and syncs the restored text when safe. Linking, moving, and undo never overwrite an external revision or an unsaved manuscript draft. Unlinked modules are saved with the project and kept when you reset the manuscript graph.

### Manual split

Place the caret anywhere on the line where the lower piece should start and click **Split Before This Line**. The same module keeps the upper text. The lower text becomes its first child, ahead of any existing children. Repeat a split on the parent to add another child, or split a child to go deeper. You can start from the original file before it is graph-managed. If that tab has edits, you can confirm using and syncing them as part of the initial split. Otherwise, split from the relevant module tab. If the module has unsaved edits or the selected version is inactive, the split dialog offers to save or activate it and continue.

**Undo Last Structure Change** restores the previous structure unless a newer source or version change has been saved in the manuscript tree. Undoing a split or reset preserves the assembled LaTeX and does not rewrite the `.tex` file. Individual pieces do not have to compile on their own.

**Reset Graph** replaces the current tree with one module containing the same assembled LaTeX. It does not reload the original `.tex` or write a file. The previous tree is recoverable with **Undo Last Structure Change** until a newer graph edit is saved.

Older graphs retain their saved versions. Opening an upgraded graph never rewrites the original `.tex`. If the graph and file already match, the app records that revision. If the graph differs and the file still matches its registration snapshot, confirm the first write with **Sync Manuscript**. An externally changed file stays untouched.

### Project storage and backups

The folder you choose with **Open Folder…** is the project root. Graphs, versions, sync state, and material roles are stored in `.latexdesk/project.sqlite` inside that folder. Existing source files are not moved. Project entries use relative paths, so you can move the whole folder and reopen it in LaTeX Desk. Rename individual files and subfolders from within the app so their associations stay intact. To back up a project, close it and copy the whole folder, including the hidden `.latexdesk` directory.

When you reopen a workspace from an older app version, LaTeX Desk copies only that workspace’s graphs into its project database and leaves the original global `manuscripts.sqlite` intact. Reopen legacy workspaces at their original paths before moving them so the app can find their history. Only the last-open location is kept in app-wide `workspace.json`. These features work offline; no API key or provider account is required.

## Starting point and archive

The desktop shell adapts the sandboxed `BrowserWindow` and `ready-to-show` lifecycle from [Zettlr's `create-main-window.ts`](https://github.com/Zettlr/Zettlr/blob/7422b06fd7096682b1a60fb3b4ea13df7c76c238/source/app/service-providers/windows/create-main-window.ts) by Hendrik Erz and the Zettlr contributors. The app uses a narrow Electron preload bridge; it does not import Zettlr's Markdown editor, project model, or main application. See [LICENSE](LICENSE) for GPLv3 terms.

The previous web prototype and its local data are preserved in [`legacy/`](legacy/). The desktop app does not start or depend on anything in that folder.

## Verify

```sh
npm test
```

The tests cover workspace-scoped reads and writes, folder navigation, new files and folders, save and rename, close protection, and saving without overwriting another editor’s changes. They also cover real MacTeX compilation, independent dirty buffers, opening PDFs in their own tabs, refreshing only the matching output, and keeping the last good PDF on disk after a failed build. Graph tests cover exact decomposition, SQLite persistence and rollback, module tabs and drafts, revision-checked sync to the original `.tex`, safe first sync after upgrade, and compilation that refuses unsynced text. Tests requiring MacTeX and `sandbox-exec` skip compilation when the tools are unavailable. `LATEX_DESK_TEST_APP` can point to the executable inside a packaged `.app` to test the package instead of the source checkout.
