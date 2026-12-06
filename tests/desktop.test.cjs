'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { access, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } = require('node:fs/promises');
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
  const view = () => page.getByRole('button', { name: 'View Manuscript', exact: true }).click();
  const manuscript = name => page.getByRole('textbox', { name, exact: true });
  await node('Manuscript').click();
  assert.equal(await node('Manuscript').getAttribute('aria-pressed'), 'true');
  await manuscript('paper.tex').waitFor();
  assert.equal(await manuscript('paper.tex').inputValue(), source);
  assert.equal(await page.getByRole('tab').count(), 1);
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
  const draft = (await edit.inputValue()).replace('First paragraph.', 'Revised paragraph.');
  await edit.fill(draft);
  await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 2 }); });
  await page.getByRole('button', { name: 'Close paper', exact: true }).click();
  await waitReady(page);
  await tab(page, 'paper (modified)').waitFor();
  await view();
  assert.equal(await manuscript('paper.tex').inputValue(), source);
  assert.equal(await manuscript('paper.tex').getAttribute('readonly'), '');
  assert.equal(await readFile(onDisk, 'utf8'), source);
  await node('paper').click();
  assert.equal(await edit.inputValue(), draft);
  await page.getByRole('button', { name: 'Add New Version' }).click();
  await page.getByRole('button', { name: 'V3', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'V2 · Active', exact: true }).count(), 1);
  await edit.fill(draft.replace('Revised paragraph.', 'Tweaked paragraph.'));
  const inactiveBefore = await stat(onDisk);
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  await view();
  assert.equal(await manuscript('paper.tex').inputValue(), source);
  assert.equal(await readFile(onDisk, 'utf8'), source);
  assert.equal((await stat(onDisk)).ino, inactiveBefore.ino);
  await node('paper').click();
  const wires = panel.locator('.graph-wires path');
  const topology = () => wires.evaluateAll(paths => paths.map(edge => edge.getAttribute('d')));
  const unchanged = await topology();
  assert.equal(unchanged.length, 2);
  await page.getByRole('button', { name: 'Activate V3', exact: true }).click();
  await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
  assert.deepEqual(await topology(), unchanged);
  await view();
  assert.equal(await manuscript('paper.tex').inputValue(), source.replace('First paragraph.', 'Tweaked paragraph.'));
  assert.equal(await readFile(onDisk, 'utf8'), await manuscript('paper.tex').inputValue());
  assert.equal(await page.getByRole('tab', { name: /Assembled/ }).count(), 0);
  assert.deepEqual((await readdir(root)).sort(), ['.latexdesk', 'paper.pdf', 'paper.tex']);
  await node('paper').click();
  await edit.fill(draft);
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  const revised = source.replace('First paragraph.', 'Revised paragraph.');
  assert.equal(await readFile(onDisk, 'utf8'), revised);
  await view();
  assert.equal(await manuscript('paper.tex').inputValue(), revised);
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
  assert.equal(await readFile(onDisk, 'utf8'), revised);
  await tab(page, 'paper.tex').click();
  await fileMenu(electron, 'Rename File…');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('renamed');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByText('Renamed to renamed.tex', { exact: true }).waitFor();
  await node('paper').click();
  await page.getByRole('button', { name: 'V3 · Active', exact: true }).waitFor();
  await view();
  assert.equal(await manuscript('renamed.tex').inputValue(), revised);
  await electron.close();
  electron = undefined;
  await writeFile(path.join(root, 'renamed.tex'), `${source}\n% changed externally\n`);
  electron = await launch(profile);
  page = await electron.firstWindow();
  panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  await panel.getByText(/Sync pending: The .tex file changed outside the graph/).waitFor();
  await node('paper').click();
  const v3 = page.getByRole('button', { name: 'V3 · Active', exact: true });
  await v3.waitFor();
  const reopenedEdit = page.getByRole('textbox', { name: 'paper', exact: true });
  await reopenedEdit.fill((await reopenedEdit.inputValue()).replace('Revised paragraph.', 'Saved directly.'));
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  await view();
  assert.match(await manuscript('renamed.tex').inputValue(), /changed externally/);
  await page.getByRole('button', { name: /Compile Manuscript/ }).click();
  await page.locator('#status').getByText(/Sync pending: the original .tex file does not match/).waitFor();
  assert.equal(await tab(page, 'renamed.tex · Graph PDF').count(), 0);
  await node('paper').click();
  assert.match(await reopenedEdit.inputValue(), /Saved directly/);
  const remove = page.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  await page.getByRole('dialog', { name: 'Delete version?' }).getByRole('button', { name: 'Delete Version' }).click();
  await page.getByRole('button', { name: 'V2 · Active', exact: true }).waitFor();
  assert.equal(await v3.count(), 0);
  await remove.click();
  const confirmModule = page.getByRole('dialog', { name: 'Delete module?' });
  await confirmModule.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await node('paper').count(), 1);
  await remove.click();
  await confirmModule.getByRole('button', { name: 'Delete Module' }).click();
  await page.getByText(/Module deleted/).waitFor();
  assert.equal(await node('paper').count(), 0);
  assert.equal(await node('Part 2').count(), 1);
  assert.equal(await readFile(path.join(root, 'renamed.tex'), 'utf8'), `${source}\n% changed externally\n`);
});

