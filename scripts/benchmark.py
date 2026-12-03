"""Measure local CLI startup without reading browser content."""

import argparse
import json
from pathlib import Path
import statistics
import subprocess
import sys
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.runs <= 1000:
        parser.error("--runs must be between 1 and 1000")
    results = {}
    for command in ("version", "tools list"):
        durations = []
        for _ in range(args.runs):
            start = time.perf_counter()
            process = subprocess.run(
                [sys.executable, "-m", "billy", *command.split()],
                capture_output=True,
                text=True,
                check=True,
                cwd=Path(__file__).resolve().parents[1],
            )
            json.loads(process.stdout)
            durations.append((time.perf_counter() - start) * 1000)
        results[command] = {
            "runs": args.runs,
            "median_ms": round(statistics.median(durations), 2),
            "min_ms": round(min(durations), 2),
            "max_ms": round(max(durations), 2),
        }
    print(json.dumps({"cli_startup": results}))


if __name__ == "__main__":
    main()
