# Billy

Source: [oxmonty/billybrowser](https://github.com/oxmonty/billybrowser).

An independent Chrome extension and local bridge for Codex. It provides a reusable **Billy** tab group, page reading, navigation, clicks, form input, keys, and screenshots. Permission requests automatically open a popup and also appear in Chrome's side panel with **Allow once**, **Always allow this site**, and **Deny**.

No Claude installation, vendor binary, account, subscription, hosted relay, or model API is involved. Codex supplies the reasoning; the extension executes the requested browser operations. This is an unofficial project, not an OpenAI product.

## Install locally

Requires Google Chrome 116+ and Python 3.10+. The native host targets macOS and Linux; Windows is unsupported. Keep the checkout in a stable location: Chrome and the native host reference its files.

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and choose this package's `extension` directory. The extension is named **Billy** and its unpacked ID is `fgahhfdnbefbjglmhnhpfmcdejppbehh`.
2. Preview the host registration from the package directory:

   ```sh
   python3 skills/codex-chrome/scripts/install.py --extension-id fgahhfdnbefbjglmhnhpfmcdejppbehh
   ```

   Review the printed files, then run the same command with `--install`. It registers only this extension ID and creates a per-user launcher. No administrator access is required.
3. Pin **Billy** from Chrome's Extensions menu, click its icon to open the side panel. Billy connects automatically when loaded or when Chrome starts; **Connect** is available for manual retries. A missing-host error means step 2 is incomplete or points to moved files.
4. Copy `skills/codex-chrome` to `~/.codex/skills/codex-chrome` and start a new Codex session. Review any existing skill before replacing it. The skill includes its Python helper; the native host can continue using the stable checkout registered in step 2.
5. Ask Codex: **“Use $codex-chrome to open Hacker News and read the top three stories.”**

Billy declares Chrome permissions for the page debugger, all-site access, notifications, downloads, native messaging, and tab groups. Notifications and download management are permissions only; this version does not expose tools for them. Chrome's separate file-URL access switch and restricted-page rules still apply.

Chrome's installation permission dialog covers its browser APIs. The extension additionally asks before reading or acting on an HTTP(S) origin. **Allow once** covers one operation; **Always allow this site** persists that exact origin, including scheme and port, until revoked under **Allowed sites**. Different subdomains require separate grants.

Chrome permits opening the side panel only following a user gesture. Billy instead opens an approval popup when an operation needs an unsaved site grant. The popup shows the requested origin and the same allowed-sites/revoke controls as the sidebar. It closes after a decision; manually closing it cancels the pending request. Saved site grants skip the popup. If popup creation fails, use the sidebar via the toolbar's `?` badge. A request waits two minutes for approval. Closing the panel does not grant access. **Disconnect** cancels pending and queued operations and disables automatic connection until you click **Connect** again. A click or form submission already executed cannot be undone by disconnecting.

## Direct CLI

From the repository root:

```sh
python3 skills/codex-chrome/scripts/cli.py tabs_context --args '{"createIfEmpty":true}'
```

Use the returned `tabId` in subsequent requests:

```sh
python3 skills/codex-chrome/scripts/cli.py navigate --args '{"tabId":123,"url":"https://news.ycombinator.com/"}'
python3 skills/codex-chrome/scripts/cli.py read_page --args '{"tabId":123}'
python3 skills/codex-chrome/scripts/cli.py screenshot --args '{"tabId":123}'
```

Replace `123` with the actual ID. Screenshots are written to private local files, not printed as base64. When several Chrome profiles are connected, select the intended host with `--socket PATH`; do not assume the first is yours. Requests are never automatically retried.

## Operations

Operations are named commands with JSON arguments, dispatched through the Python CLI; they are not individually registered MCP tools.

```text
Codex → Python CLI → local Unix socket → native host → Chrome native messaging → extension dispatcher → Chrome APIs / page DOM
```

The extension checks group membership and site approval before performing page operations. Responses contain `result` or `error.message`; CLI errors exit nonzero.

| Operation | Example arguments | Result / behavior |
| --- | --- | --- |
| `tabs_context` | `{"createIfEmpty":true}` | Lists managed tabs; optionally creates a blank tab if none exist. Returns `tabs` with tab IDs and URLs. |
| `tabs_create` | `{}` | Creates an `about:blank` tab in the managed group; returns `tabId` and `url`. |
| `navigate` | `{"tabId":123,"url":"https://open.monty.so"}` | Requests destination-origin approval, then starts navigation. Read afterward to verify loading and redirects. |
| `read_page` | `{"tabId":123}` | Returns visible main-frame `text`, interactive `elements` with references, and a `truncated` flag. |
| `click` | `{"tabId":123,"ref":"REFERENCE_FROM_READ"}` | Clicks the referenced element; returns `clicked`. |
| `fill` | `{"tabId":123,"ref":"REFERENCE_FROM_READ","value":"hello"}` | Sets a supported field and emits input/change events; returns `filled`. |
| `key` | `{"tabId":123,"key":"Enter"}` | Submits the focused field's form when applicable, otherwise dispatches synthetic key events; returns `dispatched` and `method`. |
| `screenshot` | `{"tabId":123}` | Captures the viewport. The CLI saves the image and returns its local `path`, `mimeType`, and byte count. |
| `inspect_dom` | `{"tabId":123,"selector":"main"}` | Returns up to 50,000 characters of the first matching element's HTML. Input value attributes and textarea contents are removed. |
| `computed_styles` | `{"tabId":123,"selector":"body","properties":["color","background-color"]}` | Returns computed CSS values for up to 40 named properties. Omitting properties returns common layout/text styles. |
| `debug_capture` | `{"tabId":123,"durationMs":2000}` | Temporarily attaches the debugger and captures up to 100 console, exception, and network events over 100–5,000 ms, then detaches. |

Use actual returned tab IDs and fresh references from `read_page`. A new read or navigation invalidates previous references. Supported keys are Enter, Escape, Tab, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Backspace, Delete, Home, and End. Synthetic key events do not provide native editing or focus behavior. Read again after mutations to verify their outcome.

Connection, disconnection, approval, and grant revocation are controls in the sidebar and approval popup, not CLI operations. Declared download and notification permissions do not provide corresponding tools.

### Search a page snapshot

Capture an approved page locally, then search visible text with ripgrep or filter the element list with jq:

```sh
# Use a private temporary directory: signed-in page text may be sensitive.
snapshot_dir=$(mktemp -d)
python3 skills/codex-chrome/scripts/cli.py read_page --args '{"tabId":123}' > "$snapshot_dir/page.json"
jq -r '.result.text' "$snapshot_dir/page.json" | rg -n -i -C 2 'pricing|sign in'
jq '.result.elements[] | select((.label // "") | test("pricing|sign in"; "i"))' "$snapshot_dir/page.json"
```

These examples require `jq` and `rg` separately. They search a bounded snapshot of visible text and interactive elements, not raw HTML or the live DOM. Use `inspect_dom` for CSS-selector HTML extraction and `computed_styles` for CSS inspection. Arbitrary JavaScript evaluation and iframe DOM extraction are not exposed. Refresh the snapshot before using a matching element reference; do not commit or publish captured page data.

## Inspection limits

Inspection runs only in managed tabs with site approval. Console events are restricted to execution contexts of the approved origin; network events are restricted to requests initiated by documents of that origin. Capture is a short observation window, not a persistent DevTools session or historical request log. The command queue remains occupied during capture, so use background page activity or manually reproduce the issue during that window. Document navigation causes the capture to be discarded. Opening Chrome DevTools may interrupt debugger attachment.

Network records omit cookies, headers, and bodies and redact URL query values. HTML, console messages, computed styles, and URL paths may still contain sensitive data; do not publish them without review. Inspection output is not stored in sidebar history. These tools do not open the native Chrome DevTools window or expose arbitrary JavaScript execution.

## Local activity history

The sidebar keeps the last 100 started tool operations with timestamps, operation names, origins, and running, awaiting-approval, completed, failed, or interrupted status. History persists locally across reloads. **Clear history** removes it, including entries for in-flight requests; their completion does not restore cleared entries. New actions will still be logged.

History excludes input values, element labels/references, URL paths/queries/fragments, page contents, screenshots, and raw error messages. A completed entry means the tool returned successfully, not that the intended site change was verified. A failed action may already have changed the page before an error occurred. Requests rejected before entering execution (for example, invalid arguments or a full queue) are not logged. The popup omits history to keep approval and allowed-site controls prominent.

## Visual feedback

Approved page reads show a steady yellow edge with a softly pulsing inner glow. Before clicks, fills, and key actions, Billy activates the tab and moves a white-outlined yellow pointer along a curved path to the target; clicks also show an expanding ring. After movement, the worker rechecks cancellation, expiry, and page location before dispatching the action. Reads preserve the pointer position. The overlay ignores pointer input, is hidden from assistive technology, and disappears after 15 seconds of inactivity. Reduced-motion preferences replace animations with static indicators.

This is an on-page visualization, not movement of your system mouse. Actions wait for cursor movement (up to roughly half a second); navigation can still end the remaining click ripple. This reproduces the visual style with original code, not every Claude extension behavior. The CLI has no task-completion signal, so indicator lifetime uses an inactivity timeout. Screenshot and navigation commands do not add overlays themselves; effects appear on subsequent page reads or interactions. The overlay is main-frame only and may appear in screenshots taken immediately after an interaction.

## Scope and trust

- Controls only tabs in its own persisted **Billy** group. It does not adopt personal tabs. Leave the group open to reuse it later.
- Reads the main frame, with bounded text and element counts. Input values are excluded and URL query values are redacted. This is not comprehensive secret detection: signed-in pages and screenshots can contain private data.
- Clicks and fills use DOM operations; some sites reject synthetic events. Enter submits a focused form. Other supported keys dispatch events and do not promise native typing, deletion, or Tab focus behavior. Arbitrary JavaScript, cross-frame interactions, downloads, uploads, and desktop control are not included.
- Screenshots use Chrome's debugger API and detach afterward. Chrome may display a debugging banner. An oversized capture fails rather than exceeding the native-message limit.
- The bridge uses private local sockets and Chrome native messaging, not a network listener. Other programs running as the same OS user are inside this local trust boundary. Site grants are not blanket authorization for unrelated tasks or consequential actions.

## Tests

From the repository root:

```sh
python3 -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.mjs
```

The Python suite runs real local sockets and native-host subprocesses with simulated Chrome messages. JavaScript tests exercise permission and browser-boundary behavior with fixtures. Neither substitutes for loading the extension and completing a live browser task.

See [design notes](docs/design.md) and the [skill](skills/codex-chrome/SKILL.md). Original package code is [MIT licensed](LICENSE); no Claude extension code or binaries are included.
