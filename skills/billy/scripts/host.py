#!/usr/bin/env python3
"""Chrome-launched native messaging host. No standalone browser automation."""
import argparse
import math
import os
from pathlib import Path
import re
import socket
import stat
import sys
import threading
import time
import uuid

from protocol import TOOLS, encode_frame, error, read_frame


def private_run_dir():
    path = Path.home() / '.local/share/codex-chrome/run'
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError(f'Run directory must be owned by you with mode 0700: {path}')
    return path


class Host:
    def __init__(self, timeout, max_clients):
        self.timeout = timeout
        self.capacity = threading.BoundedSemaphore(max_clients)
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.pending = {}
        self.stopped = threading.Event()
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.path = private_run_dir() / f'{os.getpid()}.sock'

    def stop(self, message):
        with self.lock:
            self.stopped.set()
            for item in self.pending.values():
                item['response'] = error(message)
                item['ready'].set()

    def client(self, conn):
        request_id = None
        try:
            deadline = time.monotonic() + self.timeout
            def receive(size):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('Client request deadline expired')
                conn.settimeout(remaining)
                return conn.recv(size)
            request = read_frame(receive)
            if request.get('tool') not in TOOLS:
                raise ValueError('Unknown or unsupported tool')
            if not isinstance(request.get('args', {}), dict):
                raise ValueError('args must be an object')
            allow_unsafe_browsing = request.get('allowUnsafeBrowsing', False)
            if not isinstance(allow_unsafe_browsing, bool):
                raise ValueError('allowUnsafeBrowsing must be a boolean')
            expires_at = request.get('expiresAt', (time.time() + self.timeout) * 1000)
            if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)) or not math.isfinite(expires_at):
                raise ValueError('expiresAt must be a finite timestamp')
            budget = min(self.timeout, expires_at / 1000 - time.time(), deadline - time.monotonic())
            if budget <= 0:
                raise TimeoutError('Request expired before forwarding to Chrome')
            deadline = time.monotonic() + budget
            expires_at = (time.time() + budget) * 1000
            request_id = uuid.uuid4().hex
            item = {'ready': threading.Event(), 'response': None}
            with self.lock:
                if self.stopped.is_set():
                    raise EOFError('Chrome disconnected')
                self.pending[request_id] = item
            frame = encode_frame({'id': request_id, 'tool': request['tool'], 'args': request.get('args', {}), 'expiresAt': expires_at, 'allowUnsafeBrowsing': allow_unsafe_browsing})
            with self.write_lock:
                if time.monotonic() >= deadline:
                    raise TimeoutError('Request expired before forwarding to Chrome')
                sys.stdout.buffer.write(frame)
                sys.stdout.buffer.flush()
            if not item['ready'].wait(max(0, deadline - time.monotonic())):
                raise TimeoutError('Chrome response timed out; request was not retried')
            conn.settimeout(1)
            conn.sendall(encode_frame(item['response']))
        except (OSError, EOFError, ValueError, TypeError) as exc:
            try:
                conn.sendall(encode_frame(error(exc)))
            except OSError:
                pass
        finally:
            with self.lock:
                self.pending.pop(request_id, None)
            conn.close()
            self.capacity.release()

    def accept(self):
        while not self.stopped.is_set():
            try:
                conn, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            if not self.capacity.acquire(blocking=False):
                try:
                    conn.settimeout(0.1)
                    conn.sendall(encode_frame(error('Too many concurrent clients')))
                except OSError:
                    pass
                conn.close()
                continue
            threading.Thread(target=self.client, args=(conn,), daemon=True).start()

    def run(self):
        old_umask = os.umask(0o077)
        try:
            self.listener.bind(str(self.path))
        finally:
            os.umask(old_umask)
        try:
            os.chmod(self.path, 0o600)
            self.listener.listen(16)
            self.listener.settimeout(0.2)
            threading.Thread(target=self.accept, daemon=True).start()
            while True:
                response = read_frame(sys.stdin.buffer.read)
                request_id = response.get('id')
                if not isinstance(request_id, str):
                    raise ValueError('Chrome response is missing a string id')
                if ('result' in response) == ('error' in response):
                    raise ValueError('Chrome response must contain exactly one result or error')
                if 'error' in response and (not isinstance(response['error'], dict) or not isinstance(response['error'].get('message'), str)):
                    raise ValueError('Chrome response error must contain a message')
                with self.lock:
                    item = self.pending.get(request_id)
                    if item is not None and not item['ready'].is_set():
                        item['response'] = {key: response[key] for key in ('result', 'error') if key in response}
                        item['ready'].set()
        except (OSError, EOFError, ValueError) as exc:
            self.stop(f'Chrome disconnected or sent an invalid frame: {exc}')
        finally:
            self.listener.close()
            self.path.unlink(missing_ok=True)
            # Let pending clients receive the disconnect error before process exit.
            for thread in threading.enumerate():
                if thread is not threading.current_thread():
                    thread.join(timeout=self.timeout + 0.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('origin', help='Chrome supplies chrome-extension://<id>/')
    parser.add_argument('--timeout', type=float, default=180)
    parser.add_argument('--max-clients', type=int, default=16)
    options = parser.parse_args()
    if not re.fullmatch(r'chrome-extension://[a-p]{32}/', options.origin):
        parser.error('This host must be started by Chrome with its extension origin')
    if not math.isfinite(options.timeout) or options.timeout <= 0 or options.max_clients < 1:
        parser.error('timeout and max-clients must be positive')
    Host(options.timeout, options.max_clients).run()


if __name__ == '__main__':
    main()
