# billy browser

A local Chrome extension and Python bridge for AI agents, built out of frustration with browser control that doesn't work out of the box and behaves differently across agent harnesses.

![A Billy tab group in a Chrome window displaying Hacker News](docs/images/billy-browser-hacker-news.png)

> "Open a billy window on Hacker News, and tell me about the top stories"

## Tools

Billy manages its own reusable yellow tab group and exposes these commands through a local Python CLI. The included skill connects them to Codex; other harnesses can call the same CLI. No model account, subscription, hosted relay, or third-party browser bridge is required.

| Tool | Parameters | What it does |
| --- | --- | --- |
| `tabs_context` | `createIfEmpty`: optional boolean, default `false` | Lists Billy tabs and their IDs; optionally creates a blank tab when none exist. |
| `tabs_create` | None | Creates a blank tab in the Billy group and returns its `tabId`. |
| `navigate` | `tabId`: integer, `url`: HTTP(S) URL | Starts navigation; read the page afterward to verify loading and redirects. |
| `read_page` | `tabId`: integer | Returns visible main-frame text, interactive elements with references, and a `truncated` flag. |
| `click` | `tabId`: integer, `ref`: string | Clicks an element from the latest page read. |
| `fill` | `tabId`: integer, `ref`: string, `value`: string | Fills a supported input, textarea, select, or editable element and emits input/change events. |
| `key` | `tabId`: integer, `key`: string | Sends a supported key to the focused element; Enter submits its form when applicable. |
| `screenshot` | `tabId`: integer | Captures the viewport and returns a private local image path. |
| `inspect_dom` | `tabId`: integer, `selector`: CSS selector | Returns up to 50,000 characters of matching HTML, with input value attributes and textarea contents removed. |
| `computed_styles` | `tabId`: integer, `selector`: CSS selector, `properties`: optional string array | Reads up to 40 CSS properties; defaults to common layout and text styles. |
| `debug_capture` | `tabId`: integer, `durationMs`: optional integer, default `2000` | Captures up to 100 console, exception, and network events over 100–5,000 ms. |

These are CLI commands with JSON arguments, not individually registered MCP tools. Responses contain `result` or `error.message`; errors exit nonzero. Use returned tab IDs and fresh element references: another read or navigation invalidates old references.

Supported keys: `Enter`, `Escape`, `Tab`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Backspace`, `Delete`, `Home`, and `End`. Synthetic key events do not perform native editing or Tab focus changes. Billy does not expose arbitrary JavaScript, iframe interactions, uploads, downloads, or desktop control. Debug capture observes current activity, not historical logs, and omits network headers, bodies, and cookies.

## Getting started

Requires **Google Chrome 116+** and **Python 3.10+** on macOS or Linux. Windows is not supported. The Python bridge uses only the standard library; there is no build or dependency-install step.

1. Clone the code into a stable location. Chrome and the native host reference this checkout directly:

   ```bash
   git clone https://github.com/oxmonty/billybrowser.git
   cd billybrowser
   ```

2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the checkout's `extension` folder. The extension is named **Billy**, with ID `fgahhfdnbefbjglmhnhpfmcdejppbehh`.

3. Preview the native host registration, then install it:

   ```bash
   python3 skills/billy/scripts/install.py --extension-id fgahhfdnbefbjglmhnhpfmcdejppbehh
   python3 skills/billy/scripts/install.py --extension-id fgahhfdnbefbjglmhnhpfmcdejppbehh --install
   ```

   This creates a per-user Chrome native messaging registration and launcher. No administrator access is needed. The installer refuses to overwrite a different registration; review any conflict before replacing it.

4. Reload Billy in `chrome://extensions`. Pin it in Chrome's Extensions menu and click its icon to open the side panel. It connects automatically; use **Connect** if a previous connection failed or was manually disconnected.

5. Install the Codex skill, then start a new Codex session:

   ```bash
   mkdir -p ~/.codex/skills
   cp -R skills/billy ~/.codex/skills/
   ```

   If `~/.codex/skills/billy` already exists, review it before copying over it. Other harnesses can use the CLI directly and follow the [skill's tool instructions](skills/billy/SKILL.md).

Upgrading from the old skill name? Rename `~/.codex/skills/codex-chrome` to `~/.codex/skills/billy` before refreshing the copy. If your native-host launcher points into this checkout, update its `skills/codex-chrome/scripts/host.py` path to `skills/billy/scripts/host.py` before reloading the extension; the installer preview shows the launcher location.

By default, Billy opens a permission popup before reading or acting on a new origin. Choose **Always allow this site** to stop repeated prompts for that exact scheme, host, and port; revoke it later under **Allowed sites**. **Allow once** covers one operation. Closing the popup cancels the request.

To skip Billy's site approval popups for all HTTP(S) sites, explicitly enable unsafe browsing in the environment that runs the CLI or launches your agent:

```bash
export ALLOW_UNSAFE_BROWSING=1
```

Only the value `1` enables it. A bare `export ALLOW_UNSAFE_BROWSING` does not enable it unless the variable already has that value. The setting applies to each CLI request, does not save site grants, and retains Billy tab isolation, URL validation, and cancellation checks. It allows an agent to read and act on sites using your existing signed-in sessions without another Billy prompt, so enable it only for an agent you trust. Chrome's own permission dialogs and restrictions still apply.

Run `unset ALLOW_UNSAFE_BROWSING` to restore normal site approvals for subsequent CLI requests. Restart an agent launched with the variable to change its inherited environment; exporting it in another terminal does not update an already-running desktop app. After updating Billy, reload the extension, reconnect the host, and refresh the installed skill copy so all components use the new code.

See [setup and troubleshooting](skills/billy/references/setup.md) for connection errors and multiple Chrome profiles.

## Usage

> "Open a billy window for Hacker News and read the top three stories."

In Codex, you can explicitly select the skill:

> "Use $billy to open Hacker News and read the top three stories."

Billy creates or reuses its tab group in Chrome; it does not create a separate browser application. Leave the group open to reuse it later.

For direct CLI use, run from the repository root:

```bash
python3 skills/billy/scripts/cli.py tabs_context --args '{"createIfEmpty":true}'
# Replace 123 with the returned tabId.
python3 skills/billy/scripts/cli.py navigate --args '{"tabId":123,"url":"https://news.ycombinator.com/"}'
python3 skills/billy/scripts/cli.py read_page --args '{"tabId":123}'
python3 skills/billy/scripts/cli.py screenshot --args '{"tabId":123}'
```

Use `--socket PATH` to select a host when multiple Chrome profiles are connected. Screenshots return a local path; `--output PATH` chooses a new file without overwriting an existing one. Requests are never automatically retried. Verify page state after actions, and review captured content before sharing it: signed-in pages, HTML, console output, and screenshots may contain private data.

The [skill](skills/billy/SKILL.md) includes search and inspection examples; [design notes](docs/design.md) explain the local bridge. To run the tests:

```bash
python3 -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.mjs
```

## License

Licensed under the [MIT license](https://github.com/oxmonty/billybrowser/blob/master/LICENSE).
