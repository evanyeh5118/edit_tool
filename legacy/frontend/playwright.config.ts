import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default defineConfig({
  testDir: './e2e',
  use: {
    baseURL: 'http://127.0.0.1:8081',
    launchOptions: { executablePath: process.env.EDITOR_TEST_CHROME },
  },
  webServer: {
    cwd: '..',
    command: '.venv/bin/python -m uvicorn backend.api:app --host 127.0.0.1 --port 8081',
    url: 'http://127.0.0.1:8081/api/projects',
    env: {
      EDITOR_DATA_DIR: mkdtempSync(join(tmpdir(), 'latex-editor-e2e-')),
      EDITOR_TEX_RUNNER: process.env.EDITOR_TEX_RUNNER ?? '',
      EDITOR_TEX_IMAGE: process.env.EDITOR_TEX_IMAGE ?? '',
    },
  },
});
