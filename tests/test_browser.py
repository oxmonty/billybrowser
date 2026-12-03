"""Opt-in real Chromium DOM tests: BILLY_BROWSER_TESTS=1 uv run --group browser ..."""

import os
from pathlib import Path
import unittest


@unittest.skipUnless(os.environ.get("BILLY_BROWSER_TESTS") == "1", "optional real browser tests")
class BrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from playwright.sync_api import sync_playwright

        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()
        cls.operation = (
            (Path(__file__).resolve().parents[1] / "extension/page.js")
            .read_text()
            .replace("export function pageOperation", "function pageOperation")
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def test_read_fill_and_stale_reference(self):
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.set_content(
            '<main><h1>Example</h1><input aria-label="Search"><input type="password" value="secret"><button>Save</button></main>'
        )
        page.add_script_tag(content=self.operation)
        call = (
            "(args) => pageOperation(args.tool, args.args || {}, location.href, Date.now() + 5000)"
        )
        first = page.evaluate(call, {"tool": "read_page"})
        self.assertIn("Example", first["text"])
        self.assertNotIn("secret", str(first))
        ref = next(item["ref"] for item in first["elements"] if item["label"] == "Search")
        page.evaluate(call, {"tool": "fill", "args": {"ref": ref, "value": "query"}})
        self.assertEqual(page.locator('[aria-label="Search"]').input_value(), "query")
        page.evaluate(call, {"tool": "read_page"})
        with self.assertRaisesRegex(Exception, "Stale"):
            page.evaluate(call, {"tool": "click", "args": {"ref": ref}})
        dom = page.evaluate(call, {"tool": "inspect_dom", "args": {"selector": "main"}})
        self.assertNotIn("secret", dom["html"])
