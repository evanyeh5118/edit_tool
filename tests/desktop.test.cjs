'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { _electron } = require('playwright');
const path = require('node:path');

const ONE_PAGE = String.raw`\documentclass{article}
\begin{document}
First page.
\end{document}`;
const TWO_PAGES = ONE_PAGE.replace('\\end{document}', '\\newpage\nSecond page.\n\\end{document}');
const INVALID = ONE_PAGE.replace('First page.', '\\undefinedTestMacro');

async function hasMacTeX() {
  if (process.platform !== 'darwin') return false;
  try {
    await Promise.all(['/usr/bin/sandbox-exec', '/Library/TeX/texbin/latexmk', '/Library/TeX/texbin/pdflatex'].map(file => access(file)));
    return true;
  } catch { return false; }
}

async function launch(profile) {
  const executablePath = process.env.LATEX_DESK_TEST_APP;
  const managed = !profile;
  profile ??= await mkdtemp(path.join(tmpdir(), 'latex-desk-profile-'));
  const flag = `--user-data-dir=${profile}`;
  const electron = await _electron.launch(executablePath ? { executablePath, args: [flag] } : { args: [path.resolve(__dirname, '..'), flag] });
  if (managed) electron.once('close', () => void rm(profile, { recursive: true, force: true }).catch(() => {}));
  return electron;
}

async function openFolder(electron, root) {
  await electron.evaluate(({ dialog }, folder) => {
    let opened = false;
    dialog.showOpenDialog = async (_window, options) => {
      if (!options.properties.includes('openDirectory')) throw new Error('Expected a folder chooser');
      if (opened) return { canceled: true, filePaths: [] };
      opened = true;
      return { canceled: false, filePaths: [folder] };
    };
  }, root);
  const page = await electron.firstWindow();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await page.getByRole('button', { name: path.basename(root), exact: true }).waitFor();
  return page;
}

function fileMenu(electron, label) {
  return electron.evaluate(({ Menu, BrowserWindow }, command) => {
    const file = Menu.getApplicationMenu().items.find(item => item.label === 'File');
    file.submenu.items.find(item => item.label === command).click({}, BrowserWindow.getAllWindows()[0]);
  }, label);
}

