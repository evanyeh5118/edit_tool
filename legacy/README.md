# Hierarchical LaTeX editor

A local, single-user workspace for branching and composing LaTeX at any depth. The manuscript is an immutable snapshot: saving an alternative leaves the current manuscript untouched, and explicitly adopting it creates a new root snapshot that reuses unchanged versions. See [DEVELOPMENT.md](DEVELOPMENT.md) for the design.

## Run locally

Requires Python 3.11+ and Node.js 22.12+. Docker is not needed to launch the app, edit manuscripts, or view assembled LaTeX.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.venv/bin/python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Data and PDF artifacts go in `data/` by default; set `EDITOR_DATA_DIR` to use another location. Run one server process per data directory. For frontend development, run `npm --prefix frontend run dev` alongside the API on port 8000 and open the Vite URL.

## Try the workflow

1. **Create nested demo**, then open **Introduction → Motivation**. The child opens at the exact version pinned by the parent.
2. Edit the LaTeX and choose **Save version candidate**. Inspect other candidates in **History**; the manuscript head remains unchanged. To merge, manually edit the result and select additional parents under **Merge with other versions**.
3. Choose **Adopt into manuscript**. Only that slot and its containing snapshots change. Use **Return to manuscript head** to start from the adopted root or **Inspect version** at root depth to browse historical snapshots.
4. To make a nested graph from a text version, select a range in the editor, name it in **Decompose into nested units**, then save the decomposition. Unselected source stays in the wrappers and separators. Composite drafts let you replace or reorder exact child versions.
5. The preview panel can select any root snapshot while you work at any depth. **View assembled source** works without a TeX compiler.

## Enable PDF compilation

### macOS without Docker

If MacTeX is installed (or BasicTeX with `latexmk`), use the native runner. It expects `latexmk` and `pdflatex` under `/Library/TeX/texbin`. Stop any server already running on port 8000, then run:

```sh
EDITOR_TEX_RUNNER=macos .venv/bin/python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) and click **Compile PDF**. The runner uses macOS `sandbox-exec` to block network access and restrict file access, and disables TeX shell escape. It applies wall-clock, CPU, and per-file size limits. `sandbox-exec` is deprecated by Apple; if it is unavailable or MacTeX is missing, the build fails without running LaTeX unrestricted. Prefer the Docker runner for stronger isolation, especially for source from elsewhere.

### Docker

Use a **local** Docker engine that can bind-mount the configured data directory. Build the supplied TeX Live image, then configure the editor and start or restart the server:

```sh
docker build -t editor-tex -f Dockerfile.tex .
EDITOR_TEX_IMAGE=editor-tex .venv/bin/python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
```

The app runs `latexmk` inside a restricted container with no network, a read-only source mount, no shell escape, and time and resource limits. If Docker or the configured image is missing, the build fails with a setup message; the server does not fall back to unrestricted `latexmk`.

Both runners assemble one `main.tex` file. Importing external figures, bibliographies, and custom style files is not yet supported. PDF builds do not read the host project's writing files. The app is intended for loopback only, not for exposure as a network service.

## Tests

```sh
.venv/bin/python -m pytest -q
npm --prefix frontend run build
(cd frontend && npx playwright install chromium && npx playwright test)
```

Set `EDITOR_TEX_RUNNER=macos` or `EDITOR_TEX_IMAGE=editor-tex` for a real compiler test. The backend test compiles historical and revised roots after a restart; the browser test compiles and previews the whole manuscript from a nested workspace. Without a configured runner, these cases are skipped. The browser suite also uses a small test PDF to verify preview rendering and stale-result handling independently of the compiler. Set `EDITOR_TEST_CHROME` to the executable path of an installed Chrome if you prefer it to Playwright's Chromium.

Inline graph expansion, AI generation, auxiliary LaTeX files, reparenting, and automatic merge resolution are outside this MVP.
