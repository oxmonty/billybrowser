#!/usr/bin/env python3
"""Send one tool request to a running Codex Chrome native host."""
import argparse
import base64
import binascii
import json
import math
import os
from pathlib import Path
import socket
import stat
import sys
import tempfile
import time

from protocol import TOOLS, encode_frame, error, read_frame


def discover(explicit=None):
    if explicit:
        paths = [Path(explicit)]
    else:
        paths = sorted((Path.home() / '.local/share/codex-chrome/run').glob('*.sock'))
    if not paths:
        raise ValueError('No host found. Open Chrome and connect the Codex Chrome extension first')
    if len(paths) != 1:
        raise ValueError('Multiple hosts found; select one with --socket: ' + ', '.join(map(str, paths)))
    path = paths[0]
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
        raise ValueError('Host socket must be owned by you with mode 0600')
    parent = path.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid() or stat.S_IMODE(parent.st_mode) != 0o700:
        raise ValueError('Host socket directory must be owned by you with mode 0700')
    return path


def save_screenshot(result, output):
    if not isinstance(result, dict) or result.get('mimeType') not in ('image/png', 'image/jpeg') or not isinstance(result.get('data'), str):
        raise ValueError('Screenshot response must contain PNG or JPEG base64 data')
    data = base64.b64decode(result['data'], validate=True)
    jpeg = result['mimeType'] == 'image/jpeg'
    if not data.startswith(b'\xff\xd8\xff' if jpeg else b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Screenshot data does not match its image type')
    if output:
        path = Path(output).expanduser().absolute()
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    else:
        fd, name = tempfile.mkstemp(prefix='codex-chrome-', suffix='.jpg' if jpeg else '.png')
        path = Path(name)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return {'mimeType': result['mimeType'], 'path': str(path), 'bytes': len(data)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tool', choices=sorted(TOOLS))
    parser.add_argument('--args', default='{}', help='JSON object of tool arguments')
    parser.add_argument('--socket', help='Select a host when multiple Chrome instances are connected')
    parser.add_argument('--timeout', type=float, default=185)
    parser.add_argument('--output', help='New output file for screenshot; never overwrite an existing file')
    options = parser.parse_args()
    try:
        args = json.loads(options.args)
        if not isinstance(args, dict):
            raise ValueError('--args must be a JSON object')
        if not math.isfinite(options.timeout) or options.timeout < 1:
            raise ValueError('--timeout must be finite and at least one second')
        if options.output and options.tool != 'screenshot':
            raise ValueError('--output is only supported for screenshot')
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            deadline = time.monotonic() + options.timeout
            conn.settimeout(options.timeout)
            conn.connect(str(discover(options.socket)))
            remaining = deadline - time.monotonic() - 0.5
            if remaining <= 0:
                raise TimeoutError('Request deadline expired before forwarding')
            conn.sendall(encode_frame({'tool': options.tool, 'args': args,
                                      'allowUnsafeBrowsing': os.environ.get('ALLOW_UNSAFE_BROWSING') == '1',
                                      'expiresAt': (time.time() + remaining) * 1000}))
            def receive(size):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('Response deadline expired; request was not retried')
                conn.settimeout(remaining)
                return conn.recv(size)
            response = read_frame(receive)
        if options.tool == 'screenshot' and 'result' in response:
            response['result'] = save_screenshot(response['result'], options.output)
    except (OSError, EOFError, ValueError, binascii.Error) as exc:
        response = error(exc)
    print(json.dumps(response, ensure_ascii=False))
    return 1 if 'error' in response else 0


if __name__ == '__main__':
    sys.exit(main())