test('splits and resets the rooted graph without changing manuscript bytes', { timeout: 65_000 }, async t => {
  const root = await fixture(t, 'manual-structure');
  const filename = path.join(root, 'manual.tex');
  const original = '\ufeffFirst 😀\r\nSecond β\r\nThird γ\r\nFourth δ\r\n';
  await writeFile(filename, original);
  const before = await stat(filename);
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
  const splitEdited = page.getByRole('dialog', { name: 'Split the edited text?' });
  await splitEdited.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await editor.inputValue(), `${saved}Unsaved draft`);
  await editor.fill(saved);
  await caret('Fourth δ', 3);
  await split.click();
  await tab(page, 'Part 2').waitFor();
  assert.equal(await node('Part 2', '1.1').getAttribute('aria-pressed'), 'true');
  assert.equal(await editor.inputValue(), 'Fourth δ\n');
  assert.equal(await node('Manuscript').count(), 1);
  assert.deepEqual((await readdir(root)).sort(), ['.latexdesk', 'manual.tex']);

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
  assert.equal(await graph.locator('.graph-wires path').count(), 4);
  await node('manual').click();
  assert.equal(await page.getByRole('button', { name: 'Merge with First Child' }).count(), 0);
  await node('Collapse Manuscript').click();
  assert.equal(await graph.locator('.graph-wires path').count(), 0);
  await node('Manuscript').click();
  await tab(page, 'manual.tex').waitFor();
  assert.equal((await editor.inputValue()).replace(/^\ufeff/, ''), saved.replace(/^\ufeff/, ''));
  await node('Reset Graph').click();
  const reset = page.getByRole('dialog', { name: 'Reset manuscript graph?' });
  await reset.getByRole('button', { name: 'Cancel' }).click();
  await node('Expand Manuscript').click();
  assert.equal(await graph.locator('.graph-wires path').count(), 4);
  await node('Reset Graph').click();
  await reset.getByRole('button', { name: 'Reset Graph' }).click();
  await page.getByText('Graph reset to one module. The assembled LaTeX is unchanged.').waitFor();
  assert.equal(await graph.locator('.graph-wires path').count(), 1);
  assert.equal(await node('Reset Graph').isDisabled(), true);
  assert.equal((await editor.inputValue()).replace(/^\ufeff/, ''), saved.replace(/^\ufeff/, ''));
  await node('Undo Last Structure Change').click();
  await node('Part 3').waitFor();
  assert.equal(await graph.locator('.graph-wires path').count(), 4);
  await node('Manuscript').click();
  assert.equal((await editor.inputValue()).replace(/^\ufeff/, ''), saved.replace(/^\ufeff/, ''));
  assert.deepEqual((await readdir(root)).sort(), ['.latexdesk', 'manual.tex']);
  assert.equal(await readFile(filename, 'utf8'), original);

  const after = await stat(filename);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  await node('Part 3').click();
  await editor.fill('Edited first line\nEdited lower line\n');
  await caret('Edited lower line', 5);
  await split.click();
  await page.getByRole('dialog', { name: 'Split this module?' }).getByRole('button', { name: 'Save and Split' }).click();
  await page.getByText('Split before line 2 using the edited version.').waitFor();
  assert.equal(await editor.inputValue(), 'Edited lower line\n');
  assert.equal(await readFile(filename, 'utf8'), original.replace('Second β\r\n', 'Edited first line\r\nEdited lower line\r\n'));
});

