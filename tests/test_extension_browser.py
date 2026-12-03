"""Optional unpacked-extension test in an isolated Chromium profile."""

import functools
import http.server
import os
import shutil
from pathlib import Path
import tempfile
import threading
import unittest


@unittest.skipUnless(os.environ.get("BILLY_BROWSER_TESTS") == "1", "optional real browser tests")
class ExtensionBrowserTests(unittest.TestCase):
    def test_real_extension_navigation_and_article(self):
        from playwright.sync_api import sync_playwright

        root = Path(__file__).resolve().parents[1]

        class Handler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *_args):
                pass

        server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(Handler, directory=str(root / "demos"))
        )
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        with tempfile.TemporaryDirectory() as profile, sync_playwright() as playwright:
            extension = Path(profile) / "extension"
            shutil.copytree(root / "extension", extension)
            worker_source = extension / "worker.js"
            worker_source.write_text(
                worker_source.read_text()
                + "\nglobalThis.createTestController = createController;\n"
            )
            context = playwright.chromium.launch_persistent_context(
                str(Path(profile) / "profile"),
                channel="chromium",
                headless=True,
                args=[
                    f"--disable-extensions-except={extension}",
                    f"--load-extension={extension}",
                ],
            )
            try:
                worker = (
                    context.service_workers[0]
                    if context.service_workers
                    else context.wait_for_event("serviceworker")
                )
                worker.evaluate(
                    """async origin => {
                  await chrome.storage.local.set({codexOrigins: [origin]});
                  globalThis.testController = createTestController(chrome);
                  await testController.ready;
                }""",
                    origin,
                )

                def call(tool, args):
                    result = worker.evaluate(
                        """async ({tool,args}) => testController.request({id:crypto.randomUUID(),tool,args,expiresAt:Date.now()+10000})""",
                        {"tool": tool, "args": args},
                    )
                    self.assertNotIn("error", result, result)
                    return result["result"]

                tab = call("tabs_create", {})["tabId"]
                call("navigate", {"tabId": tab, "url": origin + "/fixture.html"})
                page = (
                    next(page for page in context.pages if page.url.startswith(origin))
                    if any(page.url.startswith(origin) for page in context.pages)
                    else context.pages[-1]
                )
                page.wait_for_url(origin + "/fixture.html")
                page.wait_for_load_state()
                result = call("read_article", {"tabId": tab, "url": origin + "/fixture.html"})
                self.assertEqual(result["status"], "complete")
                self.assertIn("Understanding a browser interaction", result["content"])
                call("click", {"tabId": tab, "selector": "#open"})
                result = call("extract_component", {"tabId": tab, "selector": "#palette"})
                self.assertGreater(result["rect"]["height"], 0)
                self.assertIn("Command palette", result["html"])
                call("click", {"tabId": tab, "selector": "#close"})
                capture = call(
                    "capture_animation",
                    {
                        "tabId": tab,
                        "selector": "#palette",
                        "durationMs": 500,
                        "trigger": {"type": "click", "selector": "#open"},
                        "capture": ["frames", "computedStyles", "animations"],
                    },
                )
                self.assertGreater(len(capture["frames"]), 2)
                self.assertTrue(
                    all(frame["mimeType"] == "image/jpeg" for frame in capture["frames"])
                )

            finally:
                context.close()
