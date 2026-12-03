# billy browser

A local Chrome extension and Python bridge for AI agents, built out of frustration with browser control that doesn't work out of the box and behaves differently across agent harnesses.

![A Billy tab group in a Chrome window displaying Hacker News](docs/images/billy-browser-hacker-news.png)

> "Open a billy window on Hacker News, and tell me about the top stories"

## Tools

Billy manages its own reusable yellow tab group and exposes these commands through a local Python CLI. The included skill connects them to Codex and Claude Code; other harnesses can call the same CLI. No model account, subscription, hosted relay, or third-party browser bridge is required.

| Tool | Parameters | What it does |
| --- | --- | --- |
| `tabs_context` | `createIfEmpty`: optional boolean, default `false` | Lists Billy tabs and their IDs; optionally creates a blank tab when none exist. |
| `tabs_create` | None | Creates a blank tab in the Billy group and returns its `tabId`. |
| `navigate` | `tabId`: integer, `url`: HTTP(S) URL | Starts navigation; read the page afterward to verify loading and redirects. |
| `read_page` | `tabId`: integer | Returns visible main-frame text, interactive elements with references, and a `truncated` flag. |
| `click` | `tabId`: integer, `ref` or `selector`: string | Clicks an element from the latest page read. |
| `fill` | `tabId`: integer, `ref` or `selector`: string, `value`: string | Fills a supported input, textarea, select, or editable element and emits input/change events. |
| `key` | `tabId`: integer, `key`: string | Sends a supported key to the focused element; Enter submits its form when applicable. |
| `screenshot` | `tabId`: integer | Captures the viewport and returns a private local image path. |
| `inspect_dom` | `tabId`: integer, `selector`: CSS selector | Returns up to 50,000 characters of matching HTML, with input value attributes and textarea contents removed. |
| `computed_styles` | `tabId`: integer, `selector`: CSS selector, `properties`: optional string array | Reads up to 40 CSS properties; defaults to common layout and text styles. |
| `debug_capture` | `tabId`: integer, `durationMs`: optional integer, default `2000` | Captures up to 100 console, exception, and network events over 100–5,000 ms. |
| `read_article` | `tabId`: integer or `url`: HTTP(S) URL, `fallback`: optional boolean | Extracts article Markdown and attribution, with explicit completeness warnings and optional approved publisher-linked alternatives. |
| `start_observation`, `get_observation`, `stop_observation` | Start with `tabId` and optional `streams`; retrieve or stop with `observationId` | Records bounded page events while other browser interactions run. |
| `capture_animation` | `tabId`: integer, `selector`: CSS selector, optional `trigger`, `durationMs`, `capture`, `filmstrip` | Captures animation metadata, style samples and optional visual frames or an SVG filmstrip. |
| `get_browser_history` | `tabId`: integer, optional `lastSeconds`, `streams`, `clear` | Retrieves an opt-in rolling timeline from an approved managed tab; reports when recording was inactive. |
| `extract_component` | `tabId`: integer, `selector`: CSS selector, optional `includeStyles`, `includeScreenshot` | Extracts current component structure, styles, dimensions, accessibility and an optional screenshot. |
| `record_workflow`, `stop_workflow` | Start with `tabId`; stop with `observationId` | Records same-document interactions as declarative JSON with parameterized input values. |
| `replay_workflow`, `generate_tool_from_workflow` | `workflow`: object or `path`: local JSON file, plus tool-specific options | Validates and replays workflows, or previews tool registration requiring explicit approval. |

These are CLI commands with JSON arguments, not individually registered MCP tools. Responses contain `result` or `error.code` and `error.message`; errors exit nonzero. Use returned tab IDs and fresh element references: another read or navigation invalidates old references.

Supported keys: `Enter`, `Escape`, `Tab`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Backspace`, `Delete`, `Home`, and `End`. Synthetic key events do not perform native editing or Tab focus changes. Billy does not expose arbitrary JavaScript, iframe interactions, uploads, general-purpose downloads, or desktop control. Debug capture observes current activity, not historical logs, and omits network headers, bodies, and cookies.

Use `billy tools list` and `billy tools describe NAME` to discover commands and their schemas. The [generated tool reference](docs/tools.md) covers all options and limits.

## Getting started

Requires **Google Chrome 116+** and **Python 3.11+** on macOS or Linux. Windows is not supported. The Python bridge uses Pydantic and JSON Schema validation. The Chrome extension needs no build step; uv and browser testing dependencies are optional.

1. Clone the code into a stable location and install the Python package:

   ```bash
   git clone https://github.com/oxmonty/billybrowser.git
   cd billybrowser
   python3 -m venv .venv
   . .venv/bin/activate
   python -m pip install -e .
   ```

   Alternatively, use `uv sync` and prefix CLI commands with `uv run`. Keep the checkout and installation interpreter available for Chrome.

2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the checkout's `extension` folder. The extension is named **Billy**, with ID `fgahhfdnbefbjglmhnhpfmcdejppbehh`.

3. Preview the native host registration, then install it:

   ```bash
   billy install
   billy install --apply
   ```

   This creates a per-user Chrome native messaging registration and launcher. No administrator access is needed. The installer protects unrelated registrations. Use `--extension-id ID` if your extension ID differs.

4. Reload Billy in `chrome://extensions`. Pin it in Chrome's Extensions menu and click its icon to open the side panel. It connects automatically; use **Connect** if a previous connection failed or was manually disconnected.