test('builds a manuscript from right-clicked modules and safely undoes placements', { timeout: 55_000 }, async t => {
  const root = await fixture(t, 'reverse-design');
  const filename = path.join(root, 'reverse.tex');
  await writeFile(filename, ONE_PAGE);
  const before = await stat(filename);
  const electron = await launch();
  t.after(() => electron.close());
  const page = await openFolder(electron, root);
  const panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  const menu = panel.getByRole('group', { name: 'Graph context actions' });
  const tray = panel.getByRole('region', { name: 'Unlinked Modules' });
  const editor = page.locator('#source');
  const original = panel.getByRole('button', { name: 'Manuscript', exact: true });
  const undo = panel.getByRole('button', { name: 'Undo Last Structure Change' });
  await page.getByRole('button', { name: 'reverse.tex', exact: true }).click();
  await original.waitFor();
  await panel.getByRole('group', { name: 'Module blocks' }).click({ button: 'right', position: { x: 215, y: 135 } });
  await menu.getByRole('button', { name: 'New Module…' }).click();
  const create = page.getByRole('dialog', { name: 'New Module' });
  await create.getByRole('textbox', { name: 'Module name' }).fill('Results');
  await create.getByRole('button', { name: 'Create Module' }).click();
  const unlinked = tray.getByRole('button', { name: 'Results', exact: true });
  await unlinked.waitFor();
  await tab(page, 'Results').waitFor();
  await editor.fill('New results.\n');
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
  assert.equal((await stat(filename)).mtimeMs, before.mtimeMs);

  await original.click();
  await waitReady(page);
  assert.equal(await editor.getAttribute('readonly'), null);
  await editor.evaluate(input => {
    const offset = input.value.indexOf('\\end{document}');
    input.focus();
    input.setSelectionRange(offset, offset);
  });
  await page.getByRole('button', { name: 'Split Before This Line' }).click();
  await panel.getByRole('button', { name: 'Part 2', exact: true }).waitFor();
  async function link(drag = false) {
    const dialog = page.getByRole('dialog', { name: 'Link Results' });
    const target = dialog.getByRole('combobox', { name: 'Target module' });
    if (drag) {
      const handle = tray.getByRole('button', { name: 'Link Results on canvas' });
      const closing = panel.getByRole('button', { name: 'Part 2', exact: true });
      await handle.scrollIntoViewIfNeeded();
      const from = await handle.boundingBox();
      const to = await closing.boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
      await panel.locator('.graph-target-hover').and(closing).waitFor();
      await page.mouse.up();
      assert.equal(await target.locator('option:checked').textContent(), '1.1 · Part 2');
    } else {
      await unlinked.click({ button: 'right' });
      await menu.getByRole('button', { name: 'Link to Manuscript…' }).click();
      await target.selectOption({ label: '1.1 · Part 2' });
    }
    await dialog.getByRole('combobox', { name: 'Placement' }).selectOption({ label: 'Before' });
    await dialog.getByText('Resulting order under 1 · reverse: Results → Part 2').waitFor();
    await dialog.getByRole('button', { name: 'Link Module' }).click();
  }
  await link(true);
  await page.getByText('Module linked to the manuscript.').waitFor();
  const compiledText = ONE_PAGE.replace('\\end{document}', 'New results.\n\\end{document}');
  assert.equal(await readFile(filename, 'utf8'), compiledText);
  await panel.getByRole('button', { name: 'Move Results on canvas' }).click();
  await original.click();
  const move = page.getByRole('dialog', { name: 'Move Results' });
  await move.getByText('Resulting order under Manuscript: reverse → Results').waitFor();
  await move.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await readFile(filename, 'utf8'), compiledText);
  await original.click();
  await waitReady(page);
  assert.equal(await editor.inputValue(), compiledText);
  await undo.click();
  await unlinked.waitFor();
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);

  const external = ONE_PAGE.replace('First page.', 'Outside revision.');
  await writeFile(filename, external);
  await link();
  await panel.getByText(/Sync pending: The .tex file changed outside the graph/).waitFor();
  await unlinked.waitFor({ state: 'hidden' });
  assert.equal(await readFile(filename, 'utf8'), external);
  await undo.click();
  await unlinked.waitFor();
  await page.getByText('Undid the placement. Manuscript sync is pending.').waitFor();
  assert.equal(await readFile(filename, 'utf8'), external);
});

