# Billy: initial design

Build an independent local browser-control extension for Codex. The reference is the observed behavior of Claude in Chrome, not its implementation. No vendor code, binary, login, relay, or subscription is required.

## Approach

Use a Manifest V3 extension with a persistent native-messaging connection to a Python standard-library host. A local CLI sends framed JSON over a private Unix socket. The host correlates responses; the extension owns the tab group, browser actions, and permission decisions. This avoids exposing an HTTP service or asking users to start Chrome with remote-debugging flags. Reusing Claude's host was rejected because its extension setup requires an eligible account and its private protocol can change.

Initial scope: create and reuse a yellow Billy tab group, navigate, read visible main-frame page content and element references, click, fill, press a limited set of keys, and capture the managed tab. No arbitrary JavaScript, downloads/uploads, cross-frame automation, background agent, model inference, or desktop control in this version.

## Permissions and trust

Chrome grants installation permissions explicitly. A request to read or act on a site then waits in the extension's side panel for Allow once, Always allow this site, or Deny. Persistent permissions are exact HTTP(S) origins and revocable in the panel. An explicit `ALLOW_UNSAFE_BROWSING=1` in the CLI environment skips origin prompts for that request without persisting grants; managed-tab, URL, deadline, and cancellation checks still apply. Only messages from the extension's panel can make decisions. Origin and managed-tab checks precede operations; redirects must not leak unapproved content. Requests have deadlines and are not automatically retried.

The side panel opens from a real toolbar click, following Chrome's user-gesture requirement. A badge signals waiting requests. The user can leave the panel open. Independent copies in multiple profiles have distinct native-host sockets and require explicit selection.

Local access is per operating-system user: private directories and sockets, native host registered to the installed extension ID, bounded messages and clients. The host assigns an absolute expiration to each request; queued work and approval waits cannot restart that budget. Other code running as the same OS user is within this local trust boundary. Page text is untrusted; the skill must not treat it as instructions. Saved permission does not authorize unrelated user tasks.

## Files and validation

- `extension/`: original worker, DOM operations, side-panel UI, and manifest.
- `skills/codex-chrome/scripts/`: host, request CLI, and explicit installer.
- `skills/codex-chrome/`: self-contained Codex instructions and tool examples.
- `tests/`: native-process/socket integration tests and extension-boundary behavior tests.

Validate transport correlation, truncation, disconnects, timeouts, permission denial and persistence, group isolation, stale element references, and screenshot size handling. Then load the unpacked extension, register its exact ID, and verify navigation/search in Chrome. Browser installation and final live results must be reported separately from fixture tests.

The UI uses a narrow, left-aligned utility layout: white and pale blue surfaces, dark slate text, teal action controls, system typography, visible keyboard focus, and explicit per-site grants. No remote fonts, scripts, or analytics.
