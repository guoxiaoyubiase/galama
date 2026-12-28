"""Build an installable local marketplace from a fixed list of release files."""
import hashlib
import json
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / 'plugins/galama'
PACKAGE = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
PREFIX = 'galama-' + PACKAGE['version']
TOP = [
    '.claude-plugin/marketplace.json', 'Install-galama.cmd', 'LICENSE', 'README.md',
    'docs/computer-use.md', 'docs/testing.md',
    'integration/README.md', 'integration/win7-logo.patch',
    *('docs/screens/' + name + '.png' for name in (
        'desktop', 'plan', 'work', 'settings', 'monitor', 'revision',
        'nudge', 'activity', 'activity-wide', 'follow-revision', 'sequence', 'computer',
        'self-check', 'reminders',
        'luna-changes', 'luna-rechecked', 'luna-revision')),
]
RUNTIME = [
    '.zcode-plugin/plugin.json', 'package.json', 'extension.js', 'view.html',
    'LICENSE', 'NOTICE.md', 'galama-monitor.cmd', 'monitor/Monitor.cs',
    'desktop/Control.cs', 'desktop/Diagnostic.cs',
    *('art/' + key + '.png' for key in ('glm', 'focus', 'study', 'success')),
    *('lib/' + key + '.js' for key in ('activity', 'computer', 'documents', 'native',
                                        'ledger', 'manager', 'portraits', 'review', 'sessions', 'spec')),
    *('vendor/minimax/' + key for key in ('done-checks.ts', 'done-checks.js', 'LICENSE', 'NOTICE')),
]


def release_bytes(name: str) -> bytes:
    path = ROOT / name
    if path.resolve() != path or not path.is_file():
        raise ValueError(f'Invalid release path {name}')
    data = path.read_bytes()
    if path.suffix != '.png':
        data = data.replace(b'\r\n', b'\n')
        if path.suffix == '.cmd':
            data = data.replace(b'\n', b'\r\n')
    return data


def main() -> None:
    subprocess.run(['node', 'scripts/check.mjs'], cwd=ROOT, check=True)
    actual = {p.relative_to(PLUGIN).as_posix() for p in PLUGIN.rglob('*') if p.is_file()}
    if set(RUNTIME) != actual:
        raise ValueError('Check the plugin file list: ' + ', '.join(sorted(actual ^ set(RUNTIME))))
    paths = sorted(TOP + ['plugins/galama/' + s for s in RUNTIME])
    out = ROOT / 'dist' / (PREFIX + '.zip')
    out.parent.mkdir(exist_ok=True)
    tmp = out.with_suffix('.zip.tmp')
    with zipfile.ZipFile(tmp, 'w') as z:
        for name in paths:
            info = zipfile.ZipInfo(PREFIX + '/' + name, date_time=(2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_STORED if name.endswith('.png') else zipfile.ZIP_DEFLATED
            z.writestr(info, release_bytes(name), compresslevel=9)
    with zipfile.ZipFile(tmp) as z:
        if z.testzip() or len(z.namelist()) != len(paths):
            raise ValueError('Damaged release archive')
        for name in paths:
            if z.read(PREFIX + '/' + name) != release_bytes(name):
                raise ValueError(f'Unexpected content in {name}')
    tmp.replace(out)
    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    out.with_suffix('.zip.sha256').write_text(f'{digest}  {out.name}\n', encoding='ascii', newline='\n')
    print(f'{out} ({len(paths)} files, {out.stat().st_size:,} bytes)\nSHA-256 {digest}')


if __name__ == '__main__':
    main()
