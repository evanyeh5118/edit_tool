'use strict';

const { spawn } = require('node:child_process');
const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');

const SOURCE_LIMIT = 1024 * 1024;
const PDF_LIMIT = 16 * 1024 * 1024;
const LOG_LIMIT = 32768;
const SANDBOX = `
(version 1)
(deny default)
(allow process-fork)
(allow process-exec
    (literal (param "PDFTEX") (param "LATEXMK"))
    (literal "/bin/sh" "/bin/bash" "/bin/cat" "/usr/bin/env" "/usr/bin/perl" "/usr/bin/tail" "/usr/bin/wc"))
(allow sysctl-read)
(allow file-read*
    (subpath (param "WORK"))
    (subpath (param "TEX_ROOT"))
    (subpath "/System/Library" "/usr/lib" "/usr/share/locale")
    (literal "/" "/bin/sh" "/bin/bash" "/bin/cat" "/usr/bin/env" "/usr/bin/perl" "/usr/bin/tail" "/usr/bin/wc"
             "/dev/null" "/dev/urandom" "/private/etc/localtime" "/private/var/select/sh"))
(allow file-read-metadata
    (literal "/" "/bin" "/usr" "/usr/bin" "/usr/local" "/usr/local/texlive" "/System" "/dev"))
(allow file-write* (subpath (param "WORK")) (literal "/dev/null"))
(deny file-write* (literal (param "INPUT")))
(deny network*)`;

// No document text becomes part of the command. main.tex is the only input.
const COMPILE = `
set -eu
ulimit -t 40
ulimit -f 65536
ulimit -n 128
export TEXMFVAR="$HOME/texmf-var" TEXMFCONFIG="$HOME/texmf-config"
export openin_any=p openout_any=p
if latexmk -norc -bibtex- -pdf -pdflatex='pdflatex -no-shell-escape %O %S' \\
  -interaction=nonstopmode -halt-on-error -file-line-error main.tex > build.log 2>&1; then
    tail -c ${LOG_LIMIT} build.log >&2
    test -f main.pdf
    test "$(wc -c < main.pdf)" -le ${PDF_LIMIT}
    exec cat main.pdf
else
    tail -c ${LOG_LIMIT} build.log >&2
    exit 1
fi`;

async function tools() {
  if (process.platform !== 'darwin') throw new Error('The LaTeX compiler is supported on macOS only.');
  const bin = '/Library/TeX/texbin';
  try {
    const [realBin, latexmk, pdftex] = await Promise.all([
      realpath(bin), realpath(path.join(bin, 'latexmk')), realpath(path.join(bin, 'pdflatex')),
    ]);
    const root = path.dirname(path.dirname(realBin));
    if (path.dirname(root) !== '/usr/local/texlive' || !latexmk.startsWith(`${root}/`) || !pdftex.startsWith(`${realBin}/`)) {
      throw new Error('Unsupported MacTeX installation');
    }
    return { bin: realBin, latexmk, pdftex, root };
  } catch {
    throw new Error('Install MacTeX (or BasicTeX with latexmk) so that latexmk and pdflatex are in /Library/TeX/texbin.');
  }
}

function run(work, tex, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/sandbox-exec', [
      '-D', `WORK=${work}`, '-D', `INPUT=${path.join(work, 'main.tex')}`,
      '-D', `TEX_ROOT=${tex.root}`, '-D', `LATEXMK=${tex.latexmk}`, '-D', `PDFTEX=${tex.pdftex}`,
      '-p', SANDBOX, '/bin/bash', '-c', COMPILE,
    ], {
      cwd: work, env: { PATH: `${tex.bin}:/usr/bin:/bin`, HOME: work, TMPDIR: work, LANG: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let stopped;
    const stop = (message) => {
      stopped ??= message;
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
      }
    };
    const abort = () => stop('Compilation cancelled.');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(() => stop('Compilation exceeded the time limit.'), 60_000);
    const chunks = [];
    let bytes = 0;
    let log = Buffer.alloc(0);
    let launchError;
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > PDF_LIMIT) stop('The PDF exceeded the 16 MiB preview limit.');
      else chunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => { log = Buffer.concat([log, chunk]).subarray(-LOG_LIMIT); });
    child.on('error', (error) => { launchError = error; });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (launchError) return reject(new Error(`Could not start the macOS sandbox: ${launchError.message}`));
      if (stopped) return reject(new Error(stopped));
      const diagnostic = log.toString('utf8').trim();
      const pdf = Buffer.concat(chunks);
      if (code !== 0 || pdf.subarray(0, 5).toString() !== '%PDF-') {
        return reject(new Error(diagnostic || 'MacTeX did not produce a preview PDF inside the sandbox.'));
      }
      resolve(pdf);
    });
  });
}

async function compileLatex(source, { signal } = {}) {
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > SOURCE_LIMIT) {
    throw new Error('Enter a nonempty LaTeX document (up to 1 MiB).');
  }
  const tex = await tools();
  signal?.throwIfAborted();
  const work = await mkdtemp(path.join(await realpath(tmpdir()), 'latex-desk-'));
  try {
    await writeFile(path.join(work, 'main.tex'), source, { mode: 0o400 });
    return await run(work, tex, signal);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

module.exports = { compileLatex };
