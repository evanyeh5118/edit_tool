'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { access, mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { _electron } = require('playwright');
const path = require('node:path');

const TWO_PAGES = String.raw`\documentclass{article}
\begin{document}
First page.
\newpage
Second page.
\end{document}`;

const INVALID = TWO_PAGES.replace('First page.', '\\undefinedTestMacro');

async function hasMacTeX() {
  if (process.platform !== 'darwin') return false;
  try {
    await Promise.all(['/usr/bin/sandbox-exec', '/Library/TeX/texbin/latexmk', '/Library/TeX/texbin/pdflatex'].map(file => access(file)));
    return true;
  } catch { return false; }
}

async function launch(t, profile) {
  const executablePath = process.env.LATEX_DESK_TEST_APP;
  const managed = !profile;
  profile ??= await mkdtemp(path.join(tmpdir(), 'latex-desk-profile-'));
  const flag = `--user-data-dir=${profile}`;
  const electron = await _electron.launch(executablePath ? { executablePath, args: [flag] } : { args: [path.resolve(__dirname, '..'), flag] });
  if (managed) electron.once('close', () => void rm(profile, { recursive: true, force: true }).catch(() => {}));
  return electron;
}

test('remembers a nested file across launches and handles missing workspace entries', { timeout: 65_000 }, async t => {
  const base = await mkdtemp(path.join(tmpdir(), 'latex-desk-memory-'));
  const root = path.join(base, 'Research');
  const profile = path.join(base, 'Profile');
  const nested = path.join(root, 'Sections', 'Introduction');
  const file = path.join(nested, 'motivation.tex');
  await mkdir(nested, { recursive: true });
  await mkdir(profile);
  await writeFile(file, '% Saved source');
  let electron;
  t.after(async () => { if (electron) await electron.close(); await rm(base, { recursive: true, force: true }); });
  const start = async () => {
    electron = await launch(t, profile);
    return electron.firstWindow();
  };
  const stop = async () => { await electron.close(); electron = undefined; };

  let page = await start();
  await electron.evaluate(({ dialog }, folder) => {
    let opened = false;
    dialog.showOpenDialog = async () => {
      if (opened) return { canceled: true, filePaths: [] };
      opened = true;
      return { canceled: false, filePaths: [folder] };
    };
  }, root);
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await page.locator('summary', { hasText: 'Sections' }).click();
  await page.locator('summary', { hasText: 'Introduction' }).click();
  await page.getByRole('button', { name: 'motivation.tex' }).click();
  await page.getByRole('textbox', { name: 'motivation.tex' }).waitFor();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await page.waitForFunction(() => !document.getElementById('open-folder').disabled);
  assert.equal(await page.getByRole('textbox', { name: 'motivation.tex' }).inputValue(), '% Saved source');
  await stop();

  await writeFile(file, '% Changed while the app was closed');
  page = await start();
  const restored = page.getByRole('textbox', { name: 'motivation.tex' });
  await restored.waitFor();
  assert.equal(await restored.inputValue(), '% Changed while the app was closed');
  await page.getByRole('button', { name: 'motivation.tex' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'motivation.tex' }).getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('#preview-build').innerText(), 'Not compiled');
  await stop();

  await rm(file);
  page = await start();
  await page.getByText('The last file is unavailable.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Research' }).isVisible(), true);
  assert.equal(await page.locator('#source').isDisabled(), true);
  await stop();

  await rm(root, { recursive: true });
  page = await start();
  await page.getByText('The last workspace folder is unavailable.', { exact: false }).waitFor();
  assert.match(await page.getByRole('textbox', { name: 'main.tex' }).inputValue(), /documentclass/);
  assert.equal(await page.getByRole('button', { name: 'Open Folder…' }).isEnabled(), true);
  await stop();
});