async function fixture(t, name) {
  const root = await mkdtemp(path.join(tmpdir(), `latex-desk-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function tab(page, name) {
  return page.getByRole('tab', { name, exact: true });
}

async function waitReady(page) {
  await page.waitForFunction(() => !document.getElementById('open-folder').disabled);
}

async function controlScroll(page, target, deltaY) {
  await target.hover();
  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, deltaY); }
  finally { await page.keyboard.up('Control'); }
}

test('registers, versions and previews a local manuscript graph', { timeout: 90_000 }, async t => {
  const base = await fixture(t, 'graph');
  const root = path.join(base, 'Research');
  const profile = path.join(base, 'Profile');
  await mkdir(root);
  await mkdir(profile);
  const source = ONE_PAGE.replace('First page.', '\\section{Introduction}\nFirst paragraph.\n\nSecond paragraph.\n\\section{Results}\nFindings.');
  const onDisk = path.join(root, 'paper.tex');
  await writeFile(onDisk, source);
  const priorPdf = path.join(root, 'paper.pdf');
  await writeFile(priorPdf, '%PDF-1.7\nExisting file (never replaced by graph preview)');
  let electron = await launch(profile);
  t.after(async () => { if (electron) await electron.close(); });
  let page = await openFolder(electron, root);
  await page.getByRole('button', { name: 'paper.tex', exact: true }).click();
  let panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  await panel.getByRole('button', { name: 'paper', exact: true }).waitFor();
  const graphBox = await panel.boundingBox();
  const editorBox = await page.locator('.documents').boundingBox();
  assert.ok(graphBox.x >= editorBox.x + editorBox.width - 1);
  await page.getByRole('button', { name: 'Graph', exact: true }).click();
  assert.equal(await panel.isVisible(), false);
  await page.getByRole('button', { name: 'Graph', exact: true }).click();
  const node = name => page.getByRole('complementary', { name: 'Manuscript graph' }).getByRole('button', { name, exact: true });
  const view = () => page.getByRole('button', { name: 'View Assembled Manuscript' }).click();
  const assembled = () => page.getByRole('textbox', { name: 'paper.tex · Assembled' });
  assert.equal(await node('Manuscript').count(), 0);
  await view();
  await assembled().waitFor();
  assert.equal(await assembled().inputValue(), source);
  assert.equal(await assembled().getAttribute('readonly'), '');
  await node('paper').press('Enter');
  const edit = page.getByRole('textbox', { name: 'paper', exact: true });
  await edit.waitFor();
  await edit.evaluate(input => {
    const offset = input.value.indexOf('\\section{Results}');
    input.setSelectionRange(offset, offset);
  });
  await page.getByRole('button', { name: 'Split Before This Line' }).click();
  await tab(page, 'Part 2').waitFor();
  await node('paper').click();
  assert.equal(await node('paper').getAttribute('aria-pressed'), 'true');
  assert.equal(await tab(page, 'paper').count(), 1);
  await page.getByRole('button', { name: 'Edit as new version' }).click();
  const draft = (await edit.inputValue()).replace('First paragraph.', 'Revised paragraph.');
  await edit.fill(draft);
  await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 2 }); });
  await page.getByRole('button', { name: 'Close paper', exact: true }).click();
  await waitReady(page);
  await tab(page, 'paper (modified)').waitFor();
  await view();
  assert.equal(await assembled().inputValue(), source);
  await node('paper').click();
  assert.equal(await edit.inputValue(), draft);
  await page.getByRole('button', { name: 'Review & save' }).click();
  await page.getByRole('dialog', { name: 'Review changes' }).getByText(/Revised paragraph/).waitFor();
  await page.getByRole('button', { name: 'Save inactive version' }).click();
  await page.getByRole('button', { name: 'V3', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'V2 · Active', exact: true }).count(), 1);
  await view();
  assert.equal(await assembled().inputValue(), source);
  await node('paper').click();
  const wires = panel.locator('.graph-wires path');
  const topology = () => wires.evaluateAll(paths => paths.map(edge => edge.getAttribute('d')));
  const unchanged = await topology();
  assert.equal(unchanged.length, 1);
  await page.getByRole('button', { name: 'Activate V3', exact: true }).click();
  await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
  assert.deepEqual(await topology(), unchanged);
  await view();
  const revised = source.replace('First paragraph.', 'Revised paragraph.');
  assert.equal(await assembled().inputValue(), revised);
  const pickExport = destination => electron.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, destination);
  const exportButton = page.getByRole('button', { name: 'Export .tex' });
  await pickExport(onDisk);
  await exportButton.click();
  await page.getByText('That name is already in use. Choose a different name.').waitFor();
  assert.equal(await readFile(onDisk, 'utf8'), source);
  const exported = path.join(root, 'exported.tex');
  await pickExport(exported);
  await exportButton.click();
  await page.getByText(/Exported exported.tex/).waitFor();
  assert.equal(await readFile(exported, 'utf8'), revised);
  await node('Collapse paper').click();
  assert.equal(await node('Part 2').count(), 0);
  await node('Expand paper').click();
  await node('Part 2').click();
  assert.match(await page.getByRole('textbox', { name: 'Part 2', exact: true }).inputValue(), /Findings/);
  if (await hasMacTeX()) {
    await page.getByRole('button', { name: /Compile Manuscript/ }).click();
    await tab(page, 'paper.tex · Graph PDF').waitFor({ timeout: 65_000 });
    await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
    assert.match(await readFile(priorPdf, 'utf8'), /never replaced/);
    await node('paper').click();
    await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
  }
  assert.equal(await readFile(onDisk, 'utf8'), source);
  await tab(page, 'paper.tex').click();
  await fileMenu(electron, 'Rename File…');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('renamed');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByText('Renamed to renamed.tex', { exact: true }).waitFor();
  await node('paper').click();
  await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
  await view();
  assert.equal(await page.getByRole('textbox', { name: 'renamed.tex · Assembled' }).inputValue(), revised);
  await electron.close();
  electron = undefined;
  await writeFile(path.join(root, 'renamed.tex'), `${source}\n% changed externally\n`);
  electron = await launch(profile);
  page = await electron.firstWindow();
  panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  await panel.getByText(/differs from the registered snapshot/).waitFor();
  await node('paper').click();
  await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
});

test('splits at the caret, nests children, merges and undoes without changing manuscript bytes', { timeout: 65_000 }, async t => {
  const root = await fixture(t, 'manual-structure');
  const filename = path.join(root, 'manual.tex');
  const original = '\ufeffFirst 😀\r\nSecond β\r\nThird γ\r\nFourth δ\r\n';
  await writeFile(filename, original);
  const electron = await launch();
  t.after(async () => {
    await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await electron.close();
  });
  const page = await openFolder(electron, root);
  const graph = page.getByRole('complementary', { name: 'Manuscript graph' });
  const node = (name, order) => {
    const item = graph.getByRole('button', { name, exact: true });
    return order ? item.and(page.getByTitle(new RegExp(`^${name} · ${order.replaceAll('.', '\\.') } ·`))) : item;
  };
  const editor = page.locator('#source');
  const split = page.getByRole('button', { name: 'Split Before This Line' });
  const caret = async (needle, column) => editor.evaluate((input, { needle, column }) => {
    const offset = input.value.indexOf(needle);
    if (offset < 0) throw new Error('Expected caret line was not found');
    input.focus();
    input.setSelectionRange(offset + column, offset + column);
  }, { needle, column });

  await page.getByRole('button', { name: 'manual.tex', exact: true }).click();
  await node('manual').waitFor();
  await page.getByRole('textbox', { name: 'manual.tex', exact: true }).waitFor();
  const saved = await editor.inputValue();
  await editor.fill(`${saved}Unsaved draft`);
  await split.click();
  await page.getByText(/Save or discard the draft before splitting/).waitFor();
  await editor.fill(saved);
  await caret('Fourth δ', 3);
  await split.click();
  await tab(page, 'Part 2').waitFor();
  assert.equal(await node('Part 2', '1.1').getAttribute('aria-pressed'), 'true');
  assert.equal(await editor.inputValue(), 'Fourth δ\n');
  assert.equal(await node('Manuscript').count(), 0);
  assert.deepEqual(await readdir(root), ['manual.tex']);

  await node('manual').click();
  await caret('Second β', 2);
  await split.click();
  await tab(page, 'Part 3').waitFor();
  assert.equal(await editor.inputValue(), 'Second β\nThird γ\n');
  await caret('Third γ', 2);
  await split.click();
  await node('Part 2', '1.1.1').waitFor();
  await page.getByText('Split before line 2. The assembled LaTeX is unchanged.').waitFor();
  assert.equal(await editor.inputValue(), 'Third γ\n');
  assert.equal(await graph.locator('.graph-wires path').count(), 3);
  await node('Part 3').click();
  await page.getByRole('button', { name: 'Edit as new version' }).click();
  await editor.fill('Local draft');
  await node('manual').click();
  await page.getByRole('button', { name: 'Merge with First Child' }).click();
  await page.getByText(/Save or discard the draft in Part 3/).waitFor();
  await node('Part 3').click();
  assert.equal(await editor.inputValue(), 'Local draft');
  await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard draft' }).click();

  await node('manual').click();
  await page.getByRole('button', { name: 'Merge with First Child' }).click();
  await page.getByText('Merged with the first child. The assembled LaTeX is unchanged.').waitFor();
  assert.match(await editor.inputValue(), /First 😀\nSecond β\n$/);
  assert.equal(await graph.locator('.graph-wires path').count(), 2);
  assert.equal(await node('Part 3').count(), 0);
  await node('Part 2', '1.1').click();
  assert.equal(await editor.inputValue(), 'Third γ\n');
  await node('Undo Last Structure Change').click();
  await node('Part 3').waitFor();
  assert.equal(await graph.locator('.graph-wires path').count(), 3);
  await page.getByRole('button', { name: 'View Assembled Manuscript' }).click();
  await tab(page, 'manual.tex · Assembled').waitFor();
  assert.equal((await editor.inputValue()).replace(/^\ufeff/, ''), saved.replace(/^\ufeff/, ''));
  assert.deepEqual(await readdir(root), ['manual.tex']);
  assert.equal(await readFile(filename, 'utf8'), original);

  const exported = path.join(root, 'exported.tex');
  await electron.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, exported);
  await page.getByRole('button', { name: 'Export .tex' }).click();
  await page.getByText(/Exported exported.tex/).waitFor();
  assert.deepEqual(await readFile(exported), await readFile(filename));
});

test('native sidebar menus target root, folders, and inactive files correctly', { timeout: 45_000 }, async t => {
  const root = await fixture(t, 'item-menu');
  await mkdir(path.join(root, 'Drafts'));
  await writeFile(path.join(root, 'active.tex'), '% Active');
  await writeFile(path.join(root, 'Drafts', 'existing.tex'), '% Existing');
  await writeFile(path.join(root, 'Drafts', 'sample.pdf'), '%PDF-1.7\n');
  const electron = await launch();
  t.after(() => electron.close());
  const page = await openFolder(electron, root);
  await electron.evaluate(({ Menu, shell, dialog }) => {
    Menu.prototype.popup = function (options) {
      globalThis.lastPopupLabels = this.items.map(item => item.label).filter(Boolean);
      this.items.find(item => item.label === globalThis.nextPopupAction)?.click({}, options.window);
      options.callback();
    };
    shell.showItemInFolder = target => { globalThis.menuRevealed = target; };
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  const rootButton = page.getByRole('button', { name: path.basename(root), exact: true });
  const folder = name => page.locator('summary').filter({ hasText: name });
  const file = relative => page.getByTitle(relative, { exact: true }).and(page.locator('.tree-file'));
  async function pick(target, action, labels) {
    await electron.evaluate((_electron, selection) => { globalThis.nextPopupAction = selection; globalThis.lastPopupLabels = undefined; }, action);
    await target.click({ button: 'right' });
    const shown = await electron.evaluate(async () => {
      for (let i = 0; i < 100 && !globalThis.lastPopupLabels; i++) await new Promise(resolve => setTimeout(resolve, 10));
      return globalThis.lastPopupLabels;
    });
    assert.deepEqual(shown, labels);
  }
  async function nameEntry(name) {
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('dialog').getByRole('button', { name: /^(Create File|Create Folder|Rename)$/ }).click();
  }
  const rootMenu = ['New File…', 'New Folder…', 'Reveal in Finder'];
  const folderMenu = ['New File…', 'New Folder…', 'Rename…', 'Reveal in Finder'];
  const fileMenu = ['Open', 'Rename…', 'Reveal in Finder'];
  await pick(rootButton, 'New Folder…', rootMenu);
  await nameEntry('Archive');
  await folder('Archive').waitFor();
  await pick(rootButton, 'New File…', rootMenu);
  const nameInput = page.getByRole('dialog').getByRole('textbox', { name: 'Name' });
  await nameInput.fill('root-note');
  await nameInput.press('Enter');
  await page.getByText('Created root-note.tex', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(await file('root-note.tex').getAttribute('aria-current'), 'true');
  await pick(rootButton, 'New File…', rootMenu);
  await nameInput.fill('cancelled-note');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await waitReady(page);
  await assert.rejects(access(path.join(root, 'cancelled-note.tex')), { code: 'ENOENT' });
  await pick(folder('Drafts'), 'New Folder…', folderMenu);
  await nameEntry('Sub');
  await folder('Sub').waitFor();
  await pick(folder('Sub'), 'New File…', folderMenu);
  await nameEntry('inside');
  await page.getByText('Created Drafts/Sub/inside.tex', { exact: true }).waitFor();
  assert.match(await readFile(path.join(root, 'Drafts', 'Sub', 'inside.tex'), 'utf8'), /documentclass/);

  await pick(file('Drafts/existing.tex'), 'Open', fileMenu);
  const existing = page.getByRole('textbox', { name: 'existing.tex' });
  await existing.fill('% Keep this in memory');
  await file('active.tex').click();
  await pick(file('Drafts/existing.tex'), 'Rename…', fileMenu);
  await nameEntry('updated');
  await tab(page, 'updated.tex (modified)').waitFor();
  assert.equal(await tab(page, 'active.tex').getAttribute('aria-selected'), 'true');
  await pick(file('Drafts/sample.pdf'), 'Rename…', fileMenu);
  await nameEntry('preview');
  await file('Drafts/preview.pdf').waitFor();

  for (const [locator, labels, suffix] of [[rootButton, rootMenu, path.basename(root)], [folder('Drafts'), folderMenu, 'Drafts'], [file('Drafts/updated.tex'), fileMenu, 'Drafts/updated.tex']]) {
    await pick(locator, 'Reveal in Finder', labels);
    await waitReady(page);
    assert.ok((await electron.evaluate(() => globalThis.menuRevealed))?.endsWith(`/${suffix}`));
  }
  await tab(page, 'updated.tex (modified)').click();
  await pick(folder('Drafts'), 'Rename…', folderMenu);
  await nameEntry('Revised');
  await page.getByText('Renamed to Revised', { exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'updated.tex' }).inputValue(), '% Keep this in memory');
  assert.equal(await tab(page, 'updated.tex (modified)').getAttribute('title'), 'Revised/updated.tex');
  await file('Revised/preview.pdf').waitFor();
  const remembered = await electron.evaluate(async ({ app }) => {
    const { readFile } = process.getBuiltinModule('node:fs/promises');
    return JSON.parse(await readFile(`${app.getPath('userData')}/workspace.json`, 'utf8'));
  });
  assert.equal(remembered.file, 'Revised/updated.tex');
});

test('remembers a nested file across launches and handles missing workspace entries', { timeout: 65_000 }, async t => {
  const base = await fixture(t, 'memory');
  const root = path.join(base, 'Research');
  const profile = path.join(base, 'Profile');
  const nested = path.join(root, 'Sections', 'Introduction');
  const file = path.join(nested, 'motivation.tex');
  await mkdir(nested, { recursive: true });
  await mkdir(profile);
  await writeFile(file, '% Saved source');
  let electron;
  t.after(async () => { if (electron) await electron.close(); });
  const start = async () => { electron = await launch(profile); return electron.firstWindow(); };
  const stop = async () => { await electron.close(); electron = undefined; };
  await start();
  let page = await openFolder(electron, root);
  await page.locator('summary', { hasText: 'Sections' }).click();
  await page.locator('summary', { hasText: 'Introduction' }).click();
  await page.getByRole('button', { name: 'motivation.tex' }).click();
  await page.getByRole('textbox', { name: 'motivation.tex' }).waitFor();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await waitReady(page);
  assert.equal(await page.getByRole('textbox', { name: 'motivation.tex' }).inputValue(), '% Saved source');
  await stop();

  await writeFile(file, '% Changed while the app was closed');
  page = await start();
  const restored = page.getByRole('textbox', { name: 'motivation.tex' });
  await restored.waitFor();
  assert.equal(await restored.inputValue(), '% Changed while the app was closed');
  const sidebar = page.getByRole('button', { name: 'motivation.tex', exact: true });
  await sidebar.waitFor();
  assert.equal(await sidebar.getAttribute('aria-current'), 'true');
  assert.equal(await page.getByRole('tab').count(), 1);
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

test('opens two source buffers, compiles beside the source, navigates the PDF tab, and preserves output on failure', { timeout: 45_000 }, async t => {
  if (!(await hasMacTeX())) return t.skip('Requires macOS with MacTeX and sandbox-exec');
  const root = await fixture(t, 'pdf-tabs');
  const chapters = path.join(root, 'Chapters');
  await mkdir(chapters);
  const input = path.join(chapters, 'intro.tex');
  const output = path.join(chapters, 'intro.pdf');
  await writeFile(input, ONE_PAGE);
  await writeFile(path.join(root, 'paper.tex'), '% Original paper');
  const electron = await launch();
  t.after(() => electron.close());
  await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  const page = await electron.firstWindow();
  assert.equal(new URL(page.url()).protocol, 'latexdesk:');
  await page.getByRole('button', { name: /Compile PDF/ }).click();
  await page.getByText('Save the LaTeX document before compiling.', { exact: true }).waitFor();
  await openFolder(electron, root);
  await page.getByRole('button', { name: 'paper.tex' }).click();
  const paper = page.getByRole('textbox', { name: 'paper.tex' });
  await paper.fill('% Unsaved paper edit');
  await page.locator('summary', { hasText: 'Chapters' }).click();
  await page.getByRole('button', { name: 'intro.tex' }).click();
  const intro = page.getByRole('textbox', { name: 'intro.tex' });
  await intro.fill(TWO_PAGES);
  await controlScroll(page, intro, -120);
  await page.locator('#source-zoom').filter({ hasText: '110%' }).waitFor();
  assert.ok(await intro.evaluate(element => parseFloat(getComputedStyle(element).fontSize)) > 14);
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compiled Chapters/intro.pdf', { exact: true }).waitFor();
  assert.equal(await intro.evaluate(element => element === document.activeElement), true);
  assert.equal(await tab(page, 'intro.tex (modified)').getAttribute('aria-selected'), 'true');
  assert.equal(await tab(page, 'intro.pdf').count(), 0);
  const firstPdf = await readFile(output);
  assert.equal(firstPdf.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual((await readdir(chapters)).sort(), ['intro.pdf', 'intro.tex']);
  assert.equal(await readFile(input, 'utf8'), ONE_PAGE);

  await page.getByRole('button', { name: 'intro.pdf' }).click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  assert.equal(await page.locator('#page-count').innerText(), '1 / 2');
  assert.equal(await intro.isVisible(), false);
  const canvas = page.locator('#pdf-page canvas');
  const initialWidth = (await canvas.boundingBox()).width;
  const pdfZoom = page.locator('#pdf-zoom');
  await controlScroll(page, canvas, -120);
  await pdfZoom.filter({ hasText: '110%' }).waitFor();
  assert.ok((await canvas.boundingBox()).width > initialWidth);
  await controlScroll(page, canvas, 120);
  await pdfZoom.filter({ hasText: '100%' }).waitFor();
  await controlScroll(page, canvas, -120);
  await pdfZoom.filter({ hasText: '110%' }).waitFor();
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByRole('img', { name: 'PDF page 2' }).waitFor();
  await tab(page, 'paper.tex (modified)').click();
  assert.equal(await paper.inputValue(), '% Unsaved paper edit');
  assert.equal(await page.getByRole('button', { name: 'Reset LaTeX zoom' }).innerText(), '100%');
  await tab(page, 'intro.tex (modified)').click();
  assert.equal(await intro.inputValue(), TWO_PAGES);
  assert.equal(await page.getByRole('button', { name: 'Reset LaTeX zoom' }).innerText(), '110%');
  await page.getByRole('button', { name: 'Reset LaTeX zoom' }).click();
  assert.equal(await page.getByRole('button', { name: 'Reset LaTeX zoom' }).innerText(), '100%');
  await intro.focus();
  await intro.fill(ONE_PAGE);
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compiled Chapters/intro.pdf', { exact: true }).waitFor();
  assert.equal(await intro.isVisible(), true);
  const lastGood = await readFile(output);
  assert.notDeepEqual(lastGood, firstPdf);
  await tab(page, 'intro.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  assert.equal(await page.locator('#page-count').innerText(), '1 / 1');
  assert.equal(await page.getByRole('button', { name: 'Reset PDF zoom' }).innerText(), '110%');
  await page.getByRole('button', { name: 'Reset PDF zoom' }).click();
  assert.equal(await page.getByRole('button', { name: 'Reset PDF zoom' }).innerText(), '100%');

  await tab(page, 'intro.tex').click();
  await intro.fill(INVALID);
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compilation failed for Chapters/intro.tex. Existing PDF unchanged.').waitFor();
  assert.match(await page.locator('#log').innerText(), /Undefined control sequence/i);
  assert.deepEqual(await readFile(output), lastGood);
  await tab(page, 'intro.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  assert.equal(await tab(page, 'intro.pdf').count(), 1);
});

test('a late build refreshes only the matching PDF path and preserves the selected tab', { timeout: 45_000 }, async t => {
  if (!(await hasMacTeX())) return t.skip('Requires macOS with MacTeX and sandbox-exec');
  const root = await fixture(t, 'late-build');
  const { compileLatex } = require('../app/latex.cjs');
  const one = await compileLatex(ONE_PAGE);
  const two = await compileLatex(TWO_PAGES);
  await mkdir(path.join(root, 'Other'));
  await writeFile(path.join(root, 'paper.tex'), ONE_PAGE);
  await writeFile(path.join(root, 'paper.pdf'), one);
  await writeFile(path.join(root, 'Other', 'paper.pdf'), one);
  const electron = await launch();
  t.after(() => electron.close());
  const page = await openFolder(electron, root);
  await electron.evaluate(({ ipcMain }, data) => {
    const { writeFile } = process.getBuiltinModule('node:fs/promises');
    ipcMain.removeHandler('latex:compile');
    const outputs = data.outputs.map(pdf => Buffer.from(pdf, 'base64'));
    ipcMain.handle('latex:compile', (_event, target) => new Promise(resolve => {
      globalThis.finishTestBuild = async () => {
        if (target !== 'paper.tex') throw new Error(`Unexpected build target: ${target}`);
        await writeFile(`${data.root}/paper.pdf`, outputs.shift());
        resolve({ output: 'paper.pdf' });
      };
    }));
  }, { root, outputs: [two.toString('base64'), one.toString('base64')] });
  const file = relative => page.getByTitle(relative, { exact: true }).and(page.locator('.tree-file'));
  await file('paper.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  await page.locator('summary', { hasText: 'Other' }).click();
  await file('Other/paper.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  await file('paper.tex').click();
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compiling paper.tex…', { exact: true }).waitFor();
  await file('Other/paper.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  await electron.evaluate(() => globalThis.finishTestBuild());
  await page.getByText('Compiled paper.pdf', { exact: true }).waitFor();
  assert.equal(await page.locator('#pdf-title').innerText(), 'Other/paper.pdf');
  assert.equal(await page.locator('#page-count').innerText(), '1 / 1');
  await file('paper.pdf').click();
  await page.getByText('1 / 2', { exact: true }).waitFor();
  await file('paper.tex').click();
  await fileMenu(electron, 'Compile PDF');
  await page.getByText('Compiling paper.tex…', { exact: true }).waitFor();
  await file('paper.pdf').click();
  await page.getByRole('img', { name: 'PDF page 1' }).waitFor();
  await electron.evaluate(() => globalThis.finishTestBuild());
  await page.getByText('Compiled paper.pdf', { exact: true }).waitFor();
  await page.getByText('1 / 1', { exact: true }).waitFor();
  assert.equal(await page.locator('#pdf-title').innerText(), 'paper.pdf');
});

test('creates, saves, renames, and protects dirty tabs on close and quit', { timeout: 55_000 }, async t => {
  const root = await fixture(t, 'file-actions');
  const electron = await launch();
  let exited = false;
  electron.once('close', () => { exited = true; });
  t.after(async () => { if (!exited) await electron.close(); });
  await electron.evaluate(({ dialog, shell }, cwd) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${cwd}/scratch.tex` });
    const responses = [2, 1, 0, 2, 0];
    dialog.showMessageBox = async (_window, options) => {
      (globalThis.prompts ??= []).push(options.message);
      return { response: responses.shift() ?? 1 };
    };
    shell.showItemInFolder = target => { globalThis.revealedFileForTest = target; };
  }, root);
  const page = await electron.firstWindow();
  await page.getByRole('textbox', { name: 'main.tex' }).fill('% Scratch content');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await tab(page, 'scratch.tex').waitFor();

  async function nameEntry(name) {
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('dialog').getByRole('button', { name: /^(Create File|Create Folder|Rename)$/ }).click();
  }
  await fileMenu(electron, 'New Folder…');
  await nameEntry('Chapters');
  await page.getByText('Create in: Chapters').waitFor();
  await fileMenu(electron, 'New File…');
  await nameEntry('intro');
  const intro = page.getByRole('textbox', { name: 'intro.tex' });
  const starter = await intro.inputValue();
  await intro.fill('% First dirty draft');
  await page.getByRole('button', { name: 'Close intro.tex', exact: true }).click();
  await waitReady(page);
  assert.equal(await intro.inputValue(), '% First dirty draft');
  await page.getByRole('button', { name: 'Close intro.tex', exact: true }).click();
  await tab(page, 'scratch.tex').waitFor();
  await page.getByRole('button', { name: 'intro.tex', exact: true }).click();
  assert.equal(await intro.inputValue(), starter);
  await intro.fill('% Saved content');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved Chapters/intro.tex', { exact: true }).waitFor();
  await fileMenu(electron, 'Rename File…');
  await nameEntry('opening');
  await tab(page, 'opening.tex').waitFor();
  const finalPath = path.join(root, 'Chapters', 'opening.tex');
  assert.equal(await readFile(finalPath, 'utf8'), '% Saved content');
  await assert.rejects(readFile(path.join(root, 'Chapters', 'intro.tex')), { code: 'ENOENT' });
  await fileMenu(electron, 'Reveal in Finder');
  await waitReady(page);
  assert.ok((await electron.evaluate(() => globalThis.revealedFileForTest))?.endsWith('/Chapters/opening.tex'));

  await tab(page, 'scratch.tex').click();
  await page.getByRole('textbox', { name: 'scratch.tex' }).fill('% Save the first tab');
  await tab(page, 'opening.tex').click();
  const renamed = page.getByRole('textbox', { name: 'opening.tex' });
  await renamed.fill('% Save the second tab');
  const quit = () => electron.evaluate(({ app }) => app.quit());
  await quit();
  await waitReady(page);
  assert.equal(await readFile(path.join(root, 'scratch.tex'), 'utf8'), '% Save the first tab');
  assert.equal(await readFile(finalPath, 'utf8'), '% Saved content');
  assert.equal(await renamed.inputValue(), '% Save the second tab');
  assert.deepEqual((await electron.evaluate(() => globalThis.prompts)).slice(-2), ['Save changes to scratch.tex?', 'Save changes to Chapters/opening.tex?']);
  const exit = new Promise(resolve => electron.once('close', resolve));
  await quit().catch(error => { if (!/closed|destroyed/i.test(error.message)) throw error; });
  await exit;
  assert.equal(await readFile(finalPath, 'utf8'), '% Save the second tab');
});