5. Check the connection and install your agent skill, then start a new agent session:

   ```bash
   billy doctor
   billy skill install --agent codex
   # For Claude Code instead:
   billy skill install --agent claude
   ```

   If the skill directory already exists, review it before replacing it. Other harnesses can use the CLI directly and follow the [skill's tool instructions](skills/billy/SKILL.md).

To upgrade, update the package, preview `billy install --upgrade`, then run `billy install --upgrade --apply` and reload the extension. Legacy native host registrations, socket paths and saved site grants remain compatible. The repository's `skills/billy/scripts/` entry points still work after installing the package dependencies. Rename an old `~/.codex/skills/codex-chrome` skill before refreshing it.

To uninstall, preview `billy uninstall`, then run `billy uninstall --apply`. Remove the Chrome extension, agent skill and Python package separately. Saved workflows and artifacts under `~/.local/share/billy/` are preserved.

By default, Billy opens a permission popup before reading or acting on a new origin. Choose **Always allow this site** to stop repeated prompts for that exact scheme, host, and port; revoke it later under **Allowed sites**. **Allow once** approves the pending request or coalesced requests for that origin. Closing or denying the popup cancels those requests; unrelated operations can continue. Failed popup creation retries within the original deadline and leaves requests available in the side panel.

To skip Billy's site approval popups for all HTTP(S) sites, explicitly enable unsafe browsing in the environment that runs the CLI or launches your agent:

```bash
export ALLOW_UNSAFE_BROWSING=1
```

Only the value `1` enables it. A bare `export ALLOW_UNSAFE_BROWSING` does not enable it unless the variable already has that value. The setting is visible in the panel, applies to each CLI request, does not save site grants, and retains Billy tab isolation, URL validation, and cancellation checks. It allows an agent to read and act on sites using your existing signed-in sessions without another Billy prompt, so enable it only for an agent you trust. Chrome's own permission dialogs and restrictions still apply.

Run `unset ALLOW_UNSAFE_BROWSING` to restore normal site approvals for subsequent CLI requests. Restart an agent launched with the variable to change its inherited environment; exporting it in another terminal does not update an already-running desktop app. After updating Billy, reload the extension, reconnect the host, and refresh the installed skill copy so all components use the new code.

See [setup and troubleshooting](skills/billy/references/setup.md) for connection errors and multiple Chrome profiles.

## Usage

> "Open a billy window for Hacker News and read the top three stories."

In Codex, you can explicitly select the skill:

> "Use $billy to open Hacker News and read the top three stories."

Billy creates or reuses its tab group in Chrome; it does not create a separate browser application. Leave the group open to reuse it later.

For direct CLI use after installation:

```bash
billy call tabs_context --args '{"createIfEmpty":true}'
# Replace 123 with the returned tabId.
billy call navigate --args '{"tabId":123,"url":"https://news.ycombinator.com/"}'
billy call read_page --args '{"tabId":123}'
billy call screenshot --args '{"tabId":123}'
```

Use `--socket PATH` to select a host when multiple Chrome profiles are connected. Screenshots return a local path; `--output PATH` chooses a new file without overwriting an existing one. Discovery and connection failures can retry before a request is sent. Browser operations are never blindly repeated; `OUTCOME_UNKNOWN` means a mutation may have completed before its response was lost. Verify page state after actions, and review captured content before sharing it: signed-in pages, HTML, console output, and screenshots may contain private data.

Independent tabs can run concurrently; same-tab mutations and foreground actions remain ordered. Recording is opt-in and visible in the panel. Observations and history stop on affected navigation, revocation or disconnection. Review workflow recordings and use a dry run before replay; registering a generated tool requires explicit approval.

To discover and use the new inspection tools:

```bash
billy version
billy tools list
billy tools describe read_article
billy call read_article --args '{"tabId":123}' --format markdown
billy call extract_component --args '{"tabId":123,"selector":"main","includeScreenshot":true}'
```

The [skill](skills/billy/SKILL.md) includes agent instructions; [architecture and configuration](docs/architecture.md) explain the bridge, permissions and artifact retention. See [demonstrations](docs/demonstrations.md) for practical examples, [roadmap status](docs/roadmap-status.md) for remaining work and [privacy and release preparation](docs/privacy.md) for distribution details.

To run the tests and development checks:

```bash
python -m pip install -e '.[dev]'
ruff check .
ruff format --check .
python scripts/sync_registry.py --check
python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.mjs
```

Optional real Chromium tests use an isolated profile and local fixtures:

```bash
python -m pip install -e '.[browser]'
python -m playwright install chromium
BILLY_BROWSER_TESTS=1 python -m unittest discover -s tests -p 'test_*.py' -v
```

Edit `tools.json`, then run `python scripts/sync_registry.py` to update packaged registries and tool references. Run `python scripts/benchmark.py` to measure CLI startup. Neither uv nor Playwright is required at runtime.

## License

Licensed under the [MIT license](https://github.com/oxmonty/billybrowser/blob/master/LICENSE).

Bundled Mozilla Readability retains its [Apache-2.0 licence](extension/vendor/Readability.LICENSE.md).