test('three-pane desktop workspace resizes, renders LaTeX beside the editor, and retains the last successful preview', { timeout: 40_000 }, async t => {
  if (!(await hasMacTeX())) return t.skip('Requires macOS with MacTeX and sandbox-exec');
  const electron = await launch(t);
  t.after(() => electron.close());
  const page = await electron.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  assert.equal(await page.title(), 'LaTeX Desk');
  assert.equal(new URL(page.url()).protocol, 'latexdesk:');
  const source = page.getByRole('textbox', { name: 'main.tex' });
  const starter = await source.inputValue();
  const sidebar = page.getByRole('complementary', { name: 'Files' });
  const preview = page.getByRole('region', { name: 'PDF preview' });
  const divider = page.getByRole('separator', { name: 'PDF preview width' });
  assert.ok((await sidebar.boundingBox()).x < (await source.boundingBox()).x);
  assert.ok((await source.boundingBox()).x < (await preview.boundingBox()).x);
  const initial = (await preview.boundingBox()).width;
  await divider.press('ArrowLeft');
  assert.equal((await preview.boundingBox()).width, initial + 24);
  const grip = await divider.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 30);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 40, grip.y + 30);
  await page.mouse.up();
  const resized = (await preview.boundingBox()).width;
  assert.equal(resized, initial + 24 - 40);
  await page.getByRole('button', { name: 'Hide PDF' }).click();
  assert.equal(await preview.isVisible(), false);
  assert.equal(await divider.isVisible(), false);
  const expanded = (await source.boundingBox()).width;
  await page.getByRole('button', { name: 'Show PDF' }).click();
  assert.equal((await preview.boundingBox()).width, resized);
  assert.ok((await source.boundingBox()).width < expanded);
  await source.fill(TWO_PAGES);
  await page.getByRole('button', { name: /Compile PDF/ }).click();
  await preview.getByRole('img', { name: 'PDF page 1' }).waitFor({ timeout: 15_000 });
  assert.equal(await source.isVisible(), true);
  assert.equal(await preview.locator('#preview-target').innerText(), 'main.tex (scratch)');
  assert.equal(await preview.locator('#preview-build').innerText(), 'Up to date');
  assert.ok(await preview.locator('time').getAttribute('datetime'));
  assert.equal(await page.locator('#page-count').innerText(), '1 / 2');
  assert.equal(await page.locator('canvas').evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) if (data[i] < 100 && data[i + 3] > 200) return true;
    return false;
  }), true, 'the PDF page should contain ink, not a blank canvas');
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByRole('img', { name: 'PDF page 2' }).waitFor();
  await source.fill(INVALID);
  assert.equal(await preview.locator('#preview-build').innerText(), 'Stale · source changed');
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compilation failed · Showing last successful PDF').waitFor();
  assert.equal(await preview.locator('#preview-build').innerText(), 'Stale · build failed');
  assert.equal(await source.evaluate(element => element === document.activeElement), true);
  assert.match(await page.locator('#log').innerText(), /Undefined control sequence/i);
  assert.equal(await preview.getByRole('img', { name: 'PDF page 2' }).isVisible(), true);
  assert.deepEqual(errors, []);
  await source.fill(starter);
});

test('opens a selected folder, browses a subfolder, and switches source without writing files', { timeout: 40_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-desk-workspace-'));
  const paper = path.join(root, 'paper.tex');
  await mkdir(path.join(root, 'Chapters'));
  await writeFile(paper, TWO_PAGES);
  await writeFile(path.join(root, 'notes.txt'), 'not a LaTeX file');
  await writeFile(path.join(root, 'Chapters', 'intro.tex'), '% Introduction\n');
  const electron = await launch(t);
  t.after(async () => { await electron.close(); await rm(root, { recursive: true, force: true }); });
  await electron.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async (_window, options) => {
      if (!options.properties.includes('openDirectory')) throw new Error('Expected a folder chooser');
      return { canceled: false, filePaths: [folder] };
    };
    let discardAttempts = 0;
    dialog.showMessageBox = async () => ({ response: discardAttempts++ === 0 ? 2 : 1 });
  }, root);
  const page = await electron.firstWindow();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await page.getByText(path.basename(root), { exact: true }).waitFor();
  assert.equal(await page.locator('#source').isDisabled(), true);
  assert.equal(await page.getByText('notes.txt', { exact: true }).count(), 0);
  await page.locator('summary', { hasText: 'Chapters' }).click();
  const intro = page.getByRole('button', { name: 'intro.tex' });
  await intro.waitFor();
  await page.getByRole('button', { name: 'paper.tex' }).click();
  const source = page.getByRole('textbox', { name: 'paper.tex' });
  await source.waitFor();
  assert.equal(await source.inputValue(), TWO_PAGES);
  if (await hasMacTeX()) {
    await page.getByRole('button', { name: /Compile PDF/ }).click();
    await page.getByRole('img', { name: 'PDF page 1' }).waitFor({ timeout: 15_000 });
  }
  await source.fill('% Modified\n');
  await intro.click();
  await page.waitForFunction(() => !document.getElementById('source').readOnly);
  assert.equal(await source.inputValue(), '% Modified\n');
  await intro.click();
  const newSource = page.getByRole('textbox', { name: 'intro.tex' });
  await newSource.waitFor();
  assert.equal(await newSource.inputValue(), '% Introduction\n');
  assert.equal(await page.locator('#pdf-page canvas').count(), 0, await page.locator('#status').innerText());
  assert.equal(await page.locator('#pdf-empty').isVisible(), true);
  assert.equal(await page.locator('#preview-target').innerText(), 'Chapters/intro.tex');
  assert.equal(await page.locator('#preview-build').innerText(), 'Not compiled');
  assert.equal(await readFile(paper, 'utf8'), TWO_PAGES);
  await page.getByRole('button', { name: 'paper.tex' }).click();
  await source.waitFor();
  assert.equal(await page.locator('#preview-target').innerText(), 'paper.tex');
  if (await hasMacTeX()) {
    await page.getByRole('img', { name: 'PDF page 1' }).waitFor({ timeout: 15_000 });
    assert.equal(await page.locator('#preview-build').innerText(), 'Up to date');
    assert.equal(await page.locator('#page-count').innerText(), '1 / 2');
  }
});