test('places blocks freely, reroutes wires during a drag, and reconnects a selected wire', { timeout: 55_000 }, async t => {
  const root = await fixture(t, 'free-canvas');
  const filename = path.join(root, 'canvas.tex');
  await writeFile(filename, ONE_PAGE);
  const electron = await launch();
  t.after(() => electron.close());
  const page = await openFolder(electron, root);
  const panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  const view = panel.getByRole('group', { name: 'Module blocks' });
  const node = name => panel.getByRole('button', { name, exact: true });
  const editor = page.locator('#source');
  await page.getByRole('button', { name: 'canvas.tex', exact: true }).click();
  await node('Manuscript').waitFor();
  await waitReady(page);
  await view.dblclick({ position: { x: 220, y: 110 } });
  const create = page.getByRole('dialog', { name: 'New Module' });
  await create.getByRole('textbox', { name: 'Module name' }).fill('Note');
  await create.getByRole('button', { name: 'Create Module' }).click();
  await tab(page, 'Note').waitFor();
  const note = node('Note');
  const noteBlock = note.locator('..');
  const origin = await noteBlock.getAttribute('style');
  assert.match(origin, /left: 15[5-9]px; top: 7[7-9]px;/);
  await editor.fill('% Canvas note\n');
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  await node('Link Note on canvas').click();
  await node('canvas').click();
  await page.getByRole('dialog', { name: 'Link Note' }).getByRole('button', { name: 'Link Module' }).click();
  await page.getByText('Module linked to the manuscript.').waitFor();
  assert.equal(await noteBlock.getAttribute('style'), origin);
  const linkedText = ONE_PAGE + '% Canvas note\n';
  assert.equal(await readFile(filename, 'utf8'), linkedText);
  const graphId = await note.getAttribute('data-module');
  const hit = panel.locator(`.graph-wire-hit[data-child="${graphId}"]`);
  const wireBefore = await hit.getAttribute('d');

  const from = await note.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 34, from.y + from.height / 2 + 100, { steps: 7 });
  assert.notEqual(await hit.getAttribute('d'), wireBefore);
  await page.mouse.up();
  await waitReady(page);
  const moved = await noteBlock.getAttribute('style');
  assert.notEqual(moved, origin);
  await node('Refresh graph').click();
  await note.waitFor();
  assert.equal(await noteBlock.getAttribute('style'), moved);
  assert.equal(await readFile(filename, 'utf8'), linkedText);
  await node('Zoom graph out').click();
  await panel.getByRole('button', { name: /Reset graph zoom \(83%\)/ }).click();

  const wirePoint = await hit.evaluate(path => {
    const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(wirePoint.x, wirePoint.y);
  const reconnect = node('Reconnect wire to Note');
  await reconnect.waitFor();
  const start = await reconnect.boundingBox();
  const dest = await node('Manuscript').boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, { steps: 8 });
  await panel.locator('.graph-target-hover').and(node('Manuscript')).waitFor();
  await page.mouse.up();
  const move = page.getByRole('dialog', { name: 'Move Note' });
  assert.equal(await move.getByRole('combobox', { name: 'Target module' }).locator('option:checked').textContent(), 'Manuscript');
  await move.getByRole('combobox', { name: 'Child position' }).selectOption('0');
  await move.getByRole('button', { name: 'Move Module' }).click();
  await page.getByText('Module placement saved.').waitFor();
  assert.equal(await readFile(filename, 'utf8'), '% Canvas note\n' + ONE_PAGE);
  assert.equal(await noteBlock.getAttribute('style'), moved);
});

