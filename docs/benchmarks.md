# Measurements

Run `uv run python scripts/benchmark.py --runs 10` to repeat the CLI measurement. On the development macOS machine, Python 3.13, ten fresh subprocesses per command produced:

| Command | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| `billy version` | 155.33 ms | 125.06 ms | 209.73 ms |
| `billy tools list` | 112.77 ms | 93.06 ms | 197.65 ms |

These timings include interpreter startup and imports. Parallel development activity affected the measurements; they are a baseline, not a performance guarantee. Production has two direct Python dependencies, Pydantic and jsonschema, plus their transitive dependencies. The extension has no package-manager installation or build step; Readability is vendored. Playwright and Ruff are development-only dependencies.

Installation requires a Python environment/package installation, manually loading the extension, native-host registration and an optional agent skill installation. No background server or credentials are configured.

The automated suite verifies concurrent progress across independent tabs and bounded recording buffers. It does not yet provide statistically meaningful real-site latency, throughput, token-count, process-memory or animation-overhead benchmarks. Word counts and serialized bytes are not model token counts. Use the local fixture in `demos/fixture.html` for controlled future measurements, and report browser/version/viewport and machine specifications alongside results.
