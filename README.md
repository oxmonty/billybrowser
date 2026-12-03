# Billy Browser

Billy lets coding agents inspect and interact with the Chrome browser you already use. A build-free extension connects to a local Python native host through private Unix sockets. No standalone server, separate runtime browser, database, API key or embedded model is required.

![Billy managed tabs](docs/images/billy-browser-hacker-news.png)

Requires **Python 3.11+**, **Chrome 116+**, and macOS or Linux. Python uses Pydantic for configuration and protocol envelopes, and JSON Schema for tool and workflow arguments. Browser test dependencies are optional.

## Install

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e .
# Alternatively: uv sync
```

Load `extension/` using **Load unpacked** in `chrome://extensions` with Developer mode enabled. The extension ID is `fgahhfdnbefbjglmhnhpfmcdejppbehh`.

```sh
billy install             # inspect the registration preview
billy install --apply     # write the per-user registration
billy skill install --agent codex
# or: billy skill install --agent claude
billy doctor
```

Reload the extension and connect it from its side panel. The installation interpreter must remain available. With uv, prefix commands with `uv run`; uv is not required at runtime. GitHub installation is supported with `pip install git+https://github.com/oxmonty/billybrowser.git@BRANCH_OR_TAG`. This development branch is not a claim of publication on PyPI or the Chrome Web Store.

The historical native host name `com.oxmonty.codex_chrome`, socket directory and saved grant keys remain compatible. Old `skills/billy/scripts/*.py` entry points delegate to the package; install its dependencies before using those wrappers. Python 3.10 is no longer supported.

## Use

```sh
billy version
billy tools list
billy tools describe inspect_dom
billy call tabs_context --args '{"createIfEmpty":true}'
billy call navigate --args '{"tabId":123,"url":"https://example.com"}'
billy call read_page --args '{"tabId":123}'
billy call read_article --args '{"tabId":123}' --format markdown
# Or pass a URL to open a managed tab with normal origin approval:
billy call read_article --args '{"url":"https://example.com/article"}'
billy call extract_component --args '{"tabId":123,"selector":"main"}'
```

Replace example IDs with returned tab IDs. `billy TOOL --args JSON` remains supported. JSON responses contain `result` or `error` with a code and message; failures exit nonzero. Markdown and shell completion are explicitly requested text output. Use `--socket PATH` when multiple profiles are connected.

See the generated [tool reference](docs/tools.md), [demonstrations](docs/demonstrations.md), and [architecture and configuration](docs/architecture.md).

## Permissions and recordings

Billy owns a reusable tab group. Reading or acting on a new HTTP(S) origin requires approval in the popup or side panel. Exact-origin grants are revocable. Same-origin requests share a prompt; different origins queue. Failed popup creation retries within the original deadline. Denial never causes an automatic permission retry.

Independent tabs execute concurrently; same-tab mutations are ordered, compatible reads can overlap, and foreground actions are coordinated. Observations continue during interactions. Disconnect, revocation and navigation stop affected captures. Cancellation cannot undo completed actions.

Recording is opt-in and visible in the panel. Input values, cookies, headers and network bodies are excluded from recording. Page content, HTML and screenshots can still contain sensitive information; review exports before sharing. `ALLOW_UNSAFE_BROWSING=1` deliberately skips Billy origin prompts for that request and is shown in the panel. Agents must not enable it without user authorization.

## Development

```sh
uv sync --group dev
uv run ruff check .
uv run ruff format --check .
uv run python scripts/sync_registry.py --check
uv run python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.mjs
```

Optional real Chromium fixture tests:

```sh
uv sync --group browser
uv run --group browser python -m playwright install chromium
BILLY_BROWSER_TESTS=1 uv run --group browser python -m unittest discover -s tests -p 'test_*.py' -v
```

Edit the application-owned `tools.json`, then run `python scripts/sync_registry.py`; CI checks generated copies and documentation. No extension bundler is required. Run `uv run python scripts/benchmark.py` for machine-readable CLI startup measurements.

## Upgrade and remove

Update the checkout or package, reload the extension, and inspect `billy install` before refreshing registration. Use `billy install --apply --upgrade` to update a verified Billy registration. Unrelated registrations remain protected. Refresh installed skills after reviewing the previous copy.

`billy uninstall` previews removal; `billy uninstall --apply` removes the owned registration and launcher. Remove the extension and installed skill separately. User workflows and artifacts under `~/.local/share/billy/` are preserved; remove them explicitly when no longer needed.

See [privacy and release preparation](docs/privacy.md). Licensed under [MIT](LICENSE); bundled Mozilla Readability retains its own licence.