test('link and undo preserve an unsaved original manuscript draft', { timeout: 45_000 }, async t => {
  const root = await fixture(t, 'reverse-design-draft');
  const filename = path.join(root, 'draft.tex');
  await writeFile(filename, ONE_PAGE);
  const electron = await launch();
  t.after(async () => {
    await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await electron.close();
  });
  const page = await openFolder(electron, root);
  const panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  const editor = page.locator('#source');
  await page.getByRole('button', { name: 'draft.tex', exact: true }).click();
  await panel.getByRole('button', { name: 'New Module…', exact: true }).press('Enter');
  const create = page.getByRole('dialog', { name: 'New Module' });
  await create.getByRole('textbox', { name: 'Module name' }).fill('Lead');
  await create.getByRole('button', { name: 'Create Module' }).click();
  await tab(page, 'Lead').waitFor();
  await editor.fill('% Graph module\n');
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByText('Saved the selected version.').waitFor();
  const original = panel.getByRole('button', { name: 'Manuscript', exact: true });
  await original.click();
  const draft = ONE_PAGE.replace('First page.', 'Unsaved original draft.');
  await editor.fill(draft);
  await panel.getByRole('region', { name: 'Unlinked Modules' }).getByRole('button', { name: 'Lead', exact: true }).click();
  const connector = panel.getByRole('button', { name: 'Link Lead on canvas' });
  await connector.press('Enter');
  await panel.getByText(/Choose a target block for Lead/).waitFor();
  await connector.press('Escape');
  await panel.getByText(/Drag blocks to arrange them/).waitFor();
  await connector.press('Enter');
  await original.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Link Lead' });
  await dialog.getByRole('combobox', { name: 'Child position' }).selectOption('0');
  await dialog.getByRole('button', { name: 'Link Module' }).click();
  await panel.getByText(/Sync pending: The original tab has unsaved edits/).waitFor();
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
  await original.click();
  await waitReady(page);
  assert.equal(await editor.inputValue(), draft);
  await panel.getByRole('button', { name: 'Undo Last Structure Change' }).click();
  await panel.getByRole('region', { name: 'Unlinked Modules' }).getByRole('button', { name: 'Lead', exact: true }).waitFor();
  await original.click();
  await waitReady(page);
  assert.equal(await editor.inputValue(), draft);
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
});