test('a late PDF result never appears for a different file with the same name', { timeout: 40_000 }, async t => {
  if (!(await hasMacTeX())) return t.skip('Requires macOS with MacTeX and sandbox-exec');
  const { compileLatex } = require('../app/latex.cjs');
  const pdf = await compileLatex(TWO_PAGES);
  const root = await mkdtemp(path.join(tmpdir(), 'latex-desk-preview-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'Other'));
  await writeFile(path.join(root, 'paper.tex'), TWO_PAGES);
  await writeFile(path.join(root, 'Other', 'paper.tex'), '% Different document');
  const electron = await launch(t);
  t.after(() => electron.close());
  await electron.evaluate(({ dialog, ipcMain }, data) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [data.root] });
    ipcMain.removeHandler('latex:compile');
    ipcMain.handle('latex:compile', () => new Promise(resolve => {
      globalThis.finishTestBuild = () => resolve({ pdf: new Uint8Array(Buffer.from(data.pdf, 'base64')) });
    }));
  }, { root, pdf: pdf.toString('base64') });
  const page = await electron.firstWindow();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await page.getByRole('button', { name: 'paper.tex' }).click();
  await page.getByRole('button', { name: /Compile PDF/ }).click();
  await page.getByText('Compiling…', { exact: true }).first().waitFor();
  await page.locator('summary', { hasText: 'Other' }).click();
  await page.getByTitle('Other/paper.tex', { exact: true }).and(page.getByRole('button')).click();
  await page.waitForFunction(() => document.getElementById('preview-target').textContent === 'Other/paper.tex');
  await electron.evaluate(() => globalThis.finishTestBuild());
  await page.waitForFunction(() => !document.getElementById('compile').disabled);
  assert.equal(await page.locator('#preview-build').innerText(), 'Not compiled');
  assert.equal(await page.locator('#pdf-page canvas').count(), 0);
  assert.equal(await page.locator('#source').inputValue(), '% Different document');
});

function fileMenu(electron, label) {
  return electron.evaluate(({ Menu, BrowserWindow }, command) => {
    const file = Menu.getApplicationMenu().items.find(item => item.label === 'File');
    const item = file.submenu.items.find(item => item.label === command);
    item.click({}, BrowserWindow.getAllWindows()[0]);
  }, label);
}

test('creates, saves, renames, and protects edits on close in the desktop app', { timeout: 40_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-desk-file-actions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const electron = await launch(t);
  t.after(() => electron.close());
  await electron.evaluate(({ dialog, shell }, cwd) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${cwd}/scratch.tex` });
    let attempts = 0;
    dialog.showMessageBox = async () => ({ response: attempts++ === 0 ? 2 : 0 });
    shell.showItemInFolder = target => { globalThis.revealedFileForTest = target; };
  }, root);
  const page = await electron.firstWindow();
  await page.getByRole('textbox', { name: 'main.tex' }).fill('% Scratch content');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'scratch.tex' }).waitFor();
  assert.equal(await readFile(path.join(root, 'scratch.tex'), 'utf8'), '% Scratch content');

  async function nameEntry(name) {
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('button', { name: 'Continue' }).click();
  }
  await page.getByRole('button', { name: 'New Folder…' }).click();
  await nameEntry('Chapters');
  await page.getByText('Create in: Chapters').waitFor();
  await page.getByRole('button', { name: 'New File…' }).click();
  await nameEntry('intro');
  const source = page.getByRole('textbox', { name: 'intro.tex' });
  await source.fill('% Saved content');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved Chapters/intro.tex', { exact: true }).waitFor();
  await fileMenu(electron, 'Rename File…');
  await nameEntry('opening');
  await page.getByRole('button', { name: 'opening.tex' }).waitFor();
  const finalPath = path.join(root, 'Chapters', 'opening.tex');
  assert.equal(await readFile(finalPath, 'utf8'), '% Saved content');
  await assert.rejects(readFile(path.join(root, 'Chapters', 'intro.tex')), { code: 'ENOENT' });
  await fileMenu(electron, 'Reveal in Finder');
  await page.waitForFunction(() => !document.getElementById('source').readOnly);
  const revealed = await electron.evaluate(() => globalThis.revealedFileForTest);
  assert.ok(revealed?.endsWith('/Chapters/opening.tex'));

  // Reopen from the sidebar to verify the source is loaded from the renamed path on disk.
  await page.getByRole('button', { name: 'scratch.tex' }).click();
  await page.getByRole('textbox', { name: 'scratch.tex' }).waitFor();
  await page.getByRole('button', { name: 'opening.tex' }).click();
  const renamed = page.getByRole('textbox', { name: 'opening.tex' });
  assert.equal(await renamed.inputValue(), '% Saved content');
  await renamed.fill('% Save me before exiting');
  const close = () => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await close();
  await page.waitForFunction(() => !document.getElementById('source').readOnly);
  assert.equal(await renamed.inputValue(), '% Save me before exiting');
  assert.equal(await readFile(finalPath, 'utf8'), '% Saved content');
  await Promise.all([page.waitForEvent('close'), close()]);
  assert.equal(await readFile(finalPath, 'utf8'), '% Save me before exiting');
});
