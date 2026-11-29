"""Opt-in MacTeX runner. Never invoke TeX if the macOS sandbox is unavailable."""
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import sys


SANDBOX = '''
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
(deny network*)
'''

LIMITS = '''
set -eu
ulimit -t 40
ulimit -f 65536
ulimit -n 128
'''


def compile_macos(work: Path, command: str):
    launcher = Path('/usr/bin/sandbox-exec')
    texbin = Path('/Library/TeX/texbin')
    if sys.platform != 'darwin' or not launcher.is_file() or not (texbin / 'latexmk').is_file() or not (texbin / 'pdflatex').is_file():
        raise RuntimeError('The macOS PDF runner needs sandbox-exec and MacTeX (or BasicTeX with latexmk). No unrestricted fallback is used.')
    texbin = texbin.resolve()
    texroot = texbin.parent.parent
    latexmk = (texbin / 'latexmk').resolve()
    pdftex = (texbin / 'pdflatex').resolve()
    if texroot.parent != Path('/usr/local/texlive') or not latexmk.is_relative_to(texroot) or not pdftex.is_relative_to(texbin):
        raise RuntimeError('The MacTeX installation layout is not supported.')
    toolchain = f'macos:{texroot.name}:' + hashlib.sha256(latexmk.read_bytes() + pdftex.read_bytes()).hexdigest()
    work = work.resolve()
    args = [str(launcher), '-D', f'WORK={work}', '-D', f'TEX_ROOT={texroot}', '-D', f'INPUT={work / "main.tex"}',
            '-D', f'PDFTEX={pdftex}', '-D', f'LATEXMK={latexmk}', '-p', SANDBOX,
            '/bin/bash', '-c', LIMITS + command, 'compile', str(work)]
    # Do not expose the host shell environment or TeX configuration to the compiler.
    env = {'PATH': f'{texbin}:/usr/bin:/bin', 'HOME': str(work), 'TMPDIR': str(work), 'LANG': 'C'}
    with subprocess.Popen(args, cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, start_new_session=True) as process:
        try:
            pdf, log = process.communicate(timeout=90)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.communicate()
            raise RuntimeError('The macOS PDF build exceeded the time limit.') from None
        return subprocess.CompletedProcess(args, process.returncode, pdf, log), toolchain
