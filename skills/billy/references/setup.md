# Setup and troubleshooting

Requires Python 3.11+ and Chrome 116+ on macOS or Linux. Install from the checkout with `python3 -m pip install .` or `uv tool install .`. For development use `uv sync --group dev` and `uv run billy`. uv is optional; Pydantic and JSON Schema validation are runtime dependencies.

1. Load the repository's `extension/` folder through Chrome's **Load unpacked** control.
2. Run `billy install` to preview the native host registration; run `billy install --apply` to write it. Use `--extension-id ID` if the extension ID differs.
3. Reload the extension and connect from Billy's side panel.
4. Run `billy doctor`. It checks the local registration, private socket, and extension protocol handshake.
5. Run `billy skill install --agent codex` or `billy skill install --agent claude` and restart the agent session.

The CLI is independent of the skill folder. Compatibility scripts remain in a cloned repository at `skills/billy/scripts/` and require the Python dependencies to be installed.

For an upgrade, install the updated package, preview `billy install --upgrade`, then run `billy install --upgrade --apply`. This only replaces a verified Billy registration. Existing legacy host names, socket paths, and origin grants remain compatible. Reload the unpacked extension after updates. Review and remove an existing installed skill before copying its replacement.

`billy uninstall` previews native registration removal; `billy uninstall --apply` removes only verified Billy registration files. Remove the Chrome extension through Chrome, remove `~/.codex/skills/billy` or `~/.claude/skills/billy` if desired, and uninstall the package using the installer that created it. Uninstall does not erase artifacts, workflow files, or Chrome settings.

With multiple profiles, use `--socket PATH` on every call after the user identifies the intended profile. Socket files require ownership by the current user, mode 0600, and a parent directory with mode 0700. A stale socket indicates a host that exited unexpectedly; reconnect Chrome rather than changing permissions blindly.

No configuration file is required. Optional overrides live at `~/.config/billy/config.toml`, selected by `--config PATH` or `BILLY_CONFIG`. Environment values use names such as `BILLY_HOST__TIMEOUT=120` and JSON values for booleans/lists. Host configuration is loaded when Chrome launches the native host; reconnect after changes. Tool disabling uses `[tools] disabled = ["fill"]`. Chrome's origin grants remain controlled by the extension.

A permission popup failure leaves requests visible in the side panel. Reopen there if needed. Denial or popup dismissal must not be retried automatically. Timeout, disconnection and `OUTCOME_UNKNOWN` can mean an action already happened: inspect the page before another mutation.
