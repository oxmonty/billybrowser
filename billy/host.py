#!/usr/bin/env python3
"""Chrome-launched native messaging host. No standalone browser automation."""

import argparse
import json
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

from .protocol import TOOLS, PROTOCOL_VERSION, Request, encode_frame, error, read_frame
from .config import load_config
from .registry import tools, validate_arguments
from .artifacts import save_artifact


def log(event, **metadata):
    print(json.dumps({"event": event, **metadata}), file=sys.stderr, flush=True)


def private_run_dir():
    path = Path.home() / ".local/share/codex-chrome/run"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if (
        not stat.S_ISDIR(info.st_mode)
        or info.st_uid != os.getuid()
        or stat.S_IMODE(info.st_mode) != 0o700
    ):
        raise ValueError(f"Run directory must be owned by you with mode 0700: {path}")
    return path


class Host:
    def __init__(self, timeout, max_clients, config=None):
        self.config = config or load_config()
        self.timeout = timeout
        self.capacity = threading.BoundedSemaphore(max_clients)
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.pending = {}
        self.stopped = threading.Event()
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.path = private_run_dir() / f"{os.getpid()}.sock"

    def stop(self, message):
        with self.lock:
            self.stopped.set()
            for item in self.pending.values():
                item["response"] = error(
                    message, "OUTCOME_UNKNOWN" if item.get("mutating") else "HOST_UNAVAILABLE"
                )
                item["ready"].set()

    def client(self, conn):
        request_id = None
        item = None
        sent = False
        try:
            deadline = time.monotonic() + self.timeout

            def receive(size):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Client request deadline expired")
                conn.settimeout(remaining)
                return conn.recv(size)

            request = read_frame(receive)
            expires_at = request.get("expiresAt", (time.time() + self.timeout) * 1000)
            if type(expires_at) not in (int, float) or not math.isfinite(expires_at):
                raise ValueError("expiresAt must be a finite timestamp")
            deadline = min(deadline, time.monotonic() + expires_at / 1000 - time.time())
            if deadline <= time.monotonic():
                raise TimeoutError("Request expired before forwarding to Chrome")
            version = request.get("protocolVersion", PROTOCOL_VERSION)
            if type(version) is not int or version != PROTOCOL_VERSION:
                conn.sendall(
                    encode_frame(error("Incompatible protocol version", "PROTOCOL_MISMATCH"))
                )
                return
            if request.get("type") == "hello":
                request_id = uuid.uuid4().hex
                item = {"ready": threading.Event(), "response": None, "mutating": False}
                with self.lock:
                    self.pending[request_id] = item
                with self.write_lock:
                    sys.stdout.buffer.write(
                        encode_frame(
                            {
                                "type": "hello",
                                "id": request_id,
                                "protocolVersion": PROTOCOL_VERSION,
                                "config": self.config.model_dump(),
                            }
                        )
                    )
                    sys.stdout.buffer.flush()
                if not item["ready"].wait(max(0, deadline - time.monotonic())):
                    raise TimeoutError("Chrome handshake timed out")
                response = item["response"]
                if "result" in response:
                    if response["result"].get("protocolVersion") != PROTOCOL_VERSION:
                        response = error(
                            "Incompatible extension protocol version", "PROTOCOL_MISMATCH"
                        )
                    else:
                        response["result"].update(
                            connected=True, tools=sorted(TOOLS - set(self.config.tools.disabled))
                        )
                conn.sendall(encode_frame(response))
                return
            if request.get("type") == "cancel":
                target = request.get("requestId")
                with self.lock:
                    item = self.pending.get(target) if isinstance(target, str) else None
                    if item:
                        item["response"] = error("Request cancelled", "REQUEST_CANCELLED")
                        item["ready"].set()
                if item:
                    with self.write_lock:
                        sys.stdout.buffer.write(encode_frame({"type": "cancel", "id": target}))
                        sys.stdout.buffer.flush()
                conn.sendall(encode_frame({"result": {"cancelled": item is not None}}))
                return
            parsed = Request.model_validate(request)
            if parsed.tool not in TOOLS or parsed.tool in self.config.tools.disabled:
                conn.sendall(encode_frame(error("Unknown or disabled tool", "UNKNOWN_TOOL")))
                return
            validate_arguments(parsed.tool, parsed.args)
            allow_unsafe_browsing = parsed.allowUnsafeBrowsing
            expires_at = (
                parsed.expiresAt
                if parsed.expiresAt is not None
                else (time.time() + self.timeout) * 1000
            )
            budget = min(self.timeout, expires_at / 1000 - time.time(), deadline - time.monotonic())
            if budget <= 0:
                raise TimeoutError("Request expired before forwarding to Chrome")
            deadline = time.monotonic() + budget
            expires_at = (time.time() + budget) * 1000
            request_id = parsed.requestId or uuid.uuid4().hex
            item = {
                "ready": threading.Event(),
                "response": None,
                "mutating": tools()[request["tool"]]["mode"] != "read",
            }
            with self.lock:
                if self.stopped.is_set():
                    raise EOFError("Chrome disconnected")
                if request_id in self.pending:
                    raise ValueError("Request ID is already active")
                self.pending[request_id] = item
            frame = encode_frame(
                {
                    "id": request_id,
                    "tool": request["tool"],
                    "args": request.get("args", {}),
                    "expiresAt": expires_at,
                    "allowUnsafeBrowsing": allow_unsafe_browsing,
                    **({"expectedOrigin": parsed.expectedOrigin} if parsed.expectedOrigin else {}),
                    "protocolVersion": PROTOCOL_VERSION,
                    "config": self.config.model_dump(),
                }
            )
            with self.write_lock:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Request expired before forwarding to Chrome")
                sent = True
                sys.stdout.buffer.write(frame)
                sys.stdout.buffer.flush()
            if not item["ready"].wait(max(0, deadline - time.monotonic())):
                raise TimeoutError("Chrome response timed out; request was not retried")
            conn.settimeout(1)
            response = item["response"]
            if len(json.dumps(response).encode()) > 900000 and "result" in response:
                response = {
                    "result": {
                        "artifact": save_artifact(response["result"], self.config),
                        "largeResult": True,
                    }
                }
            conn.sendall(encode_frame(response))
        except (OSError, EOFError, ValueError, TypeError) as exc:
            log("request_failed", failure=type(exc).__name__)
            try:
                code = (
                    "OUTCOME_UNKNOWN"
                    if sent and item and item.get("mutating")
                    else (
                        "REQUEST_TIMEOUT" if isinstance(exc, TimeoutError) else "INVALID_ARGUMENT"
                    )
                )
                conn.sendall(encode_frame(error(exc, code)))
            except OSError:
                pass
        finally:
            with self.lock:
                if item is not None and self.pending.get(request_id) is item:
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
                    conn.sendall(encode_frame(error("Too many concurrent clients")))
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
            log("host_started", protocolVersion=PROTOCOL_VERSION)
            self.listener.settimeout(0.2)
            threading.Thread(target=self.accept, daemon=True).start()
            while True:
                response = read_frame(sys.stdin.buffer.read)
                request_id = response.get("id")
                if not isinstance(request_id, str):
                    raise ValueError("Chrome response is missing a string id")
                if "chunk" in response:
                    with self.lock:
                        item = self.pending.get(request_id)
                        if item is None or item["ready"].is_set():
                            continue
                        chunk = response["chunk"]
                        if (
                            not isinstance(chunk, dict)
                            or type(chunk.get("index")) is not int
                            or type(chunk.get("total")) is not int
                            or not isinstance(chunk.get("data"), str)
                        ):
                            raise ValueError("Invalid artifact chunk")
                        chunks = item.setdefault("chunks", [])
                        total = chunk["total"]
                        if (
                            not 1 <= total <= 32
                            or chunk["index"] != len(chunks)
                            or item.setdefault("totalChunks", total) != total
                        ):
                            raise ValueError("Artifact chunks are out of order or exceed limits")
                        size = len(chunk["data"].encode())
                        item["chunkBytes"] = item.get("chunkBytes", 0) + size
                        if size > 262144 or item["chunkBytes"] > 4 * 1024 * 1024:
                            raise ValueError("Artifact transfer exceeds 4 MiB")
                        chunks.append(chunk["data"])
                        if len(chunks) < total:
                            continue
                        response = json.loads("".join(chunks))
                        del item["chunks"]
                        if not isinstance(response, dict) or response.get("id") != request_id:
                            raise ValueError("Artifact response correlation does not match")
                if ("result" in response) == ("error" in response):
                    raise ValueError("Chrome response must contain exactly one result or error")
                if "error" in response and (
                    not isinstance(response["error"], dict)
                    or not isinstance(response["error"].get("message"), str)
                ):
                    raise ValueError("Chrome response error must contain a message")
                with self.lock:
                    item = self.pending.get(request_id)
                    if item is not None and not item["ready"].is_set():
                        item["response"] = {
                            key: response[key] for key in ("result", "error") if key in response
                        }
                        item["ready"].set()
        except (OSError, EOFError, ValueError) as exc:
            self.stop(f"Chrome disconnected or sent an invalid frame: {exc}")
        finally:
            log("host_stopped")
            self.listener.close()
            self.path.unlink(missing_ok=True)
            # Let pending clients receive the disconnect error before process exit.
            for thread in threading.enumerate():
                if thread is not threading.current_thread():
                    thread.join(timeout=self.timeout + 0.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Chrome supplies chrome-extension://<id>/")
    parser.add_argument("--timeout", type=float)
    parser.add_argument("--config")
    parser.add_argument("--max-clients", type=int)
    options = parser.parse_args()
    if not re.fullmatch(r"chrome-extension://[a-p]{32}/", options.origin):
        parser.error("This host must be started by Chrome with its extension origin")
    config = load_config(options.config)
    values = config.host.model_dump()
    if options.timeout is not None:
        values["timeout"] = options.timeout
    if options.max_clients is not None:
        values["max_clients"] = options.max_clients
    config.host = type(config.host).model_validate(values)
    Host(config.host.timeout, config.host.max_clients, config).run()


if __name__ == "__main__":
    main()
