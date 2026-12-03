# LaTeX Desk — desktop workspace layout

A standalone macOS app with a **Files** sidebar on the left, a **LaTeX** editor in the center, and a **PDF preview** on the right. Drag the divider (or focus it and use the arrow keys) to resize the preview, or use **Hide PDF** to give the editor more space.

Choose **File → Open Folder…** (⌘O) or use the button in the sidebar. Expand a subfolder and click a `.tex` file to load it. Hidden entries and symbolic links are not shown. Click a folder name to set where **New File…** and **New Folder…** create entries; click the workspace name to select its root.

On launch, LaTeX Desk reopens the last workspace and active `.tex` file from disk. If the file is missing, it opens the workspace without a selection; if the folder is unavailable, it starts with the scratch document. Unsaved buffers and PDFs are not restored. The workspace location is stored in `workspace.json` in LaTeX Desk’s macOS application-data directory.

Use **Save** (⌘S) to write edits and **File → Save As…** (⇧⌘S) to save under a new name. Saving the scratch document opens a native save dialog and adopts the chosen parent folder as the workspace. When a workspace is open, new files and Save As stay inside it. **Rename File…** and **Reveal in Finder** act on the active file. The app has one active document and prompts **Save / Discard / Cancel** before switching away from unsaved edits, closing the window, or quitting. If another editor has changed the file on disk, Save refuses to overwrite that change; use Save As to preserve your buffer as a separate copy.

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

The package is for local testing, not a notarized distribution. No browser, local web server, Docker, or Python is needed. To build the current editor buffer, including unsaved edits, click **Compile PDF** (⌘↵). The right pane shows the active file, build status, and the time of the last successful build. Compiling does not switch away from the editor. If the source changes or a build fails, the last successful PDF is marked stale and compiler errors appear below the source. Switching files shows only the newly selected file’s preview, if it has a recent build cached in this window. Previews are not saved between sessions.

The sandboxed compiler runs `latexmk` over one temporary `main.tex`, with shell escape and network disabled. External figures, `\input` files, bibliographies, and packages that need helper programs are outside this step.

## Starting point and archive

The desktop shell adapts the sandboxed `BrowserWindow` and `ready-to-show` lifecycle from [Zettlr's `create-main-window.ts`](https://github.com/Zettlr/Zettlr/blob/7422b06fd7096682b1a60fb3b4ea13df7c76c238/source/app/service-providers/windows/create-main-window.ts) by Hendrik Erz and the Zettlr contributors. The app uses a narrow Electron preload bridge; it does not import Zettlr's Markdown editor, project model, or main application. See [LICENSE](LICENSE) for GPLv3 terms.

The previous web prototype and its local data are preserved in [`legacy/`](legacy/). The desktop app does not start or depend on anything in that folder.

## Verify

```sh
npm test
```

The tests cover workspace-scoped reads and writes, folder navigation, new files and folders, save and rename, close protection, and saving without overwriting another editor’s changes. They also cover resizing and toggling the preview, real MacTeX compilation, restoring a file’s last good PDF, and discarding a late build result after switching to another file. Tests requiring MacTeX and `sandbox-exec` skip compilation when the tools are unavailable. `LATEX_DESK_TEST_APP` can point to the executable inside a packaged `.app` to test the package instead of the source checkout.
