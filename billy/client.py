#!/usr/bin/env python3
"""Send one tool request to a running Codex Chrome native host."""

import base64
import os
from pathlib import Path
import socket
import stat
import tempfile
import time

from .protocol import PROTOCOL_VERSION, encode_frame, error, read_frame
from .registry import tools


def discover(explicit=None):
    if explicit:
        paths = [Path(explicit)]
    else:
        paths = sorted((Path.home() / ".local/share/codex-chrome/run").glob("*.sock"))
    if not paths:
        raise ValueError("No host found. Open Chrome and connect the Billy extension first")
    if len(paths) != 1:
        raise ValueError(
            "Multiple hosts found; select one with --socket: " + ", ".join(map(str, paths))
        )
    path = paths[0]
    info = path.lstat()
    if (
        not stat.S_ISSOCK(info.st_mode)
        or info.st_uid != os.getuid()
        or stat.S_IMODE(info.st_mode) != 0o600
    ):
        raise ValueError("Host socket must be owned by you with mode 0600")
    parent = path.parent.lstat()
    if (
        not stat.S_ISDIR(parent.st_mode)
        or parent.st_uid != os.getuid()
        or stat.S_IMODE(parent.st_mode) != 0o700
    ):
        raise ValueError("Host socket directory must be owned by you with mode 0700")
    return path


def save_screenshot(result, output):
    if (
        not isinstance(result, dict)
        or result.get("mimeType") not in ("image/png", "image/jpeg")
        or not isinstance(result.get("data"), str)
    ):
        raise ValueError("Screenshot response must contain PNG or JPEG base64 data")
    data = base64.b64decode(result["data"], validate=True)
    jpeg = result["mimeType"] == "image/jpeg"
    if not data.startswith(b"\xff\xd8\xff" if jpeg else b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Screenshot data does not match its image type")
    if output:
        path = Path(output).expanduser().absolute()
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    else:
        fd, name = tempfile.mkstemp(prefix="codex-chrome-", suffix=".jpg" if jpeg else ".png")
        path = Path(name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return {"mimeType": result["mimeType"], "path": str(path), "bytes": len(data)}


def request(payload, config, socket_path=None, timeout=None):
    timeout = timeout if timeout is not None else config.host.timeout + 5
    if not 0 < timeout <= 605:
        raise ValueError("timeout must be positive and no more than 605 seconds")
    deadline = time.monotonic() + timeout
    attempts = config.retry.max_attempts
    conn = None
    for attempt in range(attempts):
        try:
            path = discover(socket_path)
            conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            conn.settimeout(max(0.001, deadline - time.monotonic()))
            conn.connect(str(path))
            break
        except (OSError, ValueError) as exc:
            if conn:
                conn.close()
            # Discovery ambiguity and unsafe permissions must not be retried.
            if isinstance(exc, ValueError) and not str(exc).startswith("No host found"):
                raise
            delay = config.retry.initial_delay_ms / 1000 * 2**attempt
            if attempt + 1 == attempts or time.monotonic() + delay >= deadline:
                return error(exc, "HOST_UNAVAILABLE")
            time.sleep(delay)
    sent = False
    try:
        with conn:
            remaining = deadline - time.monotonic() - 0.1
            if remaining <= 0:
                return error("Request deadline expired before forwarding", "REQUEST_TIMEOUT")
            frame = dict(
                payload,
                expiresAt=(time.time() + remaining) * 1000,
                protocolVersion=PROTOCOL_VERSION,
            )
            frame.setdefault("allowUnsafeBrowsing", os.environ.get("ALLOW_UNSAFE_BROWSING") == "1")
            encoded = encode_frame(frame)
            sent = True
            conn.sendall(encoded)

            def receive(size):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Response deadline expired; request was not retried")
                conn.settimeout(remaining)
                return conn.recv(size)

            return read_frame(receive)
    except (OSError, EOFError, ValueError) as exc:
        mode = (
            "read"
            if payload.get("type") == "hello"
            else tools().get(payload.get("tool"), {}).get("mode", "write")
        )
        code = "OUTCOME_UNKNOWN" if sent and mode != "read" else "REQUEST_TIMEOUT"
        return error(exc, code)
