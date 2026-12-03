# Roadmap implementation status

Branch: `feature/billy-roadmap`. This branch implements the foundations and initial tools across the six proposed releases. It is not completion of every roadmap checkbox or a public release.

| Area | Implemented | Remaining |
| --- | --- | --- |
| Foundation | Python package/entry points, Python 3.11, optional uv, Pydantic, argparse discovery/version/completion, Ruff, CI, legacy wrappers | Permission management remains inside the worker; no Click dependency was justified |
| Configuration/registry/protocol | Validated defaults/overrides, canonical JSON Schema registry and generated references, protocol negotiation, cancellation, structured errors, bounded chunk transfer | No automatic retry after a browser request has been sent, including reads |
| Permissions/reliability | Popup creation retries, queued/coalesced approvals, isolated denial/cancellation, deadlines, revocation, redirect checks, doctor, metadata-only stderr logging | Final checks on supported Chrome/profile configurations |
| Concurrency/instrumentation | Per-tab queues, bounded independent operations, shared debugger, observation sessions, rolling opt-in history, private artifacts | History stops on navigation and resumes only on a subsequent approved operation |
| Articles | Vendored Readability, Markdown/metadata, completeness audit, approved publisher-linked fallback, managed-tab URL input, local export | General author/syndication/archive discovery |
| Animation/components | Style/DOM/animation samples, triggers, bounded intermediate JPEG frames, SVG filmstrip, approximate CSS, component structure/styles/tokens/accessibility/screenshot | Native hover/keyboard guarantees, automatic component state comparison and responsive inspection, GIF/video export |
| Workflows | Same-document recording with parameterized inputs, declarative replay, origin binding, bounded selector waits, dry runs, approval-gated registration, discovery/deletion | Navigation-spanning recording and semantic-selector fallback chains; editing uses reviewed JSON files |
| Distribution/docs | Codex/Claude skills, install/upgrade/uninstall, package and extension ZIP builds, architecture/privacy docs, local demo fixture and recipes, CLI startup baseline | PyPI/store publication, recorded demo videos, full real-site latency/throughput/token/memory benchmark matrix |

## Design decisions

Retain argparse and vanilla JavaScript. Pydantic validates Python configuration and envelopes; jsonschema validates the canonical registry and declarative workflow arguments without fetching remote schemas. Workflows live per user. History uses a minimal bounded recorder; rrweb and an MCP adapter are not introduced. Article fallback is explicitly requested. Legacy native registration and permission storage keys remain for compatibility.

## Validation

Run the commands in README for Python, Node, optional real Chromium tests and artifact builds. The optional unpacked-extension test uses an isolated temporary Chromium profile and local fixture; it does not access the user's Chrome profile. Built wheel smoke tests verify imports, CLI discovery, packaged skill installation and native-host registration preview outside the checkout.
