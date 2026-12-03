# Repeatable demonstrations

Serve the repository locally with `python -m http.server 8000 --bind 127.0.0.1`, then use Billy to navigate a managed tab to `http://127.0.0.1:8000/demos/fixture.html`. Approve that origin in the extension. Replace `123` below with the returned managed tab ID. These examples do not submit data to an external service.

```sh
billy call read_article --args '{"tabId":123}' --output article.md
billy call extract_component --args '{"tabId":123,"selector":"#open","includeScreenshot":true}'
billy call capture_animation --args '{"tabId":123,"selector":"#palette","durationMs":1000,"filmstrip":true,"trigger":{"type":"click","selector":"#open"},"capture":["computedStyles","domMutations","animations","frames"]}'
```

For observations, start `start_observation` with `{"tabId":123,"streams":["console","dom"]}`, click **Save example**, and call `stop_observation` with the returned `observationId`. For retrospective diagnosis, first explicitly enable recording in the side panel, reproduce the error, then call `get_browser_history` with `{"tabId":123,"lastSeconds":30}`. Recording cannot recover events from before it was enabled.

Start a workflow recording from the panel, open and close the palette, and stop recording. Review the resulting JSON and parameter definitions before registering it:

```sh
billy workflow generate-tool workflow.json
# After reviewing the preview:
billy workflow generate-tool workflow.json --approve
billy tools list
billy workflow replay workflow.json --dry-run --args '{"tabId":123}'
```

For concurrency, create two managed tabs, navigate both to the fixture, then run a read in each from separate terminals. A pending approval on one origin should not prevent operations on an already approved independent tab. Mutating operations on the same tab remain ordered.

These are runnable demonstration recipes, not claims that a public website's UI is stable. Record release videos only after completing the live Chrome checks in `privacy.md`.
