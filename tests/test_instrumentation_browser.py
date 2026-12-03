"""Real DOM extraction and bounded recording checks; opt-in browser dependency."""

import os
from pathlib import Path
import unittest


@unittest.skipUnless(os.environ.get("BILLY_BROWSER_TESTS") == "1", "optional real browser tests")
class InstrumentationBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from playwright.sync_api import sync_playwright

        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()
        cls.script = (
            (Path(__file__).resolve().parents[1] / "extension/instrumentation.js")
            .read_text()
            .replace("export async function", "async function")
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def page(self, html):
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.route(
            "https://example.test/**",
            lambda route: route.fulfill(body=html, content_type="text/html"),
        )
        page.goto("https://example.test/article")
        page.add_script_tag(
            path=str(Path(__file__).resolve().parents[1] / "extension/vendor/Readability.js")
        )
        page.add_script_tag(content=self.script)
        return page

    def call(self, page, tool, args=None):
        return page.evaluate(
            "(a) => instrumentationOperation(a.tool, a.args, location.href, Date.now() + 10000)",
            {"tool": tool, "args": args or {}},
        )

    def test_article_metadata_markdown_and_paywall_audit(self):
        page = self.page(
            '<title>Article</title><meta name="author" content="Writer"><nav>subscribe to continue</nav><article><h1>Heading</h1><p>'
            + "Useful prose. " * 150
            + '</p><blockquote>A quotation</blockquote><input value="secret"><a href="https://example.test/source">Source</a></article>'
        )
        article = self.call(page, "read_article")
        self.assertEqual(article["status"], "complete")
        self.assertEqual(article["author"], "Writer")
        self.assertIn("# Heading", article["content"])
        self.assertIn("> A quotation", article["content"])
        self.assertIn("[Source](https://example.test/source)", article["content"])
        self.assertNotIn("secret", article["content"])
        self.assertFalse(article["paywallDetectedOnOriginal"])
        page.locator("article").evaluate(
            '(node) => node.innerHTML = "<p>Preview. Subscribe to continue</p>"'
        )
        article = self.call(page, "read_article")
        self.assertEqual(article["status"], "paywalled")
        self.assertEqual(article["errorCode"], "ARTICLE_PAYWALLED")
        page.locator("article").evaluate(
            '(node) => node.innerHTML = "<p>A short legitimate notice.</p>"'
        )
        self.assertEqual(self.call(page, "read_article")["status"], "uncertain")

    def test_component_redaction_and_bounds(self):
        page = self.page(
            '<div id="toolbar" style="--accent: red; display:flex"><button aria-label="Save">Save</button><input type="password" value="secret"><script>secretToken=1</script></div>'
        )
        component = self.call(page, "extract_component", {"selector": "#toolbar"})
        self.assertNotIn("secret", component["html"])
        secret = self.call(page, "extract_component", {"selector": "input"})
        self.assertNotIn("secret", secret["html"])
        self.assertEqual(component["styles"]["display"], "flex")
        self.assertEqual(component["designTokens"]["--accent"], "red")
        self.assertEqual(component["elements"][1]["accessibility"]["label"], "Save")

    def test_observation_bounds_stop_and_cleanup(self):
        page = self.page('<main><button id="save">Save</button></main>')
        session = self.call(page, "start_observation", {"streams": ["dom"], "maxEvents": 2})
        for i in range(4):
            page.locator("main").evaluate('(node, i) => node.className = "state" + i', i)
        result = self.call(page, "stop_observation", {"observationId": session["observationId"]})
        self.assertEqual(len(result["events"]), 2)
        self.assertTrue(result["truncated"])
        self.assertFalse(result["active"])
        with self.assertRaisesRegex(Exception, "Unknown observation"):
            self.call(page, "get_observation", {"observationId": session["observationId"]})
        self.call(page, "start_observation", {"streams": ["dom"]})
        self.assertTrue(self.call(page, "stop_observation", {"all": True})["stopped"])
        self.assertEqual(page.evaluate("__billyObservations.size"), 0)

    def test_recording_omits_values_and_keeps_replay_origin(self):
        page = self.page('<main><input id="search"><button id="save">Save</button></main>')
        session = self.call(page, "record_workflow", {"tabId": 123, "name": "search"})
        page.locator("#search").fill("private query")
        page.locator("#save").click()
        result = self.call(page, "stop_workflow", {"observationId": session["observationId"]})
        self.assertNotIn("private query", str(result))
        workflow = result["workflow"]
        self.assertEqual(workflow["name"], "search")
        self.assertEqual(workflow["steps"][0]["expectedOrigin"], "https://example.test")
        self.assertEqual(workflow["steps"][0]["args"]["value"], "${input_1}")
        self.assertEqual(workflow["steps"][1]["tool"], "click")
        self.assertEqual(workflow["parameters"]["required"], ["tabId", "input_1"])

    def test_animation_captures_target_appearing_after_trigger(self):
        page = self.page(
            "<button id=\"show\" onclick=\"document.body.insertAdjacentHTML('beforeend', '<div id=modal>Modal</div>')\">Show</button>"
        )
        result = self.call(
            page,
            "capture_animation",
            {
                "selector": "#modal",
                "trigger": {"type": "click", "selector": "#show"},
                "durationMs": 100,
            },
        )
        self.assertFalse(result["active"])
        self.assertTrue(
            any(
                event["type"] == "animation" and event["selector"] == "#modal"
                for event in result["events"]
            )
        )

    def test_history_ring_retention_and_explicit_cleanup(self):
        page = self.page("<main>Public content</main>")
        self.assertFalse(self.call(page, "get_browser_history")["recording"])
        self.call(page, "start_observation", {"history": True, "streams": ["dom"], "maxEvents": 2})
        for i in range(4):
            page.locator("main").evaluate('(node, i) => node.className = "state" + i', i)
        result = self.call(page, "get_browser_history")
        self.assertTrue(result["recording"])
        self.assertTrue(result["truncated"])
        self.assertEqual(len(result["events"]), 2)
        self.assertTrue(page.evaluate("[...__billyObservations.values()][0].timer === undefined"))
        page.evaluate("window.originalNow = Date.now; Date.now = () => originalNow() + 61000")
        self.assertEqual(self.call(page, "get_browser_history")["events"], [])
        self.call(page, "stop_observation", {"all": True})
        self.assertFalse(self.call(page, "get_browser_history")["recording"])

    def test_hidden_article_content_is_not_extracted(self):
        page = self.page(
            '<article><p>Public preview.</p><div style="display:none">hidden paid content</div><p>Subscribe to continue</p></article>'
        )
        result = self.call(page, "read_article")
        self.assertEqual(result["status"], "paywalled")
        self.assertNotIn("hidden paid content", result["content"])
        page.locator("article").evaluate('(node) => node.style.display = "none"')
        self.assertEqual(self.call(page, "read_article")["status"], "unavailable")

    def test_animation_exports_observed_keyframes_as_approximate_css(self):
        page = self.page('<div id="box">Box</div>')
        page.evaluate(
            "document.querySelector('#box').animate([{opacity: '0', transform: 'scale(0.8)'}, {opacity: '1', transform: 'scale(1)'}], {duration: 1000, fill: 'both'})"
        )
        result = self.call(page, "capture_animation", {"selector": "#box", "durationMs": 100})
        self.assertTrue(result["cssApproximate"])
        self.assertIn("@keyframes billy-observed-1", result["approximateCSS"])
        self.assertIn("opacity: 0", result["approximateCSS"])
        self.assertEqual(result["animations"][0]["easingSource"], "observed")

    def test_article_ignores_unrelated_subscription_furniture(self):
        page = self.page(
            "<main><aside>Subscribe to continue</aside><article><h1>Article</h1><p>"
            + "Useful article prose. " * 150
            + "</p></article></main>"
        )
        result = self.call(page, "read_article", {"selector": "main"})
        self.assertEqual(result["status"], "complete")
        self.assertFalse(result["paywallDetectedOnOriginal"])

    def test_history_clear_resets_storage_budget(self):
        page = self.page("<main>Content</main>")
        self.call(page, "start_observation", {"history": True, "streams": ["dom"], "maxEvents": 1})
        page.locator("main").evaluate('(node) => node.className = "first"')
        self.call(page, "get_browser_history", {"clear": True})
        self.assertEqual(page.evaluate("[...__billyObservations.values()][0].bytes"), 0)
        page.locator("main").evaluate('(node) => node.className = "second"')
        result = self.call(page, "get_browser_history")
        self.assertEqual(len(result["events"]), 1)
        self.assertFalse(result["truncated"])

    def test_animation_rejects_hidden_trigger_without_clicking(self):
        page = self.page('<button id="action" hidden onclick="window.clicked=true">Action</button>')
        with self.assertRaisesRegex(Exception, "hidden, inert or disabled"):
            self.call(
                page,
                "capture_animation",
                {"selector": "#action", "durationMs": 100, "trigger": {"type": "click"}},
            )
        self.assertIsNone(page.evaluate("window.clicked"))
        self.assertEqual(page.evaluate("__billyObservations.size"), 0)

    def test_workflow_records_checkbox_and_enter_without_values(self):
        page = self.page(
            '<input type="checkbox" id="toggle"><input id="query"><input id="password" type="password">'
        )
        session = self.call(page, "record_workflow")
        page.locator("#toggle").check()
        page.locator("#query").fill("private search")
        page.locator("#query").press("Enter")
        page.locator("#password").fill("private password")
        result = self.call(page, "stop_workflow", {"observationId": session["observationId"]})
        steps = result["workflow"]["steps"]
        self.assertEqual([step["tool"] for step in steps], ["click", "fill", "key", "fill"])
        self.assertEqual(steps[0]["args"]["selector"], "#toggle")
        self.assertEqual(steps[2]["args"]["key"], "Enter")
        self.assertNotIn("private search", str(result))
        self.assertNotIn("private password", str(result))

    def test_workflow_duration_is_independent_from_animation_limit(self):
        page = self.page("<button>Action</button>")
        page.evaluate(
            "window.scheduledDelays = []; window.realSetTimeout = window.setTimeout; window.setTimeout = (fn, delay) => { scheduledDelays.push(delay); return realSetTimeout(fn, delay); }"
        )
        session = page.evaluate(
            "() => instrumentationOperation('record_workflow', {}, location.href, Date.now() + 300000)"
        )
        self.assertEqual(page.evaluate("scheduledDelays.at(-1)"), 60000)
        self.call(page, "stop_workflow", {"observationId": session["observationId"]})
        session = self.call(page, "record_workflow", {"durationMs": 300000})
        self.call(page, "stop_workflow", {"observationId": session["observationId"]})
        with self.assertRaisesRegex(Exception, "Expected an integer"):
            self.call(page, "capture_animation", {"selector": "button", "durationMs": 300000})
