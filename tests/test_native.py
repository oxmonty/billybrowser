"""Exercise actual native-host subprocess stdio and Unix sockets without Chrome."""

import base64
import io
import json
import os
from pathlib import Path
import select
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest

NATIVE = Path(__file__).resolve().parents[1] / "skills/billy/scripts"
sys.path.insert(0, str(NATIVE))
from protocol import MAX_FRAME, encode_frame, read_frame  # noqa: E402


class FramingTests(unittest.TestCase):
    def test_partial_reads_unicode_and_limits(self):
        stream = io.BytesIO(encode_frame({"text": "hello 世界"}))
        self.assertEqual(read_frame(lambda n: stream.read(min(n, 1))), {"text": "hello 世界"})
        for data in (
            b"",
            b"\x02",
            struct.pack("<I", 0),
            struct.pack("<I", MAX_FRAME + 1),
            struct.pack("<I", 2) + b"{",
            struct.pack("<I", 2) + b"[]",
        ):
            with self.subTest(data=data), self.assertRaises((EOFError, ValueError)):
                read_frame(io.BytesIO(data).read)
        with self.assertRaises(ValueError):
            encode_frame({"text": "x" * MAX_FRAME})


class NativeTests(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory(prefix="cc-", dir="/tmp")
        self.env = dict(os.environ, HOME=self.home.name)
        self.process = None
        self.clients = []

    def tearDown(self):
        for client in self.clients:
            client.close()
        if self.process:
            if self.process.poll() is None:
                self.process.terminate()
            self.process.wait(timeout=5)
            for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                stream.close()
        self.home.cleanup()

    def start(self, timeout=1, max_clients=16):
        self.process = subprocess.Popen(
            [
                sys.executable,
                str(NATIVE / "host.py"),
                "chrome-extension://" + "a" * 32 + "/",
                "--timeout",
                str(timeout),
                "--max-clients",
                str(max_clients),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=self.env,
            bufsize=0,
        )
        self.path = (
            Path(self.home.name) / ".local/share/codex-chrome/run" / f"{self.process.pid}.sock"
        )
        deadline = time.monotonic() + 5
        while not self.path.exists():
            if self.process.poll() is not None:
                self.fail(self.process.stderr.read().decode())
            if time.monotonic() > deadline:
                self.fail("Host did not create its socket")
            time.sleep(0.01)

    def client(self, request):
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.settimeout(3)
        conn.connect(str(self.path))
        conn.sendall(encode_frame(request))
        self.clients.append(conn)
        return conn

    def chrome_request(self):
        ready, _, _ = select.select([self.process.stdout], [], [], 3)
        self.assertTrue(ready, "Host did not forward request to Chrome")
        return read_frame(self.process.stdout.read)

    def reply(self, value):
        self.process.stdin.write(encode_frame(value))
        self.process.stdin.flush()

    def test_out_of_order_responses_and_private_socket(self):
        self.start()
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.path.parent.stat().st_mode), 0o700)
        first = self.client(
            {"id": "forged", "tool": "navigate", "args": {"tabId": 1, "url": "https://example.com"}}
        )
        request1 = self.chrome_request()
        second = self.client({"id": "forged", "tool": "read_page", "args": {"tabId": 2}})
        request2 = self.chrome_request()
        self.assertNotEqual(request1["id"], request2["id"])
        self.assertNotEqual(request1["id"], "forged")
        self.assertGreater(request1["expiresAt"], time.time() * 1000)
        self.assertLessEqual(request1["expiresAt"], (time.time() + 1) * 1000)
        self.reply({"id": request2["id"], "result": {"text": "untrusted page"}})
        self.reply({"id": request1["id"], "error": {"message": "Navigation denied"}})
        self.assertEqual(read_frame(second.recv), {"result": {"text": "untrusted page"}})
        self.assertEqual(read_frame(first.recv), {"error": {"message": "Navigation denied"}})

    def test_disconnect_reports_failure_and_removes_socket(self):
        self.start()
        conn = self.client({"tool": "read_page", "args": {"tabId": 1}})
        self.chrome_request()
        self.process.stdin.close()
        self.assertIn("Chrome disconnected", read_frame(conn.recv)["error"]["message"])
        self.process.wait(timeout=5)
        self.assertFalse(self.path.exists())

    def test_capacity_timeout_and_no_retry(self):
        self.start(timeout=0.25, max_clients=1)
        first = self.client({"tool": "tabs_context"})
        self.chrome_request()
        second = self.client({"tool": "tabs_context"})
        self.assertIn("Too many", read_frame(second.recv)["error"]["message"])
        self.assertIn("timed out", read_frame(first.recv)["error"]["message"])
        self.assertEqual(select.select([self.process.stdout], [], [], 0.05)[0], [])

    def test_allowlist_and_argument_validation(self):
        self.start()
        for request in (
            {"tool": "eval"},
            {"tool": "read_page", "args": {"tabId": True}},
            {"tool": "navigate", "args": {"tabId": 1}},
            {"tool": "navigate", "args": []},
            {"tool": "read_page", "allowUnsafeBrowsing": "true"},
            {"tool": "read_page", "allowUnsafeBrowsing": 1},
        ):
            conn = self.client(request)
            self.assertIn("error", read_frame(conn.recv))
        self.assertEqual(select.select([self.process.stdout], [], [], 0.05)[0], [])

    def test_cli_allow_unsafe_browsing_requires_explicit_environment_opt_in(self):
        self.start(timeout=3)
        for value in (None, "", "0", "true", "1"):
            with self.subTest(value=value):
                env = self.env.copy()
                env.pop("ALLOW_UNSAFE_BROWSING", None)
                if value is not None:
                    env["ALLOW_UNSAFE_BROWSING"] = value
                cli = subprocess.Popen(
                    [sys.executable, str(NATIVE / "cli.py"), "read_page", "--args", '{"tabId":1}'],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env=env,
                )
                try:
                    request = self.chrome_request()
                    self.assertIs(request.get("allowUnsafeBrowsing", False), value == "1")
                    self.reply({"id": request["id"], "result": {"text": "page"}})
                    stdout, stderr = cli.communicate(timeout=5)
                    self.assertEqual(cli.returncode, 0, stderr)
                    self.assertEqual(json.loads(stdout), {"result": {"text": "page"}})
                finally:
                    if cli.poll() is None:
                        cli.kill()
                        cli.communicate()

    def test_expired_request_is_not_forwarded(self):
        self.start()
        conn = self.client({"tool": "click", "args": {"tabId": 1}, "expiresAt": 1})
        self.assertIn("expired", read_frame(conn.recv)["error"]["message"])
        self.assertEqual(select.select([self.process.stdout], [], [], 0.05)[0], [])

    def test_short_client_deadline_reaches_extension(self):
        self.start(timeout=2)
        expires_at = (time.time() + 0.2) * 1000
        conn = self.client({"tool": "read_page", "args": {"tabId": 1}, "expiresAt": expires_at})
        request = self.chrome_request()
        self.assertAlmostEqual(request["expiresAt"], expires_at, delta=5)
        self.assertIn("timed out", read_frame(conn.recv)["error"]["message"])

    def test_malformed_chrome_frame_fails_pending(self):
        self.start()
        conn = self.client({"tool": "tabs_context"})
        request = self.chrome_request()
        self.reply({"id": request["id"], "error": "invalid"})
        self.assertIn("invalid frame", read_frame(conn.recv)["error"]["message"])
        self.process.wait(timeout=5)

    def test_cli_screenshot_saves_private_file_without_base64(self):
        self.start()
        output = Path(self.home.name) / "screen.jpg"
        cli = subprocess.Popen(
            [
                sys.executable,
                str(NATIVE / "cli.py"),
                "screenshot",
                "--args",
                '{"tabId":1}',
                "--output",
                str(output),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=self.env,
        )
        try:
            request = self.chrome_request()
            image = b"\xff\xd8\xfffixture\xff\xd9"
            data = base64.b64encode(image).decode()
            self.reply({"id": request["id"], "result": {"mimeType": "image/jpeg", "data": data}})
            stdout, stderr = cli.communicate(timeout=5)
            self.assertEqual(cli.returncode, 0, stderr)
            result = json.loads(stdout)["result"]
            self.assertEqual(result["path"], str(output))
            self.assertNotIn(data, stdout.decode())
            self.assertEqual(output.read_bytes(), image)
            self.assertEqual(result["mimeType"], "image/jpeg")
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
        finally:
            if cli.poll() is None:
                cli.kill()
                cli.communicate()

    def test_cli_requires_selection_for_multiple_sockets(self):
        self.start()
        other = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            other.bind(str(self.path.parent / "other.sock"))
            result = subprocess.run(
                [sys.executable, str(NATIVE / "cli.py"), "tabs_context"],
                env=self.env,
                capture_output=True,
                timeout=5,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("--socket", json.loads(result.stdout)["error"]["message"])
        finally:
            other.close()

    def test_expected_origin_is_forwarded_with_the_operation(self):
        self.start()
        conn = self.client(
            {"tool": "read_page", "args": {"tabId": 1}, "expectedOrigin": "https://example.com"}
        )
        forwarded = self.chrome_request()
        self.assertEqual(forwarded["expectedOrigin"], "https://example.com")
        self.reply({"id": forwarded["id"], "result": {"text": "ok"}})
        self.assertEqual(read_frame(conn.recv)["result"]["text"], "ok")

    def test_hello_honors_deadline_and_rejects_invalid_expiry(self):
        self.start(timeout=3)
        version = self.client({"type": "hello", "protocolVersion": True})
        self.assertEqual(read_frame(version.recv)["error"]["code"], "PROTOCOL_MISMATCH")
        invalid = self.client({"type": "hello", "expiresAt": True})
        self.assertEqual(read_frame(invalid.recv)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(select.select([self.process.stdout], [], [], 0.01)[0], [])
        conn = self.client({"type": "hello", "expiresAt": (time.time() + 0.2) * 1000})
        self.chrome_request()
        self.assertEqual(read_frame(conn.recv)["error"]["code"], "REQUEST_TIMEOUT")
        # A following request still succeeds after a handshake timeout.
        next_client = self.client({"tool": "tabs_context"})
        forwarded = self.chrome_request()
        self.reply({"id": forwarded["id"], "result": {"tabs": []}})
        self.assertEqual(read_frame(next_client.recv)["result"], {"tabs": []})

    def test_protocol_handshake_and_cancellation(self):
        self.start(timeout=3)
        hello = self.client({"type": "hello", "protocolVersion": 1})
        forwarded = self.chrome_request()
        self.assertEqual(forwarded["type"], "hello")
        self.reply(
            {"id": forwarded["id"], "result": {"protocolVersion": 1, "capabilities": ["cancel"]}}
        )
        self.assertTrue(read_frame(hello.recv)["result"]["connected"])
        pending = self.client(
            {"tool": "read_page", "args": {"tabId": 1}, "requestId": "my_request"}
        )
        forwarded = self.chrome_request()
        self.assertEqual(forwarded["id"], "my_request")
        cancellation = self.client({"type": "cancel", "requestId": "my_request"})
        self.assertEqual(self.chrome_request(), {"type": "cancel", "id": "my_request"})
        self.assertEqual(read_frame(pending.recv)["error"]["code"], "REQUEST_CANCELLED")
        self.assertTrue(read_frame(cancellation.recv)["result"]["cancelled"])
        incompatible = self.client({"type": "hello", "protocolVersion": 99})
        self.assertEqual(read_frame(incompatible.recv)["error"]["code"], "PROTOCOL_MISMATCH")

    def test_chunked_native_response_becomes_private_artifact(self):
        self.start(timeout=3)
        conn = self.client({"tool": "read_page", "args": {"tabId": 1}})
        forwarded = self.chrome_request()
        payload = json.dumps({"id": forwarded["id"], "result": {"text": "x" * 1100000}})
        chunks = [payload[index : index + 65536] for index in range(0, len(payload), 65536)]
        for index, data in enumerate(chunks):
            self.reply(
                {
                    "id": forwarded["id"],
                    "chunk": {"index": index, "total": len(chunks), "data": data},
                }
            )
        result = read_frame(conn.recv)["result"]
        path = Path(result["artifact"]["path"])
        self.assertTrue(result["largeResult"])
        self.assertEqual(json.loads(path.read_text())["text"], "x" * 1100000)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

    def test_write_timeout_reports_unknown_outcome(self):
        self.start(timeout=0.2)
        conn = self.client({"tool": "click", "args": {"tabId": 1, "ref": "r1"}})
        self.chrome_request()
        self.assertEqual(read_frame(conn.recv)["error"]["code"], "OUTCOME_UNKNOWN")
        self.assertEqual(select.select([self.process.stdout], [], [], 0.05)[0], [])

    def test_installer_preview_and_install_exact_origin(self):
        command = [sys.executable, str(NATIVE / "install.py"), "--extension-id", "b" * 32]
        preview = subprocess.run(command, env=self.env, capture_output=True, check=True)
        files = json.loads(preview.stdout)["files"]
        self.assertTrue(all(not Path(item["path"]).exists() for item in files))
        subprocess.run(command + ["--install"], env=self.env, capture_output=True, check=True)
        for item in files:
            path = Path(item["path"])
            self.assertEqual(path.read_text(), item["content"])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), int(item["mode"], 8))
        manifest = json.loads(files[1]["content"])
        self.assertEqual(manifest["allowed_origins"], ["chrome-extension://" + "b" * 32 + "/"])
        invalid = subprocess.run(
            [sys.executable, str(NATIVE / "install.py"), "--extension-id", "*" * 32],
            env=self.env,
            capture_output=True,
        )
        self.assertNotEqual(invalid.returncode, 0)
        subprocess.run(command + ["--install"], env=self.env, capture_output=True, check=True)
        Path(files[1]["path"]).write_text("existing unrelated configuration")
        conflict = subprocess.run(command + ["--install"], env=self.env, capture_output=True)
        self.assertNotEqual(conflict.returncode, 0)
        self.assertEqual(Path(files[1]["path"]).read_text(), "existing unrelated configuration")


if __name__ == "__main__":
    unittest.main()
