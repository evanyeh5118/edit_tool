"""Compile snapshots only through an explicitly configured, isolated runner."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4

from .macos_tex import compile_macos
from .store import Conflict, Graph


# Only static commands here. Paths arrive as positional arguments, not shell code.
COMPILE = '''
set -eu
cd "$1"
export HOME="$1" TEXMFVAR="$1/texmf-var" TEXMFCONFIG="$1/texmf-config"
export openin_any=p openout_any=p
if [ "$#" -gt 1 ]; then cp "$2" main.tex; fi
if latexmk -norc -bibtex- -pdf -pdflatex='pdflatex -no-shell-escape %O %S' -interaction=nonstopmode -halt-on-error -file-line-error main.tex > build.log 2>&1; then
    tail -c 32768 build.log >&2
    test -f main.pdf
    test "$(wc -c < main.pdf)" -le 16777216
    exec cat main.pdf
else
    tail -c 32768 build.log >&2
    exit 1
fi
'''


class Builds:
    def __init__(self, store, directory: Path, image: str | None, runner: str | None = None):
        self.store, self.directory, self.image = store, directory.resolve(), image
        self.runner = runner or ('docker' if image else 'disabled')
        if self.runner not in ('disabled', 'docker', 'macos'):
            raise ValueError('EDITOR_TEX_RUNNER must be macos, docker, or disabled.')
        self.configured_toolchain = (image or 'docker (not configured)') if self.runner == 'docker' else self.runner
        self.directory.mkdir(parents=True, exist_ok=True)
        self.worker = Lock()

    def reset_interrupted(self):
        with self.store.session(write=True) as db:
            db.execute("UPDATE builds SET status = 'failed', log = 'Build interrupted by application restart.' WHERE status IN ('queued', 'running')")

    def enqueue(self, db, project_id, root):
        if db.execute("SELECT COUNT(*) FROM builds WHERE status IN ('queued', 'running')").fetchone()[0] >= 2:
            raise Conflict('The compile queue is full. Wait for an existing build to finish.')
        graph = Graph(db)
        graph.root_version(project_id, root)
        assembly = graph.assemble(root, map_lines=True)
        id = uuid4().hex
        fingerprint = hashlib.sha256(assembly.source.encode()).hexdigest()
        db.execute('INSERT INTO builds(id, project_id, root_version_id, fingerprint, toolchain, status) VALUES (?, ?, ?, ?, ?, ?)',
                   (id, project_id, root, fingerprint, self.configured_toolchain, 'queued'))
        return id, assembly

    def run(self, id, assembly):
        with self.worker:
            self._run(id, assembly)

    def _docker(self, id, source):
        docker = shutil.which('docker')
        if not self.image or not docker:
            raise RuntimeError('The Docker PDF runner requires Docker and a local TeX image via EDITOR_TEX_IMAGE. No unrestricted fallback is used.')
        inspected = subprocess.run([docker, 'image', 'inspect', '--format', '{{.Id}}', '--', self.image], capture_output=True, timeout=10)
        toolchain = inspected.stdout.decode(errors='replace').strip()
        if inspected.returncode or not re.fullmatch(r'sha256:[0-9a-f]{64}', toolchain):
            raise RuntimeError('The configured TeX image is not available locally. Pull or build it before compiling.')
        name = f'writing-build-{id}'
        try:
            result = subprocess.run([
                docker, 'run', '--rm', '--name', name, '--pull=never', '--network=none', '--read-only',
                '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--log-driver=none',
                '--memory=512m', '--memory-swap=512m', '--cpus=1', '--pids-limit=64',
                '--tmpfs=/work:rw,noexec,nosuid,nodev,size=96m,mode=1777',
                '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777',
                '--mount', f'type=bind,source={source},target=/input.tex,readonly',
                '--entrypoint=/bin/sh', toolchain, '-c', COMPILE, 'compile', '/work', '/input.tex',
            ], capture_output=True, timeout=90)
        finally:
            try:
                subprocess.run([docker, 'rm', '-f', name], capture_output=True, timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                pass
        return result, toolchain

    def _run(self, id, assembly):
        toolchain = self.configured_toolchain
        with self.store.session(write=True) as db:
            db.execute("UPDATE builds SET status = 'running' WHERE id = ?", (id,))
        try:
            if self.runner == 'disabled':
                raise RuntimeError('PDF builds are disabled. Configure the macOS or Docker runner in the setup guide. No unrestricted fallback is used.')
            with TemporaryDirectory(prefix='writing-', dir=self.directory) as temp:
                source = Path(temp) / 'main.tex'
                source.write_bytes(assembly.source.encode())
                source.chmod(0o444)
                result, toolchain = compile_macos(source.parent, COMPILE) if self.runner == 'macos' else self._docker(id, source)
                log = result.stderr[-32768:].decode(errors='replace')
                if result.returncode == 0 and result.stdout.startswith(b'%PDF-'):
                    candidate = Path(temp) / 'result.pdf'
                    candidate.write_bytes(result.stdout)
                    candidate.replace(self.directory / f'{id}.pdf')
                    status = 'succeeded'
                else:
                    status = 'failed'
                    log = log or 'The isolated compiler did not produce a PDF.'
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
            status, log = 'failed', str(error)
        diagnostics = []
        for match in re.finditer(r'(?m)^\.?/?main\.tex:(\d+): (.+)$', log):
            line = int(match[1])
            if len(diagnostics) >= 20:
                break
            ranges = [entry for entry in assembly.line_map if entry['start_line'] <= line <= entry['end_line']][:20]
            locations = [{**entry, 'local_line': line - entry['start_line'] + 1} for entry in ranges]
            diagnostics.append(dict(line=line, message=match[2], locations=locations))
        with self.store.session(write=True) as db:
            db.execute('UPDATE builds SET status = ?, log = ?, toolchain = ?, diagnostics = ? WHERE id = ?',
                       (status, log, toolchain, json.dumps(diagnostics), id))