test('keeps unsaved original-tab edits and syncs only after explicit confirmation', { timeout: 45_000 }, async t => {
  const root = await fixture(t, 'held-original');
  const filename = path.join(root, 'held.tex');
  await writeFile(filename, ONE_PAGE);
  const electron = await launch();
  t.after(async () => {
    await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await electron.close();
  });
  const page = await openFolder(electron, root);
  const panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  const editor = page.locator('#source');
  await page.getByRole('button', { name: 'held.tex', exact: true }).click();
  const module = panel.getByRole('button', { name: 'held', exact: true });
  await module.waitFor();
  const draft = ONE_PAGE.replace('First page.', 'Original tab draft.');
  const saved = ONE_PAGE.replace('First page.', 'Saved module edit.');
  await editor.fill(draft);
  await module.click();
  await editor.fill(saved);
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await panel.getByText(/Sync pending: The original tab has unsaved edits/).waitFor();
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
  await panel.getByRole('button', { name: 'Manuscript', exact: true }).click();
  assert.equal(await editor.inputValue(), draft);
  await panel.getByRole('button', { name: 'Sync Manuscript', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Sync manuscript?' });
  await review.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await editor.inputValue(), draft);
  await panel.getByRole('button', { name: 'Sync Manuscript', exact: true }).click();
  await review.getByRole('button', { name: 'Sync Manuscript', exact: true }).click();
  await panel.getByText('Synced to the original .tex file.').waitFor();
  assert.equal(await editor.inputValue(), saved);
  assert.equal(await readFile(filename, 'utf8'), saved);
  await module.click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete module?' }).getByRole('button', { name: 'Delete Module' }).click();
  await page.getByText(/Module deleted/).waitFor();
  assert.equal(await readFile(filename, 'utf8'), '');
});

test('upgrades a divergent graph without writing until the first sync is approved', { timeout: 45_000 }, async t => {
  const base = await fixture(t, 'legacy-sync');
  const root = path.join(base, 'Research');
  const profile = path.join(base, 'Profile');
  await mkdir(root);
  await mkdir(profile);
  const filename = path.join(root, 'legacy.tex');
  await writeFile(filename, ONE_PAGE);
  const { createHash } = require('node:crypto');
  const { DatabaseSync } = require('node:sqlite');
  const { GraphStore } = require('../app/project/store.cjs');
  const database = path.join(profile, 'manuscripts.sqlite');
  const store = new GraphStore(database);
  const revision = createHash('sha256').update(ONE_PAGE).digest('hex');
  const project = store.import(await require('node:fs/promises').realpath(root), 'legacy.tex', { revision, source: ONE_PAGE });
  const [module] = store.state(project, revision).modules;
  const graphText = ONE_PAGE.replace('First page.', 'Legacy graph edit.');
  store.saveVersion(project, module.id, module.active_version_id, ONE_PAGE, graphText);
  store.import(path.join(base, 'Other Project'), 'unrelated.tex', { revision, source: ONE_PAGE });
  store.close();
  const legacy = new DatabaseSync(database);
  legacy.exec(`DROP TABLE module_positions; DROP INDEX one_root_per_manuscript; ALTER TABLE modules DROP COLUMN unlinked;
    CREATE UNIQUE INDEX one_root_per_manuscript ON modules(manuscript_id) WHERE parent_id IS NULL;
    DROP TABLE materials; DROP TABLE project_settings; ALTER TABLE versions DROP COLUMN label;
    ALTER TABLE manuscripts DROP COLUMN synced_revision; ALTER TABLE manuscripts DROP COLUMN managed; PRAGMA user_version = 4;`);
  legacy.close();
  const originalDatabase = await readFile(database);

  const electron = await launch(profile);
  t.after(() => electron.close());
  const page = await openFolder(electron, root);
  await page.getByRole('button', { name: 'legacy.tex', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Manuscript graph' });
  await panel.getByText(/This graph has not synced to its original file yet/).waitFor();
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
  const sync = panel.getByRole('button', { name: 'Sync Manuscript', exact: true });
  const approve = page.getByRole('dialog', { name: 'Sync manuscript?' }).getByRole('button', { name: 'Sync Manuscript', exact: true });
  await sync.click();
  const outside = `${ONE_PAGE}\n% Outside edit`;
  await writeFile(filename, outside);
  await approve.click();
  await panel.getByText(/The .tex file changed outside the graph/).waitFor();
  assert.equal(await readFile(filename, 'utf8'), outside);
  await writeFile(filename, ONE_PAGE);
  await panel.getByRole('button', { name: 'Refresh graph' }).click();
  await sync.click();
  await approve.click();
  await panel.getByText('Synced to the original .tex file.').waitFor();
  assert.equal(await readFile(filename, 'utf8'), graphText);
  assert.equal(await page.locator('#source').inputValue(), graphText);
  const local = new DatabaseSync(path.join(root, '.latexdesk', 'project.sqlite'), { readOnly: true });
  assert.deepEqual(local.prepare('SELECT workspace, file FROM manuscripts').all().map(row => [row.workspace, row.file]), [['.', 'legacy.tex']]);
  local.close();
  assert.deepEqual(await readFile(database), originalDatabase);
});

test('renames modules and individual versions without saving or changing manuscript text', { timeout: 45_000 }, async t => {
  const base = await fixture(t, 'graph-names');
  const root = path.join(base, 'Research');
  const profile = path.join(base, 'Profile');
  await mkdir(root);
  await mkdir(profile);
  const filename = path.join(root, 'paper.tex');
  await writeFile(filename, ONE_PAGE);
  const before = await stat(filename);
  let electron = await launch(profile);
  t.after(async () => {
    await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await electron.close();
  });
  let page = await openFolder(electron, root);
  const graph = () => page.getByRole('complementary', { name: 'Manuscript graph' });
  await page.getByRole('button', { name: 'paper.tex', exact: true }).click();
  await graph().getByRole('button', { name: 'paper', exact: true }).click();
  await page.getByRole('button', { name: 'Add New Version' }).click();
  await page.getByRole('button', { name: 'V2', exact: true }).waitFor();
  const draft = `${ONE_PAGE}\n% Unsaved draft`;
  await page.locator('#source').fill(draft);
  const moduleName = page.locator('#module-name-editor').getByRole('button', { name: 'paper', exact: true });
  await moduleName.click();
  const moduleInput = page.getByRole('textbox', { name: 'Module name', exact: true });
  await moduleInput.fill('Discard this name');
  await moduleInput.press('Escape');
  await moduleName.waitFor();
  const rename = async (trigger, kind, from, name) => {
    await trigger.click();
    const input = page.getByRole('textbox', { name: `${kind} name`, exact: true });
    assert.equal(await input.inputValue(), from);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await input.fill(name);
    await input.press('Enter');
    await page.getByText(`${kind} renamed to ${name}.`, { exact: true }).waitFor();
  };
  await rename(moduleName, 'Module', 'paper', 'Introduction');
  await rename(page.getByRole('button', { name: 'V2', exact: true }), 'Version', 'V2', 'Short draft');
  await graph().getByRole('button', { name: 'Introduction', exact: true }).waitFor();
  await tab(page, 'Introduction (modified)').waitFor();
  await page.getByRole('button', { name: 'V1 · Active', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Activate Short draft', exact: true }).waitFor();
  assert.equal(await page.locator('#source').inputValue(), draft);
  assert.equal(await readFile(filename, 'utf8'), ONE_PAGE);
  assert.equal((await stat(filename)).ino, before.ino);

  await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await electron.close();
  electron = await launch(profile);
  page = await electron.firstWindow();
  await graph().getByRole('button', { name: 'Introduction', exact: true }).click();
  await page.getByRole('button', { name: 'Short draft', exact: true }).click();
  assert.equal(await page.locator('#source').inputValue(), ONE_PAGE);
});

test('keeps graph history and non-compiling materials with a moved project', { timeout: 45_000 }, async t => {
  const base = await fixture(t, 'portable-project');
  const original = path.join(base, 'Research');
  const moved = path.join(base, 'Moved Research');
  await mkdir(original);
  await writeFile(path.join(original, 'paper.tex'), ONE_PAGE);
  let electron = await launch();
  t.after(() => electron.close());
  let page = await openFolder(electron, original);
  const graph = () => page.getByRole('complementary', { name: 'Manuscript graph' });
  await page.getByRole('button', { name: 'paper.tex', exact: true }).click();
  await graph().getByRole('button', { name: 'paper', exact: true }).click();
  const version = ONE_PAGE.replace('First page.', 'Portable draft.');
  await page.locator('#source').fill(version);
  await page.getByRole('button', { name: 'Add New Version' }).click();
  await page.getByRole('button', { name: 'V2', exact: true }).waitFor();

  await fileMenu(electron, 'New Material…');
  const dialog = page.getByRole('dialog', { name: 'New Material' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('notes');
  await dialog.getByRole('button', { name: 'Create Material' }).click();
  await tab(page, 'notes.tex').waitFor();
  assert.equal(await page.locator('#compile').isDisabled(), true);
  await page.locator('#source').fill('Literature notes.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved notes.tex', { exact: true }).waitFor();
  await fileMenu(electron, 'Rename File…');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('background');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByText('Renamed to background.tex', { exact: true }).waitFor();
  await electron.close();
  await rename(original, moved);

  electron = await launch();
  page = await openFolder(electron, moved);
  await page.getByRole('button', { name: 'background.tex', exact: true }).click();
  await page.getByText('Material · not compiled').waitFor();
  assert.equal(await page.locator('#source').inputValue(), 'Literature notes.');
  assert.equal(await page.locator('#compile').isDisabled(), true);
  const checks = await page.evaluate(async () => [
    await window.latexDesk.graph.state('background.tex'),
    await window.latexDesk.compile('background.tex', ''),
  ]);
  assert.match(checks[0].error, /not manuscripts/);
  assert.match(checks[1].error, /not compile targets/);
  await page.getByRole('button', { name: 'paper.tex', exact: true }).click();
  await graph().getByRole('button', { name: 'paper', exact: true }).click();
  await page.getByRole('button', { name: 'V2', exact: true }).click();
  assert.equal(await page.locator('#source').inputValue(), version);
  assert.equal(await readFile(path.join(moved, 'paper.tex'), 'utf8'), ONE_PAGE);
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
  const rootMenu = ['New File…', 'New Material…', 'New Folder…', 'Reveal in Finder'];
  const folderMenu = ['New File…', 'New Material…', 'New Folder…', 'Rename…', 'Reveal in Finder'];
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
