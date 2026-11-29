import { expect, test } from '@playwright/test';

function tinyPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
    '<< /Length 21 >>\nstream\n15 15 70 70 re 0 g f\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('drills into a pinned child, branches and adopts, and can reopen the project', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Create nested demo' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  const head = page.locator('.writing code');
  const previous = await head.innerText();
  await page.getByRole('button', { name: /Open Introduction/ }).click();
  await page.getByRole('button', { name: /Open Motivation/ }).click();
  const source = page.locator('.cm-content');
  await expect(source).toHaveText('Writing is iterative.');
  await source.fill('This revision improves motivation.');
  await page.getByLabel('Version title').fill('Improved motivation');
  await page.getByRole('button', { name: 'Save version candidate' }).click();
  await expect(page.getByRole('heading', { name: /Improved motivation/ })).toBeVisible();
  await expect(head).toHaveText(previous);
  await page.getByRole('button', { name: 'Adopt into manuscript' }).click();
  await expect(head).not.toHaveText(previous);
  await expect(page.getByRole('navigation', { name: 'Workspace breadcrumbs' }).getByText('Motivation')).toBeVisible();
  await expect(page.getByText('Pinned version', { exact: true })).toBeVisible();
  await expect(source).toHaveText('This revision improves motivation.');
  await page.getByRole('button', { name: 'All projects' }).click();
  await page.getByRole('button', { name: 'Paper (demo)', exact: true }).click();
  await page.getByRole('button', { name: /Open Introduction/ }).click();
  await page.getByRole('button', { name: /Open Motivation/ }).click();
  await expect(source).toHaveText('This revision improves motivation.');
  expect(errors).toEqual([]);
});

test('decomposes an explicit CodeMirror range and drills into it', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Project title').fill('Range test');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByText('Decompose into nested units', { exact: true }).click();
  const firstLine = page.locator('.cm-line').first();
  await firstLine.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByLabel('Range name').fill('Preamble');
  await page.getByRole('button', { name: 'Add selected range' }).click();
  await page.getByRole('button', { name: 'Save decomposed candidate' }).click();
  await page.getByRole('button', { name: /Open Preamble/ }).click();
  await expect(page.locator('.cm-content')).toHaveText('\\documentclass{article}');
});

test('renders a successful PDF, ignores a superseded result, and keeps the PDF when a new build fails', async ({ page }) => {
  let count = 0;
  let root = '';
  let slowStarted = false;
  let releaseSlow!: () => void;
  const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
  await page.route('**/api/projects/*/builds', route => {
    root = route.request().postDataJSON().root_version_id;
    return route.fulfill({ status: 202, json: { id: String(++count) } });
  });
  await page.route(/\/api\/builds\/[1-3]$/, async route => {
    const id = route.request().url().split('/').at(-1);
    if (id === '1') { slowStarted = true; await slow; }
    await route.fulfill({ json: { id, root_version_id: root, status: id === '3' ? 'failed' : 'succeeded', log: 'Test build failure', diagnostics: [] } });
  });
  await page.route('**/api/builds/2/pdf', route => route.fulfill({ contentType: 'application/pdf', body: tinyPdf() }));
  await page.goto('/');
  await page.getByLabel('Project title').fill('Preview test');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('button', { name: 'Compile PDF' }).click();
  await expect.poll(() => slowStarted).toBe(true);
  await page.getByRole('button', { name: 'Start new build' }).click();
  await expect(page.getByText('Page 1 / 1')).toBeVisible();
  await expect.poll(() => page.locator('canvas').evaluate((element: HTMLCanvasElement) => {
    const ctx = element.getContext('2d')!;
    return [...ctx.getImageData(70, 70, 1, 1).data];
  })).toEqual([0, 0, 0, 255]);
  releaseSlow();
  await page.getByRole('button', { name: 'Compile PDF' }).click();
  await expect(page.getByText(/Stale preview/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open', exact: true })).toHaveAttribute('href', '/api/builds/2/pdf');
  await expect(page.getByText('Test build failure')).toBeVisible();
});

test('compiles and previews the complete paper from the Motivation workspace', async ({ page }) => {
  test.skip(process.env.EDITOR_TEX_RUNNER !== 'macos' && !process.env.EDITOR_TEX_IMAGE, 'Requires an isolated TeX runner');
  await page.goto('/');
  await page.getByRole('button', { name: 'Create nested demo' }).click();
  await page.getByRole('button', { name: /Open Introduction/ }).click();
  await page.getByRole('button', { name: /Open Motivation/ }).click();
  const expected = await page.locator('.writing code').innerText();
  await page.getByRole('button', { name: 'Compile PDF' }).click();
  await expect(page.getByText(`Build for ${expected}: succeeded`)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Page 1 / 1')).toBeVisible();
  const pdf = await page.getByRole('link', { name: 'Open', exact: true }).getAttribute('href');
  const download = await page.request.get(pdf!);
  expect(download.ok()).toBe(true);
  expect((await download.body()).subarray(0, 5).toString()).toBe('%PDF-');
  await expect(page.locator('.cm-content')).toHaveText('Writing is iterative.');
});
