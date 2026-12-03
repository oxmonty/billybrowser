#!/usr/bin/env python3
"""Preview or install a per-user Google Chrome native host registration."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import sys
import tempfile

NAME = 'com.oxmonty.codex_chrome'


def atomic_write(path, content, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            stream.write(content)
            os.fchmod(stream.fileno(), mode)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--extension-id', required=True, help='32-character ID from chrome://extensions')
    parser.add_argument('--host-path', type=Path, default=Path(__file__).with_name('host.py'), help='Path to this project host.py; keep its sibling protocol.py')
    parser.add_argument('--install', action='store_true', help='Write files; default only prints concrete preview')
    options = parser.parse_args()
    if not re.fullmatch('[a-p]{32}', options.extension_id):
        parser.error('extension-id must contain exactly 32 lowercase a-p characters')
    if sys.platform == 'darwin':
        directory = Path.home() / 'Library/Application Support/Google/Chrome/NativeMessagingHosts'
    elif sys.platform.startswith('linux'):
        directory = Path.home() / '.config/google-chrome/NativeMessagingHosts'
    else:
        parser.error('Only macOS and Linux are supported')
    host = options.host_path.expanduser().resolve()
    if not host.is_file() or not host.with_name('protocol.py').is_file():
        parser.error('host-path and its sibling protocol.py must exist')
    launcher = Path.home() / '.local/share/codex-chrome/launch-host'
    script = '#!/bin/sh\nexec ' + shlex.quote(sys.executable) + ' ' + shlex.quote(str(host)) + ' "$@"\n'
    manifest = {'name': NAME, 'description': 'Independent Codex Chrome native bridge', 'path': str(launcher), 'type': 'stdio', 'allowed_origins': [f'chrome-extension://{options.extension_id}/']}
    manifest_path = directory / f'{NAME}.json'
    manifest_text = json.dumps(manifest, indent=2) + '\n'
    print(json.dumps({'install': options.install, 'files': [{'path': str(launcher), 'mode': '0700', 'content': script}, {'path': str(manifest_path), 'mode': '0600', 'content': manifest_text}]}, indent=2))
    if options.install:
        for path, content in ((launcher, script), (manifest_path, manifest_text)):
            if path.is_symlink() or (path.exists() and path.read_text() != content):
                parser.error(f'Refusing to overwrite a different registration: {path}. Review and remove it explicitly before reinstalling.')
        atomic_write(launcher, script, 0o700)
        atomic_write(manifest_path, manifest_text, 0o600)


if __name__ == '__main__':
    main()
