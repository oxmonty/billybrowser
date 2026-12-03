# Setup

Install Python 3.10+ and Google Chrome 116+. Obtain the independent extension directory from `extension` in [oxmonty/billybrowser](https://github.com/oxmonty/billybrowser). Keep the checkout in a stable location; it is loaded directly, not uploaded to the Chrome Web Store.

1. In `chrome://extensions`, enable **Developer mode** and **Load unpacked** the `extension` directory. Its name is **Billy**; its ID should be `fgahhfdnbefbjglmhnhpfmcdejppbehh`. This ID comes from this project's own public development key, not a vendor extension identity.
2. Run `python3 scripts/install.py --extension-id fgahhfdnbefbjglmhnhpfmcdejppbehh` from this skill directory to preview the native-host files.
3. After reviewing the exact paths/content, run it with `--install`. This writes `com.oxmonty.codex_chrome.json` to the per-user Google Chrome native-host directory and a private launcher under `~/.local/share/codex-chrome`. Obtain normal filesystem approval when required; do not silently change an unrelated host registration.
4. Reload Billy to connect automatically. By default, requests without a saved site grant open an approval popup; the same controls remain available in the sidebar. Use **Connect** there if manually disconnected or a connection failed.

The native host is launched by Chrome. Do not invoke it directly as a background server. The CLI locates private sockets under `~/.local/share/codex-chrome/run`; multiple connected profiles require `--socket PATH`. Do not delete another process's socket or relax its permissions to force a connection.

The host uses the Python executable and source path printed by the installer. If either moves, disconnect and reinstall using the new stable paths; review any conflict instead of overwriting it blindly. Reload the unpacked extension after source updates, then reconnect. The extension can be removed through `chrome://extensions`; disconnect first. Remove only this project's manifest/launcher if uninstalling the host.

## Always allow a site

Choose **Always allow this site** in the approval popup or side panel, not **Allow once**. It saves the exact origin and covers reading and browser actions on that origin. Use **Revoke** beside it to remove the grant. Domains, subdomains, schemes, and nondefault ports are separate. HN's front page and Algolia search therefore need separate choices.

The panel displays the origin and operation before approval. It is an extension page isolated from website scripts. A saved site grant does not authorize an agent to send messages, make purchases, or perform other consequential actions beyond the user's request.

## Skip site approval popups

For an agent you trust with your signed-in browser sessions, explicitly opt in before launching the agent or running the CLI:

```bash
export ALLOW_UNSAFE_BROWSING=1
```

Only `1` enables this mode. It skips Billy's origin approvals for each CLI request without saving grants. It does not bypass managed-tab checks, HTTP(S) URL validation, cancellation, or Chrome's own restrictions and permission dialogs. Agents must not enable it without explicit user authorization.

Run `unset ALLOW_UNSAFE_BROWSING` to restore default approval behavior for future CLI calls. Restart any agent that inherited the variable; a terminal export does not change an already-running desktop app's environment. After upgrading, reload the extension, reconnect its native host, and update the installed skill copy so the CLI, host, and extension all use the new version.

## Failure states

- **Specified native messaging host not found:** install its registration and check the previewed launcher/source paths still exist.
- **Native host exited:** inspect Chrome's extension error view and verify Python and source paths. No automatic relaunch of browser actions.
- **No host found:** open the extension side panel and click **Connect**. This extension does not use the old Claude bridge socket directory.
- **Approval timed out:** open the panel before the next request. Inspect browser state before retrying a mutation.
- **Outside managed group:** use `tabs_create` or explicitly create the Billy group. Do not move a user's personal tab into it without authorization.
- **Stale element:** perform a fresh `read_page` and choose its new reference.
- **Page changed:** observe and authorize the new origin; never reuse the old page's references.
- **Screenshot/debugger failure:** another debugger or DevTools may already be attached. Ask the user to resolve that conflict; do not forcibly detach another client's debugger.

No account, paid subscription, remote relay, or Anthropic component is part of this extension. Browser data still reaches the requesting Codex session through its normal tool output.
