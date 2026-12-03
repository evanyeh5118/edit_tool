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

## Starting point and archive

The desktop shell adapts the sandboxed `BrowserWindow` and `ready-to-show` lifecycle from [Zettlr's `create-main-window.ts`](https://github.com/Zettlr/Zettlr/blob/7422b06fd7096682b1a60fb3b4ea13df7c76c238/source/app/service-providers/windows/create-main-window.ts) by Hendrik Erz and the Zettlr contributors. The app uses a narrow Electron preload bridge; it does not import Zettlr's Markdown editor, project model, or main application. See [LICENSE](LICENSE) for GPLv3 terms.

The previous web prototype and its local data are preserved in [`legacy/`](legacy/). The desktop app does not start or depend on anything in that folder.

## Verify

```sh
npm test
```

The tests cover workspace-scoped reads and writes, folder navigation, new files and folders, save and rename, close protection, and saving without overwriting another editor’s changes. They also cover real MacTeX compilation, independent dirty buffers, opening PDFs in their own tabs, refreshing only the matching output, and keeping the last good PDF on disk after a failed build. Tests requiring MacTeX and `sandbox-exec` skip compilation when the tools are unavailable. `LATEX_DESK_TEST_APP` can point to the executable inside a packaged `.app` to test the package instead of the source checkout.
